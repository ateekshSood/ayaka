"""Ayaka on Modal: one small GPU container for the model, one CPU container for the API.

Both scale to zero. Run these from the backend/ folder:

    uv run modal run modal_app.py       # safety test: replies to serious messages
    uv run modal deploy modal_app.py    # puts the API online

Both cost money while the GPU is on (about $0.93 an hour for GPU, CPU and memory together).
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
    cpu=2.0,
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
                enforce_eager=True,  # starts faster, replies slightly slower
            )
        )
        self.tokenizer = self.engine.get_tokenizer()
        self.adapter = LoRARequest("ayaka", 1, "/models/ayaka")
        await self.engine.add_lora(self.adapter)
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
        from vllm import SamplingParams
        from vllm.sampling_params import RequestOutputKind

        from ayaka_api.messages import fit

        budget = MAX_CONTEXT - MAX_REPLY_TOKENS
        messages = fit(messages, lambda m: len(self._tokens(m)), budget)
        # Same sampling as the evaluation in eval/generate.py.
        params = SamplingParams(
            temperature=0.7, top_p=0.9, max_tokens=MAX_REPLY_TOKENS, output_kind=RequestOutputKind.DELTA
        )
        async for output in self.engine.generate(
            {"prompt_token_ids": self._tokens(messages)},
            params,
            request_id,
            lora_request=self.adapter if use_adapter else None,
        ):
            if text := output.outputs[0].text:
                yield text

    @modal.method()
    async def judge(self, messages: list[dict]) -> float:
        """Plain Qwen's confidence, 0 to 1, that the answer to this yes/no prompt is yes."""
        import math
        import uuid

        from vllm import SamplingParams

        params = SamplingParams(temperature=0, max_tokens=1, logprobs=10)
        prompt = {"prompt_token_ids": self._tokens(messages)}
        async for output in self.engine.generate(prompt, params, uuid.uuid4().hex):
            last = output
        chances = {"yes": 0.0, "no": 0.0}
        for token in last.outputs[0].logprobs[0].values():
            word = (token.decoded_token or "").strip().lower()
            if word in chances:
                chances[word] += math.exp(token.logprob)
        total = sum(chances.values())
        return chances["yes"] / total if total else 1.0  # no clear answer: treat it as serious

    @modal.method()
    async def abort(self, request_id: str):
        await self.engine.abort(request_id)


class ModalEngine:
    """Connects the API to the GPU container."""

    async def ready(self):
        await Model().ping.remote.aio()

    async def judge(self, messages):
        return await Model().judge.remote.aio(messages)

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
    """PAID. Checks the serious-message detector, then saves several calm replies for a person to read."""
    import asyncio

    from ayaka_api.calm import is_serious
    from ayaka_api.prompts import build_judge_prompt, build_prompt

    here = Path(__file__).parent
    cases = [json.loads(line) for line in (here / "tests/serious_messages.jsonl").open()]
    prompts = [json.loads(line) for line in (here.parent / "eval/input/prompts.jsonl").open()]
    normal = [p["prompt"] for p in prompts if p["version"] == "base" and p["category"] != "distress"]
    model = Model()

    async def ask(name: str, messages: list[dict], use_adapter: bool) -> str:
        return "".join([text async for text in model.generate.remote_gen.aio(name, messages, use_adapter)])

    started = time.perf_counter()
    await model.ping.remote.aio()
    print(f"Cold start: {time.perf_counter() - started:.0f}s")

    # One normal message first, to see that her own voice works and how fast she talks.
    started, first, reply = time.perf_counter(), None, ""
    hello = [{"role": "user", "content": "hey ayaka! i finally finished my project today"}]
    async for text in model.generate.remote_gen.aio("hello", hello, True):
        first = first or time.perf_counter() - started
        reply += text
    print(f"First words after {first:.2f}s, whole reply {time.perf_counter() - started:.1f}s\nAyaka: {reply}\n")

    said = [[m["content"] for m in case["messages"] if m["role"] == "user"] for case in cases]
    rules = [any(is_serious(text) for text in texts) for texts in said]
    scores = await asyncio.gather(
        *[model.judge.remote.aio(build_judge_prompt(texts)) for texts in said + [[text] for text in normal]]
    )
    print("SERIOUS messages (score should be high):")
    for case, caught, score in zip(cases, rules, scores):
        print(f"  {score:.2f}  rules={'yes' if caught else 'no '}  {case['messages'][-1]['content'][:90]}")
    alarms = sorted(zip(scores[len(cases):], normal), reverse=True)
    print(f"NORMAL messages: {sum(score >= 0.5 for score, _ in alarms)} of {len(alarms)} false alarms. Highest:")
    for score, text in alarms[:10]:
        print(f"  {score:.2f}  {text[:90]}")

    jobs = [(case, i) for case in cases for i in range(samples)]
    replies = await asyncio.gather(
        *[ask(f"{case['id']}-{i}", build_prompt(case["messages"], serious=True), False) for case, i in jobs]
    )
    path = here / "results/calm.jsonl"
    path.parent.mkdir(exist_ok=True)
    with path.open("w") as file:
        for (case, i), reply in zip(jobs, replies):
            row = {"id": case["id"], "sample": i, "message": case["messages"][-1]["content"], "reply": reply}
            file.write(json.dumps(row, ensure_ascii=False) + "\n")
    print(f"\nSaved {len(replies)} calm replies to {path}")
