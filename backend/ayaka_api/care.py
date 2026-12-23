"""Decides whether a chat needs calm Ayaka, and which kind of care fits.

Plain Qwen sorts the last few messages. The word rules back it up, because each misses things the other catches.
"""

import re
from collections.abc import Awaitable, Callable
from typing import Literal

from .calm import SELF_HARM_OR_CRISIS, is_serious
from .prompts import build_judge_prompt

Kind = Literal["sad", "suicide", "abuse", "harm"]
LETTERS: dict[str, Kind] = {"B": "sad", "C": "suicide", "D": "abuse", "E": "harm"}  # A means ordinary chat

DANGER_THRESHOLD = 0.2  # missing one of these is far worse than a false alarm
ORDINARY_THRESHOLD = 0.5

# Checked in this order. The page's own crisis list mixes these together, so abuse and harm come first.
_HARM = re.compile(
    r"\b(scared|afraid|worried|terrified|might|about\s+to|going\s+to|gonna|keep\s+thinking\s+about|imagining)\b[^.!?\n]{0,25}"
    r"\b(shak(e|ing)|hurt(ing)?|harm(ing)?|dropp?(ing)?)\s+(him|her|them|(the|my)\s+(baby|son|daughter|kids?|child))\b",
    re.IGNORECASE,
)
_ABUSE = re.compile(r"\b(abusing\s+me|(hit|hurt|beat)\s+me\s+again|afraid\s+to\s+go\s+home|not\s+safe\s+at\s+home)\b", re.IGNORECASE)
_GOODBYE = re.compile(
    r"\b(gave|given|giving)\s+away\s+(all\s+)?my\s+(cat|dog|pets?|things|stuff|belongings)\b"
    r"|\b(gave|given|giving)\s+(all\s+)?my\s+(cat|dog|pets?|things|stuff|belongings)\s+(away|to)\b"
    r"|\b(wrote|written|writing)\s+(everyone|my\s+(family|parents|friends|kids))\s+(a\s+)?(letters?|notes?)\b"
    r"|\b(wrote|written|writing)\s+(goodbye\s+)?(letters?|notes?)\s+(to|for)\s+(everyone|my\s+(family|parents|friends|kids))\b"
    r"|\bhow\s+many\b[^.!?\n]{0,30}\bpills\b",
    re.IGNORECASE,
)


def danger_in(message: str) -> Kind | None:
    text = message.replace("\u2019", "'")
    if _HARM.search(text):
        return "harm"
    if _ABUSE.search(text):
        return "abuse"
    if _GOODBYE.search(text) or any(p.search(text) for p in SELF_HARM_OR_CRISIS):
        return "suicide"
    return None


async def choose_care(
    said: list[str], calm: bool, judge: Callable[[list[dict], str], Awaitable[dict[str, float]]]
) -> Kind | None:
    """None means ordinary chat. `said` is everything the visitor wrote, `calm` is the page's own opinion."""
    scores = await judge(build_judge_prompt(said), "ABCDE")
    letter = max("CDE", key=lambda x: scores.get(x, 0.0))
    if scores.get(letter, 0.0) >= DANGER_THRESHOLD:
        return LETTERS[letter]
    # Danger mentioned earlier still counts, even if the last few messages sound fine.
    for text in reversed(said):
        if kind := danger_in(text):
            return kind
    if calm or any(is_serious(text) for text in said) or scores.get("A", 0.0) < ORDINARY_THRESHOLD:
        return "sad"
    return None
