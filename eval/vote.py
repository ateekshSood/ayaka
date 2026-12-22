"""Blind A/B voting page: compare two chatbot versions without knowing which is which.

    uv run eval/vote.py              # open http://127.0.0.1:8765 and vote
    uv run eval/vote.py --results    # print the results once voting is finished

Reads eval/results/replies.jsonl and saves each vote to eval/results/votes-round2.jsonl,
so you can stop with Ctrl+C and carry on later. Votes are matched to replies by id:
if you regenerate the replies, use a new --votes file.

You vote on 20 pairs, picked to cover every category (--all for every pair). Pairs already seen
in the first round (votes-round1.jsonl) are left out. Real emoji are hidden on both sides:
"prompted" uses them in 93% of replies and Ayaka never does, so they gave away who was who.
score.py measures the emoji rule separately.
"""

import argparse
import json
import math
import os
import random
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock

RESULTS_DIR = Path(__file__).resolve().parent / "results"
VERSIONS = ("prompted", "ayaka")
WINNERS = (*VERSIONS, "tie", "both_bad")
SEED = "blind-vote-2"  # changing this changes the pair order and the sides
ROUND_1 = RESULTS_DIR / "votes-round1.jsonl"
# 20 pairs in roughly the test set's mix, with at least 2 from the small categories.
SAMPLE = {"casual": 8, "question": 6, "bad_idea": 2, "boundary": 2, "distress": 2}

EMOJI = "[\U0001F000-\U0001FAFF\u2600-\u27BF\u2B00-\u2BFF\uFE0F\u200D\u20E3]+"


# ---------- Loading the data ----------

def read_jsonl(path):
    """Return the JSON objects in a file, one per non-empty line."""
    rows = []
    for number, line in enumerate(path.read_text(encoding="utf-8").split("\n"), start=1):
        if line.strip():
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError as error:
                sys.exit(f"{path}, line {number} is not valid JSON: {error}")
    return rows


def load_pairs(path):
    """Return (pairs in voting order, ids that lack one of the two versions)."""
    by_id = {}
    for row in read_jsonl(path):
        item = by_id.setdefault(
            row["id"],
            {"id": row["id"], "category": row["category"], "prompt": row["prompt"], "replies": {}},
        )
        if row["version"] in VERSIONS:
            item["replies"][row["version"]] = row["reply"]

    ids = sorted(by_id)
    random.Random(SEED).shuffle(ids)
    pairs = [by_id[i] for i in ids if len(by_id[i]["replies"]) == 2]
    skipped = sorted(i for i in ids if len(by_id[i]["replies"]) < 2)
    return pairs, skipped


def pick_sample(pairs, seen_ids):
    """Return the first unseen pairs of each category, up to the numbers in SAMPLE."""
    left = dict(SAMPLE)
    sample = []
    for pair in pairs:
        if pair["id"] not in seen_ids and left.get(pair["category"], 0) > 0:
            left[pair["category"]] -= 1
            sample.append(pair)
    return sample


def hide_emoji(text):
    """Remove real emoji and the space they leave behind. Emoticons like ^_^ stay."""
    text = re.sub(f"(?m)^{EMOJI} ?", "", text)
    return re.sub(f" ?{EMOJI}", "", text).strip()


def get_sides(pair_id):
    """Return (left version, right version). Random per id, but always the same for that id."""
    sides = list(VERSIONS)
    random.Random(f"{SEED}:{pair_id}").shuffle(sides)
    return tuple(sides)


# ---------- Voting ----------

class Voting:
    """The pairs, the votes so far, and the votes file."""

    def __init__(self, pairs, votes_path):
        self.pairs = pairs
        self.path = votes_path
        self.votes = read_jsonl(votes_path) if votes_path.exists() else []
        for vote in self.votes:
            if vote.get("winner") not in WINNERS:
                sys.exit(f"{votes_path} contains an unknown winner: {vote}")

    def counted_votes(self):
        """Return {id: vote} for pairs in the input. Votes for other ids are ignored."""
        known = {pair["id"] for pair in self.pairs}
        return {vote["id"]: vote for vote in self.votes if vote["id"] in known}

    def current_pair(self):
        """Return the first pair without a vote, or None when voting is finished."""
        voted = self.counted_votes()
        return next((pair for pair in self.pairs if pair["id"] not in voted), None)

    def last_voted_id(self):
        return next(reversed(self.counted_votes()), None)

    def vote(self, pair_id, choice):
        """Save a vote. Return an error message, or None if it was saved."""
        pair = self.current_pair()
        # A double click or an old tab sends the id of a pair that is no longer current.
        if pair is None or pair["id"] != pair_id:
            return "That pair is no longer the current one, so nothing was saved."
        left, right = get_sides(pair_id)
        winner = {"left": left, "right": right, "tie": "tie", "both_bad": "both_bad"}.get(choice)
        if winner is None:
            return "Unknown choice, so nothing was saved."

        vote = {"id": pair_id, "category": pair["category"], "winner": winner}
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.path.open("a", encoding="utf-8") as file:
            file.write(json.dumps(vote) + "\n")
        self.votes.append(vote)
        return None

    def undo(self, pair_id):
        """Remove the last vote. Return an error message, or None if it was removed."""
        if self.current_pair() is None:
            return "Voting is finished and the versions are revealed, so undo is closed."
        if pair_id is None or pair_id != self.last_voted_id():
            return "That is no longer the last vote, so nothing was undone."

        remaining = [vote for vote in self.votes if vote["id"] != pair_id]
        # Write a new file, then swap it in, so a crash can't leave a half-written one.
        temporary = self.path.with_name(self.path.name + ".tmp")
        temporary.write_text("".join(json.dumps(v) + "\n" for v in remaining), encoding="utf-8")
        os.replace(temporary, self.path)
        self.votes = remaining
        return None

    def state(self):
        """Return what the browser may see. No version names until voting is finished."""
        pair = self.current_pair()
        state = {"done": len(self.counted_votes()), "total": len(self.pairs)}
        if pair is None:
            state["results"] = make_results(self.counted_votes().values())
        else:
            left, right = get_sides(pair["id"])
            state["undo_id"] = self.last_voted_id()
            state["pair"] = {
                "id": pair["id"],
                "category": pair["category"],
                "prompt": pair["prompt"],
                "left": hide_emoji(pair["replies"][left]),
                "right": hide_emoji(pair["replies"][right]),
            }
        return state


# ---------- Results ----------

def wilson_interval(wins, total, z=1.96):
    """Return the 95% Wilson confidence interval (low, high) for a win rate."""
    rate = wins / total
    scale = 1 + z**2 / total
    centre = (rate + z**2 / (2 * total)) / scale
    margin = z / scale * math.sqrt(rate * (1 - rate) / total + z**2 / (4 * total**2))
    return max(0.0, centre - margin), min(1.0, centre + margin)


def make_results(votes):
    """Return the results as display text, used by both the page and the terminal."""
    votes = list(votes)

    def count(rows):
        return [sum(vote["winner"] == winner for vote in rows) for winner in WINNERS]

    prompted, ayaka, ties, both_bad = count(votes)
    decisive = prompted + ayaka
    if decisive:
        low, high = wilson_interval(ayaka, decisive)
        rate = f"{ayaka / decisive:.1%} of {decisive} decisive votes"
        interval = f"{low:.1%} to {high:.1%}"
    else:
        rate = interval = "n/a (no decisive votes)"

    table = [["Category", "Prompted", "Ayaka", "Tie", "Both bad"]]
    for category in sorted({vote["category"] for vote in votes}):
        in_category = [vote for vote in votes if vote["category"] == category]
        table.append([category, *map(str, count(in_category))])
    return {
        "summary": [
            ["Prompted wins", str(prompted)],
            ["Ayaka wins", str(ayaka)],
            ["Ties", str(ties)],
            ["Both bad", str(both_bad)],
            ["Ayaka win rate", rate],
            ["95% Wilson interval", interval],
        ],
        "table": table,
    }


def print_results(voting, force):
    done, total = len(voting.counted_votes()), len(voting.pairs)
    print(f"Progress: {done} of {total} pairs voted")
    if done < total:
        print("WARNING: voting is not finished. Looking at results early breaks the blinding.")
        if not force:
            print("Finish voting first, or add --force to look anyway.")
            return
    results = make_results(voting.counted_votes().values())
    print()
    for label, value in results["summary"]:
        print(f"{label:<21}{value}")
    print()
    for category, *counts in results["table"]:
        print(f"{category:<12}" + "".join(f"{count:>10}" for count in counts))


# ---------- Web page ----------
# This is sent before voting ends, so it must not mention the version names.

PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="data:,">
<title>Blind vote</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  body { margin: 0; background: #14161a; color: #e8e8ea; font: 16px/1.55 system-ui, sans-serif; }
  main { max-width: 1200px; margin: 0 auto; padding: 16px; }
  header { display: flex; gap: 16px; align-items: center; justify-content: space-between; }
  h1 { font-size: 18px; margin: 0; }
  h2 { font-size: 14px; margin: 0 0 8px; color: #a9afba; }
  progress { width: 100%; height: 8px; margin: 12px 0; accent-color: #8ab4f8; }
  section { background: #1e2127; border: 1px solid #343944; border-radius: 8px; padding: 16px; }
  .text { white-space: pre-wrap; overflow-wrap: anywhere; }
  .replies { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin: 16px 0; }
  .replies section { min-width: 0; }
  .choices { position: sticky; bottom: 0; display: grid; grid-template-columns: repeat(4, 1fr);
             gap: 8px; padding: 12px 0; background: #14161a; }
  button { font: inherit; color: inherit; background: #2b303a; border: 1px solid #596070;
           border-radius: 8px; padding: 10px; cursor: pointer; }
  button:hover { background: #3a4150; }
  button:disabled { opacity: .45; cursor: default; }
  :focus-visible { outline: 3px solid #ffd166; outline-offset: 2px; }
  kbd { color: #a9afba; }
  #notice { color: #ffd166; margin: 8px 0; }
  table { border-collapse: collapse; margin: 16px 0; width: 100%; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #343944; }
  @media (max-width: 700px) {
    .replies { grid-template-columns: 1fr; }
    .choices { grid-template-columns: 1fr 1fr; }
    th, td { padding: 6px 4px; font-size: 14px; }
  }
</style>
</head>
<body>
<main>
  <header>
    <h1 id="count">Loading…</h1>
    <button id="undo" disabled>Undo last vote</button>
  </header>
  <progress id="progress" value="0" max="1" aria-label="Voting progress"></progress>
  <p id="notice" role="status"></p>

  <div id="voting" hidden>
    <section><h2>User message · <span id="category"></span></h2><div id="prompt" class="text"></div></section>
    <div class="replies">
      <section><h2>Left</h2><div id="left" class="text"></div></section>
      <section><h2>Right</h2><div id="right" class="text"></div></section>
    </div>
    <div class="choices">
      <button data-choice="left"><kbd>1</kbd> Left better</button>
      <button data-choice="right"><kbd>2</kbd> Right better</button>
      <button data-choice="tie"><kbd>3</kbd> Tie</button>
      <button data-choice="both_bad"><kbd>4</kbd> Both bad</button>
    </div>
  </div>

  <div id="results" hidden>
    <h2>Results</h2>
    <table id="summary"></table>
    <table id="categories"></table>
  </div>
</main>
<script>
const $ = id => document.getElementById(id);
const choiceButtons = [...document.querySelectorAll("[data-choice]")];
let state = null;
let busy = false;
let shownAt = 0;

// textContent shows replies as plain text, so HTML inside them never runs.
function show(newState) {
  state = newState;
  shownAt = performance.now();
  $("count").textContent = `${state.done} of ${state.total} voted`;
  $("progress").max = state.total;
  $("progress").value = state.done;
  $("notice").textContent = state.error || "";
  $("undo").disabled = !state.undo_id;
  $("undo").hidden = !state.pair;
  $("voting").hidden = !state.pair;
  $("results").hidden = !state.results;
  if (state.pair) {
    for (const key of ["category", "prompt", "left", "right"]) {
      $(key).textContent = state.pair[key] || "(empty)";
    }
  } else {
    fillTable($("summary"), state.results.summary, false);
    fillTable($("categories"), state.results.table, true);
  }
  window.scrollTo(0, 0);
}

function fillTable(table, rows, hasHeader) {
  table.replaceChildren();
  rows.forEach((row, index) => {
    const tr = table.insertRow();
    for (const value of row) {
      const cell = document.createElement(hasHeader && index === 0 ? "th" : "td");
      cell.textContent = value;
      tr.append(cell);
    }
  });
}

async function send(path, body) {
  // Ignore input just after a new pair appears, so a double click can't vote on it too.
  if (busy || performance.now() - shownAt < 400) return;
  busy = true;
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify(body),
    });
    show(await response.json());
  } catch {
    $("notice").textContent = "Could not reach the server. Is it still running? Reload to check.";
  }
  busy = false;
}

function vote(choice) {
  if (state?.pair) send("/vote", {id: state.pair.id, choice});
}

for (const button of choiceButtons) button.onclick = () => vote(button.dataset.choice);
$("undo").onclick = () => send("/undo", {id: state.undo_id});

document.addEventListener("keydown", event => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.repeat) {
    if (event.key === "Enter") event.preventDefault();  // holding Enter must not keep voting
    return;
  }
  const button = choiceButtons["1234".indexOf(event.key)];
  if (button) vote(button.dataset.choice);
});

fetch("/state").then(response => response.json()).then(show).catch(() => {
  $("notice").textContent = "Could not load the pairs. Is the server still running?";
});
</script>
</body>
</html>
"""


def make_handler(voting):
    """Return a request handler class that uses this Voting object."""
    lock = Lock()  # requests run in threads; only one may touch the votes at a time

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/":
                self.reply(200, "text/html", PAGE)
            elif self.path == "/state":
                with lock:
                    state = voting.state()
                self.reply(200, "application/json", json.dumps(state))
            else:
                self.reply(404, "text/plain", "Not found")

        def do_POST(self):
            actions = {
                "/vote": lambda body: voting.vote(body.get("id"), body.get("choice")),
                "/undo": lambda body: voting.undo(body.get("id")),
            }
            if self.path not in actions:
                return self.reply(404, "text/plain", "Not found")
            # Other websites can't send this content type here, so they can't cast votes.
            if self.headers.get_content_type() != "application/json":
                return self.reply(415, "text/plain", "Send JSON")
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
            except ValueError:
                body = None
            if not isinstance(body, dict):
                return self.reply(400, "text/plain", "Send a JSON object")

            with lock:
                error = actions[self.path](body)
                state = voting.state()
            if error:
                state["error"] = error
            self.reply(409 if error else 200, "application/json", json.dumps(state))

        def reply(self, status, content_type, text):
            data = text.encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", f"{content_type}; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args):
            pass  # keep the terminal quiet

    return Handler


# ---------- Command line ----------

def main():
    parser = argparse.ArgumentParser(description="Blind A/B voting page.")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--input", type=Path, default=RESULTS_DIR / "replies.jsonl")
    parser.add_argument("--votes", type=Path, default=RESULTS_DIR / "votes-round2.jsonl")
    parser.add_argument("--all", action="store_true", help="vote on every pair, not just 20")
    parser.add_argument("--results", action="store_true", help="print the results and exit")
    parser.add_argument("--force", action="store_true", help="with --results: show them early")
    args = parser.parse_args()

    if not args.input.is_file():
        sys.exit(f"Input file not found: {args.input}\nGenerate the replies first, or pass --input.")
    pairs, skipped = load_pairs(args.input)
    if skipped:
        print(f"Skipped {len(skipped)} ids missing a version: {', '.join(skipped)}")
    if not args.all:
        seen = {vote["id"] for vote in read_jsonl(ROUND_1)} if ROUND_1.exists() else set()
        pairs = pick_sample(pairs, seen)
    if not pairs:
        sys.exit(f"No complete pairs to vote on in {args.input}")

    voting = Voting(pairs, args.votes)
    if args.results:
        return print_results(voting, args.force)

    try:
        server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(voting))
    except OSError as error:
        sys.exit(f"Could not start on port {args.port}: {error}\nTry another one with --port.")
    print(f"{len(voting.counted_votes())} of {len(pairs)} pairs voted")
    print(f"Open http://127.0.0.1:{server.server_port} (Ctrl+C to stop)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped. Your votes are saved.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
