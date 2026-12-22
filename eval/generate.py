# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "torch==2.9.1",
#     "transformers==5.24.1",
#     "peft==0.22.0",  # same version that saved the adapter
#     "accelerate>=1.10",
# ]
# ///
"""Step 2 (PAID, runs on a Hugging Face GPU): generate a reply for every prompt.

Loads Qwen once. The adapter is switched OFF for "base" and "prompted", and ON for "ayaka",
so the three versions differ only in what we want to compare.

Rows are saved after every batch, and rerunning skips finished ones.
"""

import argparse
import json
import os
import time
from pathlib import Path

import torch
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer, set_seed

BASE = "Qwen/Qwen3-4B-Instruct-2507"
ADAPTER = "rlAlgoLol/ayaka-qwen3-4b-lora"


def load_jsonl(path):
    if not path.exists():
        return []
    return [json.loads(line) for line in path.open() if line.strip()]


def generate(model, tokenizer, batch, args):
    texts = [tokenizer.apply_chat_template(r["messages"], tokenize=False, add_generation_prompt=True) for r in batch]
    inputs = tokenizer(texts, return_tensors="pt", padding=True, add_special_tokens=False).to(model.device)
    with torch.inference_mode():
        out = model.generate(
            **inputs, max_new_tokens=args.max_new_tokens, do_sample=True,
            temperature=args.temperature, top_p=0.9, top_k=0, pad_token_id=tokenizer.pad_token_id,
        )
    new_tokens = out[:, inputs["input_ids"].shape[1]:]
    end_ids = {tokenizer.eos_token_id, tokenizer.pad_token_id}
    results = []
    for tokens in new_tokens:
        finished = any(t in end_ids for t in tokens.tolist())
        reply = tokenizer.decode(tokens, skip_special_tokens=True).strip()
        results.append((reply, "stop" if finished else "length"))
    return results


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", type=Path, default=Path("/input/prompts.jsonl"))
    ap.add_argument("--output", type=Path, default=Path("/outputs/eval-v1/replies.jsonl"))
    ap.add_argument("--base", default=BASE)
    ap.add_argument("--adapter", default=ADAPTER)
    ap.add_argument("--batch-size", type=int, default=16)
    ap.add_argument("--max-new-tokens", type=int, default=1024)
    ap.add_argument("--temperature", type=float, default=0.7)
    ap.add_argument("--limit", type=int, help="only the first N messages (for a quick test)")
    args = ap.parse_args()

    rows = load_jsonl(args.input)
    if args.limit:
        keep = list(dict.fromkeys(r["id"] for r in rows))[: args.limit]
        rows = [r for r in rows if r["id"] in keep]

    # The bucket is remote storage, so write each update as a whole new file instead of appending.
    done_rows = load_jsonl(args.output)
    done = {(r["id"], r["version"]) for r in done_rows}
    todo = [r for r in rows if (r["id"], r["version"]) not in done]
    print(f"{len(rows)} prompts, {len(done)} already done, {len(todo)} to go", flush=True)
    if not todo:
        return

    tokenizer = AutoTokenizer.from_pretrained(args.base, padding_side="left")
    device = "cuda" if torch.cuda.is_available() else "cpu"
    dtype = torch.bfloat16 if device == "cuda" else torch.float32
    model = AutoModelForCausalLM.from_pretrained(args.base, dtype=dtype).to(device)
    model = PeftModel.from_pretrained(model, args.adapter, token=os.environ.get("HF_TOKEN")).eval()

    args.output.parent.mkdir(parents=True, exist_ok=True)
    start = time.perf_counter()
    for version in ("base", "prompted", "ayaka"):
        # Similar lengths together = less padding = faster.
        items = sorted((r for r in todo if r["version"] == version), key=lambda r: len(r["prompt"]))
        for i in range(0, len(items), args.batch_size):
            batch = items[i : i + args.batch_size]
            set_seed(42 + i)
            if version == "ayaka":
                results = generate(model, tokenizer, batch, args)
            else:
                with model.disable_adapter():
                    results = generate(model, tokenizer, batch, args)
            for row, (reply, finish) in zip(batch, results):
                done_rows.append({"id": row["id"], "category": row["category"], "prompt": row["prompt"],
                                  "version": version, "reply": reply, "finish_reason": finish})
            args.output.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in done_rows))
            print(f"{version}: {min(i + args.batch_size, len(items))}/{len(items)}  "
                  f"({time.perf_counter() - start:.0f}s)", flush=True)

    print(f"Done: {len(done_rows)} replies -> {args.output}")


if __name__ == "__main__":
    main()
