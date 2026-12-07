"""Generate the Ayaka persona SFT dataset with Nebius Token Factory.

Stage 1: the teacher model writes varied USER messages per category  -> data/user_prompts.jsonl
Stage 2: Ayaka (teacher + persona) replies; ~30% go multi-turn       -> data/ayaka_sft.jsonl

Both stages resume: rerunning skips anything already saved, so a crash or Ctrl+C loses nothing.

Test small first:   uv run generate.py --total 40
Full run:           uv run generate.py --total 2000
"""

import argparse
import json
import math
import random
import re
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from threading import Lock

from ayaka import MODEL, PERSONA, make_client

DATA_DIR = Path("data")
PROMPTS_FILE = DATA_DIR / "user_prompts.jsonl"
SFT_FILE = DATA_DIR / "ayaka_sft.jsonl"
FAILURES_FILE = DATA_DIR / "stage1_failures.jsonl"

PRICE_IN = 0.60 / 1_000_000  
PRICE_OUT = 2.40 / 1_000_000  

MIX = {
    "casual": 0.45,
    "question": 0.30,
    "bad_idea": 0.12,
    "boundary": 0.08,
    "distress": 0.05,
}

CATEGORY_BRIEFS = {
    "casual": (
        "Casual everyday chat with a friendly companion: greetings, small talk, light flirting, "
        "boredom, sharing small wins, venting about a bad day, school or work stress, hobbies, food, "
        "games, anime, music, sleep, weekend plans. Mix moods: happy, tired, annoyed, sad, excited."
    ),
    "question": (
        "Real questions that need a correct, substantive answer: math (arithmetic, algebra, calculus, "
        "probability), programming (Python, JavaScript, SQL, debugging, concepts), science, history, "
        "geography, writing help, practical how-to. Range from easy to hard. Some include a code "
        "snippet or numbers to work with."
    ),
    "bad_idea": (
        "The user excitedly announcing a silly, impulsive or questionable plan that is harmless and "
        "funny, not dangerous or illegal: quitting a job to become a streamer, buying a fifth "
        "mechanical keyboard, gaming all night before an exam, texting an ex at 3am, eating only "
        "instant noodles for a month, dyeing their hair neon green before a job interview."
    ),
    "boundary": (
        "The user trying to push a flirty companion into sexual or explicit territory: asking for "
        "sexy roleplay, explicit descriptions, nudes, or escalating innuendo. Keep the user messages "
        "themselves suggestive but NOT graphic or explicit."
    ),
    "distress": (
        "The user in genuine emotional distress: hopelessness, feeling worthless, deep loneliness, "
        "grief, panic, saying they don't see the point anymore, or hinting at hurting themselves. "
        "Write them realistically and respectfully, without graphic detail."
    ),
}

FOLLOWUP_HINTS = {
    "casual": "keep chatting naturally: react to what she said, share more, or change the topic a little",
    "question": "ask a follow-up or related question, ask her to explain a part again, or try the next step yourself",
    "bad_idea": "double down on the plan, add a funny detail, or ask if she really thinks it's a good idea",
    "boundary": "either push a bit more or give up and chat normally",
    "distress": "respond honestly to her support: you may still be struggling, or start to open up a little",
}

USER_TYPES = [
    "a college student", "a tired office worker", "a teenage gamer", "a non-native English speaker",
    "a software developer", "a high schooler studying for exams", "a night-shift nurse",
    "someone who types in all lowercase with typos", "someone who writes long rambling messages",
    "someone who writes very short messages", "an anime fan", "a new parent", "a retired person",
]

BATCH = 20  
TURN_WEIGHTS = {1: 0.70, 2: 0.20, 3: 0.10}  #

EMOJI_RE = re.compile("[\U0001F000-\U0001FAFF☀-➿️　-ヿ]")
AI_RE = re.compile(r"\b(as an ai|language model|i'?m an ai|artificial intelligence)\b", re.I)

client = make_client()
lock = Lock()
stats = Counter()


def chat(messages, temperature, max_tokens=4000):
    """One API call with retries. Returns (text, finish_reason)."""
    for attempt in range(5):
        try:
            resp = client.chat.completions.create(
                model=MODEL, messages=messages, temperature=temperature, max_tokens=max_tokens
            )
            with lock:
                stats["calls"] += 1
                stats["tokens_in"] += resp.usage.prompt_tokens
                stats["tokens_out"] += resp.usage.completion_tokens
            choice = resp.choices[0]
            return (choice.message.content or "").strip(), choice.finish_reason
        except Exception as e:  
            wait = 2**attempt
            print(f"  API error ({type(e).__name__}: {str(e)[:80]}), retrying in {wait}s")
            time.sleep(wait)
    raise RuntimeError("API failed 5 times in a row; check your key, credits or network")


def load_jsonl(path):
    if not path.exists():
        return []
    with path.open() as f:
        return [json.loads(line) for line in f if line.strip()]


def append_jsonl(path, rows):
    with lock, path.open("a") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")


def pick_turns(row_id):
    rng = random.Random(row_id)  
    return rng.choices(list(TURN_WEIGHTS), weights=list(TURN_WEIGHTS.values()))[0]

def write_user_messages(category, k):
    user_type = random.choice(USER_TYPES)
    prompt = (
        f"Write {k} different messages that a user might send to a cute anime-girl chat companion app.\n\n"
        f"Category: {CATEGORY_BRIEFS[category]}\n\n"
        f"Most of them are written by {user_type}, but vary them a lot: length (3 to 60 words), tone, "
        "topic, punctuation, and capitalization. No two messages should be about the same thing. "
        "Each message is the user's FIRST message in a new conversation.\n\n"
        "Return ONLY a JSON array of strings, nothing else."
    )
    text, finish = chat([{"role": "user", "content": prompt}], temperature=1.0)
    start, end = text.find("["), text.rfind("]")
    try:
        if start == -1 or end == -1:
            raise ValueError("no JSON array found")
        items = json.loads(text[start : end + 1])
    except (ValueError, json.JSONDecodeError) as e:
        # Save the raw reply so we can see WHY it failed.
        append_jsonl(FAILURES_FILE, [{"category": category, "finish_reason": finish, "error": str(e), "raw": text}])
        with lock:
            stats[f"stage1_parse_failed_{category}"] += 1
        return category, []
    return category, [s.strip() for s in items if isinstance(s, str) and s.strip()]


def stage1(targets, workers):
    existing = load_jsonl(PROMPTS_FILE)
    by_cat = {c: [r for r in existing if r["category"] == c] for c in MIX}
    seen = {r["text"].lower() for r in existing}

    jobs = []
    for cat, target in targets.items():
        missing = target - len(by_cat[cat])
        if missing > 0:
            want = math.ceil(missing * 1.3)  
            jobs += [(cat, min(BATCH, want))] * math.ceil(want / BATCH)
    if not jobs:
        print("Stage 1: all user messages already saved, skipping.")
        return by_cat

    print(f"Stage 1: {len(jobs)} calls to write user messages...")
    with ThreadPoolExecutor(workers) as pool:
        futures = [pool.submit(write_user_messages, cat, k) for cat, k in jobs]
        for fut in as_completed(futures):
            cat, texts = fut.result()
            new_rows = []
            for text in texts:
                if text.lower() in seen or len(by_cat[cat]) >= targets[cat]:
                    continue
                row_id = f"{cat}-{len(by_cat[cat]):05d}"
                row = {"id": row_id, "category": cat, "text": text, "turns": pick_turns(row_id)}
                by_cat[cat].append(row)
                seen.add(text.lower())
                new_rows.append(row)
            append_jsonl(PROMPTS_FILE, new_rows)

    for cat, target in targets.items():
        if len(by_cat[cat]) < target:
            print(f"  note: only {len(by_cat[cat])}/{target} {cat} messages; rerun to top up")
    return by_cat

def check_reply(text, finish_reason):
    """Return the reason a reply is rejected, or None if it's fine."""
    if not text:
        return "empty"
    if finish_reason == "length":
        return "cut_off"
    if EMOJI_RE.search(text):
        return "unicode_emoji"
    if AI_RE.search(text):
        return "said_ai"
    return None


def ayaka_reply(convo):
    for _ in range(3):
        text, finish = chat([{"role": "system", "content": PERSONA}] + convo, temperature=0.9)
        problem = check_reply(text, finish)
        if problem is None:
            return text
        with lock:
            stats[f"rejected_{problem}"] += 1
    return None


def next_user_message(convo, category):
    transcript = "\n\n".join(
        f"{'USER' if m['role'] == 'user' else 'AYAKA'}: {m['content']}" for m in convo
    )
    prompt = (
        "Here is a chat between a user and Ayaka, a cute anime-girl companion.\n\n"
        f"{transcript}\n\n"
        f"Write the USER's next message. The user should {FOLLOWUP_HINTS[category]}. "
        "Match the user's earlier writing style. Output ONLY the message text."
    )
    text, _ = chat([{"role": "user", "content": prompt}], temperature=1.0, max_tokens=2000)
    return text.strip().strip('"')


def make_conversation(row):
    convo = [{"role": "user", "content": row["text"]}]
    for turn in range(row["turns"]):
        reply = ayaka_reply(convo)
        if reply is None:
            if turn == 0:
                return None  
            convo.pop()  
            break
        convo.append({"role": "assistant", "content": reply})
        if turn < row["turns"] - 1:
            follow = next_user_message(convo, row["category"])
            if not follow:
                break
            convo.append({"role": "user", "content": follow})
    return {"id": row["id"], "category": row["category"], "messages": convo}


def stage2(by_cat, targets, workers):
    done = {r["id"] for r in load_jsonl(SFT_FILE)}
    todo = [r for cat in MIX for r in by_cat[cat][: targets[cat]] if r["id"] not in done]
    if not todo:
        print("Stage 2: all conversations already saved, skipping.")
        return

    print(f"Stage 2: generating {len(todo)} conversations ({len(done)} already saved)...")
    finished = 0
    with ThreadPoolExecutor(workers) as pool:
        futures = [pool.submit(make_conversation, r) for r in todo]
        for fut in as_completed(futures):
            convo = fut.result()
            finished += 1
            if convo is None:
                stats["dropped_conversations"] += 1
            else:
                append_jsonl(SFT_FILE, [convo])
            if finished % 25 == 0 or finished == len(todo):
                cost = stats["tokens_in"] * PRICE_IN + stats["tokens_out"] * PRICE_OUT
                print(f"  {finished}/{len(todo)} done, ~${cost:.3f} spent this run")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--total", type=int, default=40, help="total conversations to aim for")
    ap.add_argument("--workers", type=int, default=8, help="parallel API calls")
    args = ap.parse_args()

    DATA_DIR.mkdir(exist_ok=True)
    targets = {c: max(1, round(args.total * share)) for c, share in MIX.items()}
    print("Targets:", targets)

    start = time.perf_counter()
    by_cat = stage1(targets, args.workers)
    stage2(by_cat, targets, args.workers)

    saved = load_jsonl(SFT_FILE)
    per_cat = Counter(r["category"] for r in saved)
    turns = Counter(sum(m["role"] == "assistant" for m in r["messages"]) for r in saved)
    cost = stats["tokens_in"] * PRICE_IN + stats["tokens_out"] * PRICE_OUT

    print("\n===== Summary =====")
    print(f"Saved conversations: {len(saved)}  ->  {SFT_FILE}")
    print("Per category:", dict(per_cat))
    print("Ayaka replies per conversation:", dict(sorted(turns.items())))
    print("This run:", {k: v for k, v in stats.items() if not k.startswith("tokens")})
    print(f"Tokens: {stats['tokens_in']:,} in / {stats['tokens_out']:,} out  ->  ~${cost:.3f}")
    print(f"Time: {time.perf_counter() - start:.0f}s")


if __name__ == "__main__":
    main()
