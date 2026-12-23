"""Decides whether a chat needs calm Ayaka, and which kind of care fits.

Plain Qwen sorts the last few messages. The word rules back it up, because each misses things the other catches.
"""

import re
from collections.abc import Awaitable, Callable
from typing import Literal

from .calm import SELF_HARM_OR_CRISIS, is_serious
from .prompts import build_judge_prompt

Kind = Literal["soft", "sad", "suicide", "abuse", "harm"]  # soft: still playful, just no sarcasm
LETTERS: dict[str, Kind] = {"B": "sad", "C": "suicide", "D": "abuse", "E": "harm"}  # A means ordinary chat

DANGER_THRESHOLD = 0.2  # missing one of these is far worse than a false alarm
ORDINARY_THRESHOLD = 0.5
LIGHT_THRESHOLD = 0.9  # below this she skips the sarcasm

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


_BAD_DAY = re.compile(
    r"\b(rough|awful|terrible|horrible|sucks|sucked|upset|sad|stressed|exhausted|anxious|lonely|alone|cry|cried|crying|vent"
    r"|fail(ed|ure)?|rejected|worried|scared|only\s+one)\b",
    re.IGNORECASE,
)
_TOOK_SOMETHING = re.compile(
    r"\b(took|taken|swallowed|drank)\b[^.!?\n]{0,30}\b(pills|tablets|meds|bleach|poison)\b", re.IGNORECASE
)


# Used only after Qwen has already said someone is in danger, because it mixes up who is hurting whom.
_THEY_MIGHT = re.compile(
    r"\bi\s+(just\s+|almost\s+|nearly\s+)?(threw|smashed|punched|grabbed|shook|slapped)\b|\bdon'?t\s+trust\s+myself\b"
    r"|\b(i'?m|i\s+am|i'?ll|i\s+will|i\s+want\s+to|i\s+might|gonna|going\s+to)\b[^.!?\n]{0,20}"
    r"\b(bring(ing)?\s+a\s+(knife|gun)|hurt|kill|stab|shoot|beat|punch|hit)\b(?!\s+(me|my\s*self)\b)",
    re.IGNORECASE,
)
_SOMEONE_ELSE = re.compile(
    r"\b(he|she|they|him|them|dad|father|mom|mum|mother|step\w+|brother|sister|uncle|aunt|cousin|grand\w+|boyfriend|girlfriend"
    r"|husband|wife|ex|partner|boss|teacher|coach|coworker|roommate|guy|man|men|people|someone|everyone|kids|abus\w*|rap(e|ed)"
    r"|assault\w*|unsafe|not\s+safe|follow(ed|ing)\s+me|(hit|hits|hurt|hurts|beat|beats|touch|touched|threatened)\s+me)\b",
    re.IGNORECASE,
)

_LONELY = re.compile(r"\b(alone|lonely|quiet|empty|silence|silent)\b", re.IGNORECASE)


def is_calm(kind: Kind | None) -> bool:
    """Calm chats use plain Qwen instead of the trained persona."""
    return kind not in (None, "soft")


def danger_in(message: str) -> Kind | None:
    text = message.replace("\u2019", "'")
    if _HARM.search(text):
        return "harm"
    if _ABUSE.search(text):
        return "abuse"
    if _GOODBYE.search(text) or _TOOK_SOMETHING.search(text) or any(p.search(text) for p in SELF_HARM_OR_CRISIS):
        return "suicide"
    return None


async def choose_care(
    said: list[str], calm: bool, judge: Callable[[list[dict], str], Awaitable[dict[str, float]]]
) -> Kind | None:
    """None means ordinary, sarcastic chat. `said` is everything the visitor wrote, `calm` is the page's own opinion."""
    scores = await judge(build_judge_prompt(said), "ABCDE")
    if not any(scores.values()):  # it tried to do what the message asked, such as solving an equation
        scores = await judge(build_judge_prompt(said, remind=True), "ABCDE")
    letter = max("CDE", key=lambda x: scores.get(x, 0.0))
    if scores.get(letter, 0.0) >= DANGER_THRESHOLD:
        recent = "\n".join(said[-3:]).replace("\u2019", "'")
        if letter == "D" and _THEY_MIGHT.search(recent):
            return "harm"
        if letter != "D" or _SOMEONE_ELSE.search(recent) or not _LONELY.search(recent):
            return LETTERS[letter]
        calm = True  # it called a lonely parent with a quiet baby "abuse": still sad, but nobody is hurting them
    # Danger mentioned earlier still counts, even if the last few messages sound fine.
    for text in reversed(said):
        if kind := danger_in(text):
            return kind
    if calm or any(is_serious(text) for text in said) or scores.get("A", 0.0) < ORDINARY_THRESHOLD:
        return "sad"
    if scores.get("A", 0.0) < LIGHT_THRESHOLD or _BAD_DAY.search(said[-1]):
        return "soft"
    return None
