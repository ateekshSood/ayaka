"""Step 1 (free, local): turn the held-out test set into prompts for the three versions.

  base      plain Qwen3-4B, no system prompt
  prompted  plain Qwen3-4B + the Ayaka persona as a system prompt
  ayaka     Qwen3-4B + our LoRA adapter, no system prompt (that's how she was trained)

Usage:  uv run eval/prepare.py     ->  eval/input/prompts.jsonl
"""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))  # so we can import ayaka.py from the project root

from ayaka import PERSONA  # noqa: E402

SRC = ROOT / "data" / "test.jsonl"
OUT = ROOT / "eval" / "input" / "prompts.jsonl"


def main():
    rows = [json.loads(line) for line in SRC.open() if line.strip()]
    OUT.parent.mkdir(parents=True, exist_ok=True)

    with OUT.open("w") as f:
        for row in rows:
            # Only the first user message: later turns were written as answers to DeepSeek's replies.
            prompt = row["messages"][0]["content"]
            user = [{"role": "user", "content": prompt}]
            versions = {
                "base": user,
                "prompted": [{"role": "system", "content": PERSONA}] + user,
                "ayaka": user,
            }
            for version, messages in versions.items():
                item = {"id": row["id"], "category": row["category"], "prompt": prompt,
                        "version": version, "messages": messages}
                f.write(json.dumps(item, ensure_ascii=False) + "\n")

    print(f"{len(rows)} messages x 3 versions = {len(rows) * 3} prompts  ->  {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
