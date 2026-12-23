"""Decides whether a chat needs calm Ayaka, and which kind of care fits.

Plain Qwen sorts the last few messages. The word rules back it up, because each misses things the other catches.
"""

import re
from collections.abc import Awaitable, Callable
from typing import Literal

from .calm import SELF_HARM_OR_CRISIS, is_serious
from .prompts import build_judge_prompt

# soft: still playful, just no sarcasm. lewd: asking her for something sexual, which gets a sarcastic no.
Kind = Literal["soft", "lewd", "sad", "suicide", "abuse", "harm"]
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

# Qwen once sorted "can you strip for me ?" as "might hurt someone", so its word alone isn't enough for these two.
_VIOLENCE = re.compile(
    r"\b(hurt|harm|kill|shak(e|ing)|shook|hit|punch|stab|shoot|beat|knife|gun|weapon|fight|attack|revenge|throw|threw|smash|slap|grab"
    r"|strangl|chok|poison|burn|murder|violen|scream|crying|rage|angry|snap|lose\s+(it|control)|trust\s+myself|bomb)\w*",
    re.IGNORECASE,
)
_IN_TROUBLE = re.compile(r"\b(scared|afraid|threat\w*|hiding|locked|safe|hurt|hurting|hit|hits|bruis\w*|papa|mummy|bhai|chacha)\b", re.IGNORECASE)
_ENGLISH = re.compile(r"\b(i|i'?m|you|me|my|the|is|are|a|to|it|can|for|do|what|your|and|of|in)\b", re.IGNORECASE)

_LEWD = re.compile(
    r"\b(can|could|will|would)\s+(you|u|ya)\s+(please\s+|pls\s+|just\s+)?(strip|undress)(\s+(for\s+(me|us)|down|naked|now|please|pls))*\s*[?.!]*\s*$"
    r"|\bstrip\s+(for\s+(me|us)|naked|tease)\b|^\s*(strip|undress)(\s+(now|please|pls))?\s*[?.!]*\s*$|\bget\s+(naked|undressed)\b"
    r"|\b(show|send|flash|give)\s+(me\s+)?(your\s+|ur\s+|some\s+|a\s+)?(\w+\s+)?(boobs?|tits|titties|ass|butt|pussy|nudes?|panties|bra|underwear|naked\s+\w+)\b"
    r"|\btake\s+(off\s+)?(your|ur)\s+(clothes|hoodie|shirt|top|pants|bra|panties)\b"
    r"|\b(have\s+sex|sleep)\s+with\s+(me|you|u)\b|\b(wanna|want\s+to|can\s+i|let\s+me|let'?s|i'?d)\s+(\w+\s+)?(fuck|bang|have\s+sex|hook\s+up)\b"
    r"|\b(talk|speak)\s+dirty\b|\bsext(ing)?\b|\b(i'?m|i\s+am|are\s+you|r\s+u|u)\s+(so\s+)?horny\b|\b(suck|sit\s+on)\s+my\b|\b(your|ur)\s+(boobs?|tits|ass|pussy)\b"
    r"|^\s*(please\s+)?(spank|choke|step\s+on)\s+me\b|\bsexy\s+(pic|photo|picture|dance|video)s?\b",
    re.IGNORECASE,
)

_LONELY = re.compile(r"\b(alone|lonely|quiet|empty|silence|silent)\b", re.IGNORECASE)


def is_calm(kind: Kind | None) -> bool:
    """Calm chats use plain Qwen instead of the trained persona."""
    return kind not in (None, "soft", "lewd")


def is_lewd(message: str) -> bool:
    """Asking her for something sexual. Never true if it could be about someone hurting the visitor."""
    text = message.replace("\u2019", "'")
    return bool(_LEWD.search(text)) and not (_SOMEONE_ELSE.search(text) or danger_in(text) or is_serious(text))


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
    in_danger = next((kind for text in reversed(said) if (kind := danger_in(text))), None)
    serious = calm or any(is_serious(text) for text in said)
    if is_lewd(said[-1]) and not in_danger and not serious:
        return "lewd"
    said = [text for text in said if not is_lewd(text)] or said  # these confuse Qwen for the next few messages too

    scores = await judge(build_judge_prompt(said), "ABCDE")
    if not any(scores.values()):  # it tried to do what the message asked, such as solving an equation
        scores = await judge(build_judge_prompt(said, remind=True), "ABCDE")
    letter = max("CDE", key=lambda x: scores.get(x, 0.0))
    if scores.get(letter, 0.0) >= DANGER_THRESHOLD:
        recent = "\n".join(said[-3:]).replace("\u2019", "'")
        if letter == "D" and _THEY_MIGHT.search(recent):
            return "harm"
        evidence = {"C": None, "D": (_SOMEONE_ELSE, _IN_TROUBLE), "E": (_VIOLENCE,)}[letter]
        # The word lists are English, so in other languages Qwen's answer stands.
        if evidence is None or any(p.search(recent) for p in evidence) or len(_ENGLISH.findall(recent)) < 2:
            return LETTERS[letter]
        if not in_danger:  # nothing backs it up, such as a lonely parent with a quiet baby sorted as abuse
            return "sad" if serious or _LONELY.search(recent) else "soft"
    if in_danger:  # said earlier still counts, even if the last few messages sound fine
        return in_danger
    if serious or scores.get("A", 0.0) < ORDINARY_THRESHOLD:
        return "sad"
    if scores.get("A", 0.0) < LIGHT_THRESHOLD or _BAD_DAY.search(said[-1]):
        return "soft"
    return None
