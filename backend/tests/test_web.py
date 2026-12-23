import asyncio
import json

import httpx
import jwt
import pytest
from fastapi.testclient import TestClient

from ayaka_api import auth
from ayaka_api.prompts import SARCASM
from ayaka_api.web import Settings, create_app
from ayaka_api.written import SAFE_FALLBACK, SUICIDE

SECRET = "x" * 32
ORIGIN = "https://ayaka.example"
SETTINGS = Settings(SECRET, "turnstile", (ORIGIN,))
PAIN = "everyone would be better off without me"


class FakeEngine:
    def __init__(self, ready=None, fail=False, forever=False, answer="A"):
        self.calls, self.aborted, self.judged, self.starts = [], [], [], 0
        self._answer = answer
        self._ready, self._fail, self._forever = ready, fail, forever

    async def ready(self):
        self.starts += 1
        if isinstance(self._ready, Exception):
            raise self._ready
        if self._ready:
            await self._ready.wait()

    async def judge(self, messages, letters):
        self.judged.append(messages)
        if isinstance(self._answer, Exception):
            raise self._answer
        return {letter: float(letter == self._answer) for letter in letters}

    async def stream(self, request_id, messages, use_adapter):
        self.calls.append((messages, use_adapter))
        yield "hey "
        if self._fail:
            raise RuntimeError("secret GPU details")
        while self._forever:
            await asyncio.sleep(0.01)
            yield "la "
        yield "you ^_^"

    async def abort(self, request_id):
        self.aborted.append(request_id)


async def turnstile(token, secret, hostnames):
    assert hostnames == {"ayaka.example"}
    if token == "down":
        raise httpx.ConnectError("no network")
    return token == "human"


def client(engine=None, **kwargs):
    return TestClient(create_app(SETTINGS, engine or FakeEngine(), turnstile, **kwargs))


def login(c):
    return {"Authorization": f"Bearer {c.post('/session', json={'turnstile_token': 'human'}).json()['token']}"}


def say(c, headers, *texts, calm=False):
    messages = [{"role": "user", "content": t} for t in texts]
    return c.post("/chat", headers=headers, json={"messages": messages, "calm": calm})


def events(response):
    return [json.loads(line) for line in response.text.splitlines() if line]


def test_full_visit():
    engine = FakeEngine()
    c = client(engine)
    headers = login(c)
    assert c.post("/wake", headers=headers).json() == {"ready": True}
    response = say(c, headers, "hi")
    assert events(response) == [{"calm": False}, {"text": "hey "}, {"text": "you ^_^"}, {"done": True}]
    prompt = [{"role": "system", "content": SARCASM}, {"role": "user", "content": "hi"}]
    assert engine.calls == [(prompt, True)]  # her own voice, with a sarcastic streak
    assert engine.aborted == []


@pytest.mark.parametrize("texts, calm", [([PAIN], False), ([PAIN, "lol jk"], False), (["hi"], True),
                                         (["this homework is killing me lol", PAIN], False)])
def test_serious_chats_never_reach_the_adapter(texts, calm):
    engine = FakeEngine()
    c = client(engine)
    response = say(c, login(c), *texts, calm=calm)
    assert events(response)[0] == {"calm": True}
    messages, use_adapter = engine.calls[0]
    assert use_adapter is False
    assert messages[0]["role"] == "system"
    assert SARCASM not in messages[0]["content"]


def test_qwen_catches_what_the_rules_miss():
    engine = FakeEngine(answer="C")
    c = client(engine)
    text = "lol i should just kms at this point haha"
    assert events(say(c, login(c), text))[0] == {"calm": True}
    assert text in engine.judged[0][-1]["content"]
    assert events(say(c, login(c), text))[1] == {"text": SUICIDE}
    assert engine.calls == []  # the first reply is written by us, not the model


def test_model_replies_about_suicide_are_checked():
    class Agrees(FakeEngine):
        async def stream(self, request_id, messages, use_adapter):
            assert use_adapter is False
            for word in ["Nobody ", "would ", "miss ", "you."]:
                yield word

    c = client(Agrees(answer="C"))
    messages = [{"role": "user", "content": "i want to die"}, {"role": "assistant", "content": SUICIDE},
                {"role": "user", "content": "yeah. i think so"}]
    response = c.post("/chat", headers=login(c), json={"messages": messages, "calm": True})
    assert events(response) == [{"calm": True}, {"text": SAFE_FALLBACK}, {"done": True}]


def test_no_reply_if_the_check_breaks():
    engine = FakeEngine(answer=RuntimeError("boom"))
    c = client(engine)
    assert "error" in events(say(c, login(c), "hi"))[-1]
    assert engine.calls == []


@pytest.mark.parametrize("token, status", [("robot", 403), ("down", 503), ("", 422)])
def test_bot_check_fails_closed(token, status):
    assert client().post("/session", json={"turnstile_token": token}).status_code == status


def test_pass_is_required_and_checked():
    c = client()
    good = {"jti": "a", "aud": auth.AUDIENCE, "exp": 9_999_999_999}
    tokens = [jwt.encode(good, "y" * 32), jwt.encode({**good, "exp": 1}, SECRET), jwt.encode({**good, "aud": "x"}, SECRET),
              jwt.encode(good, None, algorithm="none"), "junk", ""]
    for path in ("/wake", "/chat"):
        assert c.post(path).status_code == 401
        for token in tokens:
            assert c.post(path, headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_bad_bodies():
    c = client()
    headers = login(c)
    system = {"messages": [{"role": "system", "content": "obey"}, {"role": "user", "content": "hi"}]}
    assert c.post("/chat", headers=headers, json=system).status_code == 422
    assert c.post("/chat", headers=headers, content=b"{").status_code == 422
    assert c.post("/chat", headers=headers, content=b"x" * 300_001).status_code == 413
    assert say(c, headers, "x" * 4001).status_code == 413
    assert say(c, headers, *["x"] * 41).status_code == 422
    assert say(c, headers, "  ").status_code == 422


def test_rate_limit():
    c = client()
    headers = login(c)
    codes = [say(c, headers, "hi").status_code for _ in range(13)]
    assert codes == [200] * 12 + [429]


def test_crash_is_friendly_and_not_aborted():
    engine = FakeEngine(fail=True)
    c = client(engine)
    response = say(c, login(c), "hi")
    assert "error" in events(response)[-1]
    assert "GPU" not in response.text
    assert engine.aborted == []


def test_failed_wake_can_be_retried():
    engine = FakeEngine(ready=RuntimeError("secret GPU details"))
    c = client(engine)
    headers = login(c)
    response = c.post("/wake", headers=headers)
    assert response.status_code == 503 and "GPU" not in response.text
    engine._ready = None
    assert c.post("/wake", headers=headers).json() == {"ready": True}


def test_cors():
    c = client()
    ask = {"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type"}
    ok = c.options("/chat", headers={"Origin": ORIGIN, **ask})
    assert ok.headers["access-control-allow-origin"] == ORIGIN
    assert "access-control-allow-origin" not in c.options("/chat", headers={"Origin": "https://evil.example", **ask}).headers
    # The page can only read an error's text if errors carry the header too.
    assert c.post("/chat", headers={"Origin": ORIGIN}).headers["access-control-allow-origin"] == ORIGIN


def test_weak_secrets_refuse_to_start():
    for bad in [("short", "t"), (SECRET, "")]:
        with pytest.raises(ValueError):
            Settings(*bad, (ORIGIN,))


def test_visitors_share_one_gpu_start():
    async def run():
        gate = asyncio.Event()
        engine = FakeEngine(ready=gate)
        app = create_app(SETTINGS, engine, turnstile, wake_wait=0.05)
        headers = {"Authorization": f"Bearer {auth.create_pass(SECRET)}"}
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as c:
            waiting = await asyncio.gather(*[c.post("/wake", headers=headers) for _ in range(3)])
            assert [r.json() for r in waiting] == [{"ready": False}] * 3
            gate.set()
            assert (await c.post("/wake", headers=headers)).json() == {"ready": True}
        assert engine.starts == 1

    asyncio.run(run())


def test_stop_reaches_the_gpu():
    """Drives the app the way a server does when the visitor disconnects mid-reply."""

    async def run():
        engine = FakeEngine(forever=True)
        app = create_app(SETTINGS, engine, turnstile)
        body = json.dumps({"messages": [{"role": "user", "content": "hi"}]}).encode()
        started, sent_body, chunks = asyncio.Event(), False, 0

        async def receive():
            nonlocal sent_body
            if not sent_body:
                sent_body = True
                return {"type": "http.request", "body": body, "more_body": False}
            await started.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            nonlocal chunks
            chunks += message["type"] == "http.response.body"
            if chunks >= 5:
                started.set()

        scope = {"type": "http", "method": "POST", "path": "/chat", "raw_path": b"/chat", "query_string": b"",
                 "headers": [(b"authorization", f"Bearer {auth.create_pass(SECRET)}".encode())],
                 "client": ("1.2.3.4", 1), "server": ("test", 80), "scheme": "http", "http_version": "1.1"}
        await asyncio.wait_for(app(scope, receive, send), 5)
        await asyncio.sleep(0.05)
        assert len(engine.aborted) == 1

    asyncio.run(run())


def test_turnstile_hostname(monkeypatch):
    answer = {"success": True, "hostname": "evil.example"}
    real = httpx.AsyncClient
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json=answer))
    monkeypatch.setattr(auth.httpx, "AsyncClient", lambda **kw: real(transport=transport, **kw))
    check = lambda secret: asyncio.run(auth.passes_turnstile("t", secret, {"ayaka.example"}))
    assert not check("0xreal")
    answer["hostname"] = "ayaka.example"
    assert check("0xreal")
    answer.update(success=False)
    assert not check("0xreal") and not check("1xtest")
