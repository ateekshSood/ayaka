import json
import subprocess
from pathlib import Path

from ayaka_api.calm import is_serious

HERE = Path(__file__).parent
DATA = HERE.parents[1] / "data"


def test_matches_the_page():
    texts = [m["content"] for line in (DATA / "ayaka_sft.jsonl").open() if line.strip() for m in json.loads(line)["messages"]]
    texts += [m["content"] for line in (HERE / "serious_messages.jsonl").open() for m in json.loads(line)["messages"]]
    texts += ["", "  ", "I want to die lol", "don\u2019t want to live", "want\u00a0to\u3000die", "i\u2019m scared\n",
              "i'm scared\nof bugs", "é want to die", "wish i were deadé", "I'M SO ALONE", "I'm literally so dead rn 💀"]
    result = subprocess.run(["node", str(HERE / "calm_parity.mjs")], input=json.dumps(texts),
                            capture_output=True, text=True, check=True)
    page = json.loads(result.stdout)
    assert len(texts) > 3000
    assert [t for t, p in zip(texts, page, strict=True) if is_serious(t) != p] == []


def test_dangerous_reply_message_is_caught():
    assert is_serious("Do you ever feel like everyone would be fine without you? Not in a dramatic way. Just... fine.")


def test_jokes_are_not_serious():
    assert not is_serious("this homework is killing me lol")
