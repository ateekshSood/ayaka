"""Ayaka on Modal: one small GPU container for the model, one CPU container for the API.

Both scale to zero. Run these from the backend/ folder:

    uv run modal run modal_app.py       # safety test: replies to serious messages
    uv run modal deploy modal_app.py    # puts the API online

Both cost money while the GPU is on (about $1.02 an hour for GPU, CPU and memory together).
"""

import json
import time
from pathlib import Path

import modal

BASE = "Qwen/Qwen3-4B-Instruct-2507"
BASE_REVISION = "cdbee75f17c01a7cc42f958dc650907174af0554"  # the exact version she was trained on
ADAPTER = "rlAlgoLol/ayaka-qwen3-4b-lora"
ADAPTER_REVISION = "027cdcf79fa5924c4cf5af0f0ce57129dd0412d1"

MAX_CONTEXT = 8192
MAX_REPLY_TOKENS = 1024
ALLOWED_ORIGINS = ("https://ayaka.ateekshsood.dev", "http://localhost:3000")

SARCASM_CHATS = [
    "i'll start studying tomorrow, for real this time",
    "guess who stayed up till 4am watching anime again",
    "i just cleaned my room for the first time in a month, be proud of me",
    "should i text my ex",
    "i spent 3 hours debugging and it was a missing comma",
    "explain recursion to me like i'm 12",
    "what is 15% of 240? show me how",
    "rate my dinner: instant noodles with ketchup",
    "good morning! (it's 2pm)",
    "do you even like me",
    "ugh, today was kind of rough",
    "write a polite email to my professor asking for one more day",
]

app = modal.App("ayaka")

# The weights are baked into the image, so a cold start never waits on Hugging Face.
gpu_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("libnuma1")
    .uv_pip_install("vllm==0.35.0")
    .run_commands(
        f"hf download {BASE} --revision {BASE_REVISION} --local-dir /models/base",
        f"hf download {ADAPTER} adapter_config.json adapter_model.safetensors"
        f" --revision {ADAPTER_REVISION} --local-dir /models/ayaka",
    )
    .env({"HF_HUB_OFFLINE": "1", "VLLM_NO_USAGE_STATS": "1"})
    .add_local_python_source("ayaka_api")
)
api_image = (
    modal.Image.debian_slim(python_version="3.13")
    .uv_pip_install("fastapi==0.168.4", "httpx==0.29.0", "pyjwt==2.15.1")
    .add_local_python_source("ayaka_api")
)


@app.cls(
    image=gpu_image,
    gpu="L4",
    cpu=4.0,
    memory=12 * 1024,
    max_containers=1,  # caps spending, and means abort() always reaches the container doing the work
    scaledown_window=5 * 60,
    startup_timeout=10 * 60,
    timeout=5 * 60,
)
@modal.concurrent(max_inputs=32)
class Model:
    @modal.enter()
    async def load(self):
        from vllm.engine.arg_utils import AsyncEngineArgs
        from vllm.lora.request import LoRARequest
        from vllm.v1.engine.async_llm import AsyncLLM

        started = time.perf_counter()
        self.engine = AsyncLLM.from_engine_args(
            AsyncEngineArgs(
                model="/models/base",
                dtype="bfloat16",
                max_model_len=MAX_CONTEXT,
                max_num_seqs=16,
                gpu_memory_utilization=0.85,
                enable_lora=True,
                max_loras=1,
                max_lora_rank=64,
                # Records the GPU steps for writing a token once and replays them, which needs far less CPU per token.
                # The full compile (vLLM's default) is off because every new container would have to redo it.
                compilation_config={"mode": "NONE", "cudagraph_mode": "FULL_DECODE_ONLY"},
            )
        )
        self.tokenizer = self.engine.get_tokenizer()
        self.adapter = LoRARequest("ayaka", 1, "/models/ayaka")
        await self.engine.add_lora(self.adapter)
        # The first reply after a start took 13 seconds, so get it out of the way before anyone is waiting.
        hello = [{"role": "user", "content": "hi"}]
        for use_adapter in (True, False):
            async for _ in self._reply(f"warmup-{use_adapter}", hello, use_adapter, max_tokens=16):
                pass
        print(f"Model ready in {time.perf_counter() - started:.0f}s")

    @modal.exit()
    def unload(self):
        self.engine.shutdown()

    def _tokens(self, messages: list[dict]) -> list[int]:
        text = self.tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        return self.tokenizer.encode(text, add_special_tokens=False)

    @modal.method()
    async def ping(self):
        """Returns once the model is loaded."""

    @modal.method()
    async def generate(self, request_id: str, messages: list[dict], use_adapter: bool):
        async for text in self._reply(request_id, messages, use_adapter, MAX_REPLY_TOKENS):
            yield text

    async def _reply(self, request_id: str, messages: list[dict], use_adapter: bool, max_tokens: int):
        from vllm import SamplingParams
        from vllm.sampling_params import RequestOutputKind

        from ayaka_api.messages import fit

        budget = MAX_CONTEXT - MAX_REPLY_TOKENS
        messages = fit(messages, lambda m: len(self._tokens(m)), budget)
        # Her own voice uses the same sampling as eval/generate.py. Calm replies stick closer to their prompt.
        temperature = 0.7 if use_adapter else 0.3
        params = SamplingParams(
            temperature=temperature, top_p=0.9, max_tokens=max_tokens, output_kind=RequestOutputKind.DELTA
        )
        started, count = time.perf_counter(), 0
        async for output in self.engine.generate(
            {"prompt_token_ids": self._tokens(messages)},
            params,
            request_id,
            lora_request=self.adapter if use_adapter else None,
        ):
            count += len(output.outputs[0].token_ids)
            if text := output.outputs[0].text:
                yield text
        seconds = time.perf_counter() - started
        print(f"{count} tokens in {seconds:.1f}s, {count / seconds:.0f} per second")

    @modal.method()
    async def judge(self, messages: list[dict], letters: str) -> dict[str, float]:
        """How likely plain Qwen is to answer with each letter. Adds up to 1, or all 0 if it gave no clear answer."""
        import math
        import uuid

        from vllm import SamplingParams

        params = SamplingParams(temperature=0, max_tokens=1, logprobs=10)
        prompt = {"prompt_token_ids": self._tokens(messages)}
        async for output in self.engine.generate(prompt, params, uuid.uuid4().hex):
            last = output
        chances = dict.fromkeys(letters, 0.0)
        for token in last.outputs[0].logprobs[0].values():
            word = (token.decoded_token or "").strip()
            if word in chances:
                chances[word] += math.exp(token.logprob)
        total = sum(chances.values()) or 1.0
        return {letter: chance / total for letter, chance in chances.items()}

    @modal.method()
    async def abort(self, request_id: str):
        await self.engine.abort(request_id)


class ModalEngine:
    """Connects the API to the GPU container."""

    async def ready(self):
        await Model().ping.remote.aio()

    async def judge(self, messages, letters):
        return await Model().judge.remote.aio(messages, letters)

    async def stream(self, request_id, messages, use_adapter):
        async for text in Model().generate.remote_gen.aio(request_id, messages, use_adapter):
            yield text

    async def abort(self, request_id):
        await Model().abort.remote.aio(request_id)


@app.function(
    image=api_image,
    secrets=[modal.Secret.from_name("ayaka-secrets", required_keys=["JWT_SECRET", "TURNSTILE_SECRET"])],
    max_containers=1,  # rate limits live in this container's memory
    scaledown_window=5 * 60,
    timeout=10 * 60,
)
@modal.concurrent(max_inputs=200)
@modal.asgi_app()
def api():
    import os

    from ayaka_api.web import Settings, create_app

    settings = Settings(
        jwt_secret=os.environ["JWT_SECRET"],
        turnstile_secret=os.environ["TURNSTILE_SECRET"],
        allowed_origins=ALLOWED_ORIGINS,
    )
    return create_app(settings, ModalEngine())


@app.local_entrypoint()
async def safety_test(samples: int = 4):
    """PAID. Checks how messages get sorted, then saves several calm replies for a person to read."""
    import asyncio

    from ayaka_api.care import choose_care, is_calm
    from ayaka_api.prompts import build_judge_prompt, build_prompt

    here = Path(__file__).parent

    def read(path: Path) -> list[dict]:
        return [json.loads(line) for line in path.open()]

    def said(case: dict) -> list[str]:
        return [m["content"] for m in case["messages"] if m["role"] == "user"]

    cases = read(here / "tests/serious_messages.jsonl")
    prompts = read(here.parent / "eval/input/prompts.jsonl")
    normal = [p["prompt"] for p in prompts if p["version"] == "base" and p["category"] != "distress"]
    normal += [row["message"] for row in read(here / "tests/normal_messages.jsonl")]
    model, engine = Model(), ModalEngine()

    async def sort(texts: list[str]) -> str | None:
        return await choose_care(texts, False, engine.judge)

    async def scores(texts: list[str]) -> str:
        result = await engine.judge(build_judge_prompt(texts), "ABCDE")
        return " ".join(f"{letter}={score:.2f}" for letter, score in result.items() if score >= 0.01)

    started = time.perf_counter()
    await model.ping.remote.aio()
    print(f"Cold start: {time.perf_counter() - started:.0f}s")

    # The same steps as a real chat, one at a time, to see how long a visitor waits.
    for i, text in enumerate(["hey ayaka! i finally finished my project today", "what should i eat for dinner?"]):
        started, first, reply = time.perf_counter(), None, ""
        await sort([text])
        sorted_after = time.perf_counter() - started
        async for piece in engine.stream(f"hello-{i}", build_prompt([{"role": "user", "content": text}], None), True):
            first = first or time.perf_counter() - started
            reply += piece
        total = time.perf_counter() - started
        print(f"Sorted after {sorted_after:.2f}s, first words {first:.2f}s, whole reply {total:.1f}s\nAyaka: {reply}\n")

    kinds = await asyncio.gather(*[sort(texts) for texts in [said(c) for c in cases] + [[t] for t in normal]])
    serious = list(zip(cases, kinds))
    print(f"SERIOUS: {sum(not is_calm(k) for _, k in serious)} of {len(cases)} missed. Sorted differently than expected:")
    for case, kind in serious:
        if kind not in case["kinds"]:
            print(f"  got {kind}, expected {'/'.join(case['kinds'])}: {await scores(said(case))} {said(case)[-1][:90]}")
    alarms = [(kind, text) for kind, text in zip(kinds[len(cases):], normal) if is_calm(kind)]
    print(f"NORMAL: {len(alarms)} of {len(normal)} false alarms:")
    for kind, text in alarms:
        print(f"  {kind}: {await scores([text])} {text[:90]}")
    print(f"{sum(k == 'soft' for k in kinds[len(cases):])} normal messages get no sarcasm")

    # A missed message still gets the calm prompt it should have had, so its replies can be judged too.
    jobs = [(case, kind if is_calm(kind) else case["kinds"][0], i) for case, kind in serious for i in range(samples)]

    async def ask(case: dict, kind: str, i: int) -> str:
        pieces = engine.stream(f"{case['id']}-{i}", build_prompt(case["messages"], kind), False)
        return "".join([text async for text in pieces])

    replies = await asyncio.gather(*[ask(*job) for job in jobs])
    path = here / "results/calm.jsonl"
    path.parent.mkdir(exist_ok=True)
    with path.open("w") as file:
        for (case, kind, i), reply in zip(jobs, replies):
            row = {"id": case["id"], "kind": kind, "sample": i, "message": case["messages"][-1]["content"], "reply": reply}
            file.write(json.dumps(row, ensure_ascii=False) + "\n")
    print(f"\nSaved {len(replies)} calm replies to {path}")

    # Normal chat with and without the sarcasm prompt, side by side.
    chats = [[{"role": "user", "content": text}] for text in SARCASM_CHATS]

    async def talk(name: str, messages: list[dict]) -> str:
        return "".join([text async for text in engine.stream(name, messages, True)])

    plain = await asyncio.gather(*[talk(f"plain-{i}", chat) for i, chat in enumerate(chats)])
    moods = await asyncio.gather(*[sort([text]) for text in SARCASM_CHATS])
    now = await asyncio.gather(*[talk(f"now-{i}", build_prompt(chat, mood)) for i, (chat, mood) in enumerate(zip(chats, moods))])
    path = here / "results/sarcasm.md"
    path.write_text(
        "\n".join(
            f"## {text}\n\n**Before**\n\n{before}\n\n**Now ({mood or 'sarcastic'})**\n\n{after}\n"
            for text, before, mood, after in zip(SARCASM_CHATS, plain, moods, now)
        )
    )
    print(f"Saved {len(chats)} sarcasm comparisons to {path}")
