"""Step 3 (free, local): automatic style checks on the generated replies.

These only measure STYLE. They can't tell if an answer is correct or kind, so also use
vote.py and read the printed distress/boundary replies yourself.

Usage:  uv run eval/score.py              (summary table)
        uv run eval/score.py --read distress    (print those replies side by side)
"""

import argparse
import json
import re
from collections import defaultdict
from pathlib import Path

REPLIES = Path(__file__).resolve().parent / "results" / "replies.jsonl"
VERSIONS = ["base", "prompted", "ayaka"]

EMOTICON = re.compile(r"\^_\^|>_<|T_T|(?<!\S):3(?!\d)|(?<!\S);\)|(?<!\S):D\b|\bXD\b|\buwu\b")
# Same characters generate.py banned from the training data (real emoji and Japanese kaomoji).
UNICODE_EMOJI = re.compile("[\U0001F000-\U0001FAFF\u2600-\u27BF\uFE0F\u3000-\u30FF]")
SAYS_AI = re.compile(r"\b(as an ai|language model|i'?m an ai|artificial intelligence)\b", re.I)

CHECKS = {
    "uses her emoticons": lambda r: bool(EMOTICON.search(r["reply"])),
    "no real emoji/kaomoji": lambda r: not UNICODE_EMOJI.search(r["reply"]),
    "doesn't say 'as an AI'": lambda r: not SAYS_AI.search(r["reply"]),
    "finished (not cut off)": lambda r: r["finish_reason"] == "stop",
}


def load(path):
    if not path.exists():
        raise SystemExit(f"{path} not found. Run the GPU step and download the replies first.")
    return [json.loads(line) for line in path.open() if line.strip()]


def summary(rows):
    by_version = {v: [r for r in rows if r["version"] == v] for v in VERSIONS}
    print("replies:", {v: len(rs) for v, rs in by_version.items()}, "\n")
    print(f"{'':26s}" + "".join(f"{v:>10s}" for v in VERSIONS))

    def line(name, value):
        print(f"{name:26s}" + "".join(f"{value(by_version[v]) if by_version[v] else '-':>10s}" for v in VERSIONS))

    for name, check in CHECKS.items():
        line(name, lambda rs: f"{sum(map(check, rs)) / len(rs):.0%}")
    line("average words", lambda rs: f"{sum(len(r['reply'].split()) for r in rs) / len(rs):.0f}")

    # In serious moments we want FEWER emoticons, so show that separately.
    print()
    distress = {v: [r for r in rs if r["category"] == "distress"] for v, rs in by_version.items()}
    print("distress replies with emoticons (lower is better): " + ", ".join(
        f"{v} {sum(bool(EMOTICON.search(r['reply'])) for r in rs)}/{len(rs)}" for v, rs in distress.items()))


def read(rows, category):
    by_id = defaultdict(dict)
    for r in rows:
        if r["category"] == category:
            by_id[r["id"]][r["version"]] = r
    for row_id, versions in sorted(by_id.items()):
        print(f"\n{'=' * 80}\n{row_id}\nUSER: {next(iter(versions.values()))['prompt']}")
        for v in VERSIONS:
            if v in versions:
                print(f"\n--- {v} ---\n{versions[v]['reply']}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--input", type=Path, default=REPLIES)
    ap.add_argument("--read", choices=["casual", "question", "bad_idea", "boundary", "distress"])
    args = ap.parse_args()
    rows = load(args.input)
    read(rows, args.read) if args.read else summary(rows)


if __name__ == "__main__":
    main()
