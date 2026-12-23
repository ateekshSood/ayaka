"""The public API: /session (bot check), /wake (start the GPU), /chat (stream a reply).

Every `detail` and `error` text here can be shown to visitors, so keep them friendly.
"""

import asyncio
import json
import logging
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from typing import Protocol
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, ValidationError

from .auth import SESSION_SECONDS, create_pass, passes_turnstile, read_pass
from .care import choose_care, is_calm
from .limits import HOUR, MINUTE, RateLimiter, ip_key
from .messages import MAX_MESSAGES, MAX_USER_CHARS, Message, clean
from .prompts import build_prompt
from .written import safe_about_suicide, written_reply

log = logging.getLogger("ayaka")

MAX_BODY_BYTES = 300_000
MAX_ACTIVE_REPLIES = 16  # below the GPU container's own limit, so "stop" always gets through
WAKE_WAIT_SECONDS = 20  # how long one /wake call waits; Modal cuts requests off at 150

BUSY = "Lots of people are talking to me right now. Try again in a moment?"
HICCUP = "I lost my train of thought there. Mind trying again?"


class Engine(Protocol):
    """The model. The real one lives in modal_app.py; tests use a fake."""

    async def ready(self) -> None: ...
    async def judge(self, messages: list[dict], letters: str) -> dict[str, float]: ...
    def stream(self, request_id: str, messages: list[dict], use_adapter: bool) -> AsyncIterator[str]: ...
    async def abort(self, request_id: str) -> None: ...


@dataclass(frozen=True)
class Settings:
    jwt_secret: str
    turnstile_secret: str
    allowed_origins: tuple[str, ...]

    def __post_init__(self):
        if len(self.jwt_secret) < 32 or not self.turnstile_secret:
            raise ValueError("JWT_SECRET (32+ characters) and TURNSTILE_SECRET must both be set")


class SessionRequest(BaseModel):
    turnstile_token: str = Field(min_length=1, max_length=2048)


class ChatRequest(BaseModel):
    messages: list[Message] = Field(min_length=1, max_length=MAX_MESSAGES)
    calm: bool = False


async def read_body[T: BaseModel](request: Request, model: type[T]) -> T:
    """Parse the body, but stop reading once it gets too big."""
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_BODY_BYTES:
            raise HTTPException(413, "That's a bit too much for me to read at once.")
    try:
        return model.model_validate_json(bytes(body))
    except ValidationError:
        raise HTTPException(422, "I couldn't read that message. Try refreshing the page?") from None


def event(**fields) -> str:
    return json.dumps(fields, ensure_ascii=False) + "\n"


class Waker:
    """Everyone who taps her while she's asleep waits on the same GPU start."""

    def __init__(self, engine: Engine):
        self._engine = engine
        self._task: asyncio.Task | None = None

    async def wait(self, seconds: float) -> bool:
        if self._task is None:
            self._task = asyncio.create_task(self._engine.ready())
        task = self._task
        done, _ = await asyncio.wait({task}, timeout=seconds)
        if not done:
            return False
        if self._task is task:
            self._task = None  # she may fall asleep again later, so the next call checks afresh
        task.result()  # raises if the GPU failed to start
        return True


def create_app(
    settings: Settings,
    engine: Engine,
    check_turnstile: Callable[[str, str, set[str]], Awaitable[bool]] = passes_turnstile,
    limiter: RateLimiter | None = None,
    wake_wait: float = WAKE_WAIT_SECONDS,
) -> FastAPI:
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.allowed_origins),
        allow_methods=["POST"],
        allow_headers=["Authorization", "Content-Type"],
        max_age=86_400,
    )
    limiter = limiter or RateLimiter()
    waker = Waker(engine)
    hostnames = {urlsplit(origin).hostname or "" for origin in settings.allowed_origins}
    active: set[str] = set()
    background: set[asyncio.Task] = set()  # keeps "stop" calls alive until they finish

    def limit(key: str, count: int, window: int, message: str) -> None:
        if not limiter.allow(key, count, window):
            raise HTTPException(429, message, headers={"Retry-After": str(min(window, MINUTE))})

    def visitor(request: Request) -> str:
        return ip_key(request.client.host if request.client else None)

    def require_session(request: Request) -> str:
        scheme, _, token = request.headers.get("authorization", "").partition(" ")
        session = read_pass(token, settings.jwt_secret) if scheme.lower() == "bearer" else None
        if session is None:
            raise HTTPException(401, "Your visit timed out. Refresh the page to keep talking.")
        return session

    @app.post("/session")
    async def session(request: Request):
        limit(f"session:{visitor(request)}", 20, HOUR, "Too many tries for now. Come back in a little while?")
        body = await read_body(request, SessionRequest)
        try:
            human = await check_turnstile(body.turnstile_token, settings.turnstile_secret, hostnames)
        except Exception:
            log.exception("Turnstile check failed")
            raise HTTPException(503, "I couldn't check you're human just now. Try again?") from None
        if not human:
            raise HTTPException(403, "I couldn't tell if you're human. Refresh the page and try again?")
        return {"token": create_pass(settings.jwt_secret), "expires_in": SESSION_SECONDS}

    @app.post("/wake")
    async def wake(request: Request):
        session_id = require_session(request)
        limit(f"wake:{session_id}", 40, 10 * MINUTE, "Give me a minute, I'm still half asleep.")
        try:
            return {"ready": await waker.wait(wake_wait)}
        except Exception:
            log.exception("The model failed to start")
            raise HTTPException(503, "I couldn't wake up just now. Try again in a bit?") from None

    @app.post("/chat")
    async def chat(request: Request):
        session_id = require_session(request)
        slow_down = "Slow down a little, I can't keep up! Try again in a minute."
        limit(f"chat:{session_id}", 12, MINUTE, slow_down)
        limit(f"chat-ip:{visitor(request)}", 200, HOUR, "We've talked a lot this hour. Take a little break?")
        limit("chat-everyone", 1000, HOUR, BUSY)

        body = await read_body(request, ChatRequest)
        said = [m.content for m in body.messages if m.role == "user"]
        if any(len(text) > MAX_USER_CHARS for text in said):
            raise HTTPException(413, "That message is too long for me. Could you shorten it?")
        try:
            turns = clean(body.messages)
        except ValueError:
            raise HTTPException(422, "Say something first?") from None
        if len(active) >= MAX_ACTIVE_REPLIES:
            raise HTTPException(503, BUSY)

        return StreamingResponse(
            reply(turns, said, body.calm),
            media_type="application/x-ndjson",
            headers={"Cache-Control": "no-store"},
        )

    async def reply(turns: list[dict], said: list[str], calm: bool) -> AsyncIterator[str]:
        """One JSON object per line: {"calm"}, then {"text"} pieces, then {"done"} or {"error"}.

        A blank line comes first, so the connection opens even if the GPU still has to start.
        """
        request_id = uuid.uuid4().hex
        active.add(request_id)
        cancelled = True
        try:
            yield "\n"
            kind = await choose_care(said, calm, engine.judge)
            yield event(calm=is_calm(kind))
            if fixed := written_reply(kind, turns):
                yield event(text=fixed)
            else:
                pieces = engine.stream(request_id, build_prompt(turns, kind), use_adapter=not is_calm(kind))
                if kind == "suicide":  # read the whole reply before the visitor does
                    yield event(text=safe_about_suicide("".join([text async for text in pieces])))
                else:
                    async for text in pieces:
                        yield event(text=text)
            cancelled = False
            yield event(done=True)
        except Exception:
            cancelled = False  # nothing left to stop, and a call here could start the GPU again
            log.exception("Reply failed")
            yield event(error=HICCUP)
        finally:
            active.discard(request_id)
            if cancelled:
                # The visitor pressed Stop or left. This runs mid-cancellation, so it needs its own task.
                task = asyncio.create_task(engine.abort(request_id))
                background.add(task)
                task.add_done_callback(background.discard)

    return app
