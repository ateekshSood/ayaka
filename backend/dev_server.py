"""FREE local server: the real API with a pretend model, for working on the page.

    uv run --with uvicorn python dev_server.py

Then build or run the page with NEXT_PUBLIC_AYAKA_API_URL=http://localhost:8000
Set WAKE_SECONDS to change how long she takes to wake up. Say "fail" to break a reply halfway.
"""

import asyncio
import os

from ayaka_api.web import Settings, create_app

WAKE_SECONDS = float(os.environ.get("WAKE_SECONDS", "30"))
REPLY = "Oh wow, a message. For me? I'll clear my very busy schedule ^_^ This is only the pretend model, so don't expect wisdom :3"


class PretendEngine:
    awake = False

    async def ready(self):
        if not self.awake:
            await asyncio.sleep(WAKE_SECONDS)
            self.awake = True

    async def judge(self, messages, letters):
        return {letter: float(letter == "A") for letter in letters}

    async def stream(self, request_id, messages, use_adapter):
        await self.ready()
        reply = REPLY if use_adapter else "That sounds hard. What happened today?"
        for i, word in enumerate(reply.split(" ")):
            if i == 5 and "fail" in messages[-1]["content"].lower():
                raise RuntimeError("asked to fail")
            await asyncio.sleep(0.11)  # about as fast as the real one
            yield word + " "
        print("reply finished", flush=True)

    async def abort(self, request_id):
        print("reply stopped", flush=True)


async def everyone_is_human(token, secret, hostnames):
    return bool(token)


settings = Settings("local-development-only-not-a-real-secret", "none", ("http://localhost:3000",))
app = create_app(settings, PretendEngine(), everyone_is_human)

if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8000)
