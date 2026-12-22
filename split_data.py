"""Split data/ayaka_sft.jsonl into a train set and a held-out test set. Free: no API calls.

  data/train.jsonl  -> what the model trains on (only the "messages" field)
  data/test.jsonl   -> never trained on; used later to evaluate (keeps id + category)

Usage:  uv run split_data.py            (holds out ~100 conversations)
        uv run split_data.py --test 150
"""

import argparse
import json
import random
from collections import Counter, defaultdict
from pathlib import Path

SRC = Path("data/ayaka_sft.jsonl")
TRAIN = Path("data/train.jsonl")
TEST = Path("data/test.jsonl")


def problems(convo):
    """Return a list of reasons this conversation is malformed (empty list = OK)."""
    msgs = convo.get("messages", [])
    issues = []
    if not msgs:
        return ["no messages"]
    if msgs[0]["role"] != "user":
        issues.append("doesn't start with user")
    if msgs[-1]["role"] != "assistant":
        issues.append("doesn't end with assistant")
    for a, b in zip(msgs, msgs[1:]):
        if a["role"] == b["role"]:
            issues.append("two messages in a row from the same role")
            break
    if any(not m["content"].strip() for m in msgs):
        issues.append("empty message")
    return issues


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--test", type=int, default=100, help="roughly how many conversations to hold out")
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    rows = [json.loads(line) for line in SRC.open() if line.strip()]

    # 1. Sanity check: drop anything malformed.
    good, bad = [], Counter()
    for r in rows:
        issues = problems(r)
        if issues:
            bad[issues[0]] += 1
        else:
            good.append(r)
    print(f"Loaded {len(rows)} conversations, {len(good)} OK, {sum(bad.values())} dropped {dict(bad)}")

    # 2. Group by category so the test set has the same mix as the training set.
    by_cat = defaultdict(list)
    for r in good:
        by_cat[r["category"]].append(r)

    # 3. Shuffle each category (fixed seed = same split every time) and take a slice for test.
    rng = random.Random(args.seed)
    frac = args.test / len(good)
    train, test = [], []
    for cat in sorted(by_cat):
        items = by_cat[cat]
        rng.shuffle(items)
        n_test = max(2, round(len(items) * frac))
        test += items[:n_test]
        train += items[n_test:]
    rng.shuffle(train)

    # 4. Write the files.
    with TRAIN.open("w") as f:
        for r in train:
            f.write(json.dumps({"messages": r["messages"]}, ensure_ascii=False) + "\n")
    with TEST.open("w") as f:
        for r in test:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")

    print(f"\ntrain: {len(train):5d}  -> {TRAIN}")
    print(f"test:  {len(test):5d}  -> {TEST}")
    print("\nper category (train / test):")
    tr, te = Counter(), Counter(r["category"] for r in test)
    for cat, items in by_cat.items():
        tr[cat] = len(items) - te[cat]
    for cat in sorted(by_cat):
        print(f"  {cat:10s} {tr[cat]:5d} / {te[cat]:3d}")


if __name__ == "__main__":
    main()
