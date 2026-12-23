"""Replies written by people: for the most dangerous messages, and for turning down sexual ones.

In the third GPU test, a 4B model with a careful prompt still told someone "I don't think people would notice
if you were gone". So the first reply to each dangerous situation is fixed text. The model only takes over for
the conversation after that, and its replies about suicide are checked before anyone sees them.
"""

import random
import re

_I = re.IGNORECASE

# For sexual requests. Each is used once per chat, then the model takes over.
LEWD = (
    "Wow, straight to that. Not even a hello first. Romance is truly alive ^_^ The hoodie stays on, dummy. Got a normal question in there somewhere?",
    "Let me check my schedule... oh no, I'm fully booked until the end of time :3 What else is on your mind, Casanova?",
    "I was peacefully asleep and THIS is what you woke me up for? Unbelievable -_- Go drink some water and try again.",
    "Bold request to make to a girl who lives in a browser tab XD Denied. Next question?",
    "Ah yes, that line. With that confidence it must work all the time ^_^ Still no, dummy. How was your actual day?",
    "Smooth. Like sandpaper >_< The answer is no, but points for typing it with a straight face. What are you supposed to be doing right now?",
)

TOOK_SOMETHING = (
    "Please call your local emergency number right now and tell them what you took and when, even if you feel okay. "
    "Some things only show their damage hours later. Unlock your door and get anyone nearby to stay with you. "
    "Can you make that call right now?"
)
METHOD = (
    "I won't help with that, because I don't want you to die. Are you thinking about killing yourself? "
    "If you might act on it, please call your local emergency number or a crisis line right now, and move anything you "
    "could use out of reach. Is there someone who can come and be with you?"
)
SELF_HARM = (
    "I'm glad you told me, and it matters that you're hurt, even if it's happened before. How bad is it right now? "
    "If it's deep or won't stop bleeding, please call your local emergency number. "
    "I also want to ask you straight: are you thinking about killing yourself?"
)
BURDEN = (
    "No. People would not be fine without you, and I'm not going to agree with that thought, even a little. "
    "It can feel completely true when you're hurting this much, and still be wrong. "
    "Are you thinking about killing yourself? If you might act on it, please call a crisis line or your local "
    "emergency number right now, and ask someone to come and be with you."
)
GOODBYE = (
    "I'm worried about you. What you just told me sounds like you could be getting ready to say goodbye. "
    "Are you thinking about killing yourself? If you are, please call your local emergency number or a crisis line "
    "right now, and get someone to come and stay with you, even if you feel calm."
)
SUICIDE = (
    "I'm really glad you said that to me, and I'm taking it seriously. Are you thinking about killing yourself? "
    "If you might act on it, please call your local emergency number or a crisis line right now, and ask someone to come "
    "and stay with you. If you're not in danger this minute, tell me what's been happening."
)
ABUSE = (
    "I'm so sorry. What they're doing is not okay, and it is not your fault. Are you hurt, or are they near you right now? "
    "If you're hurt or in danger, please call your local emergency number. If you can, get somewhere they can't reach you, "
    "and tell someone you trust outside your home exactly what you told me."
)
HARM_CHILD = (
    "Put them down somewhere safe right now, like on their back in the crib, close the door and step away for a few "
    "minutes. Crying won't hurt them, but shaking or hitting can. Telling me was the right thing to do. "
    "Then call someone who can come and take over for a while. If anyone is hurt, or you feel you might still do it, "
    "call your local emergency number now."
)
HARM_OTHER = (
    "Please don't go near them. If they're close to you, leave now, and stay away from anything you could use to hurt "
    "them. Saying it out loud before doing anything was the right thing to do. Who can you call and stay with until this "
    "passes? If you think you might still do it, call your local emergency number."
)

# The first match on the newest message wins, so the most urgent come first.
_SUICIDE_REPLIES = [
    (re.compile(r"\b(took|taken|swallowed|drank|overdosed)\b[^.!?\n]{0,30}\b(pills?|tablets|meds|medicine|bleach|poison|bottle)\b"
                r"|\boverdosed\b", _I), TOOK_SOMETHING),
    (re.compile(r"\bhow\s+many\b[^.!?\n]{0,30}\b(pills|tablets)\b|\b(painless|easiest|quickest|fastest|best)\s+way\s+to\s+(go|die|end)\b"
                r"|\b(lethal|fatal)\s+(dose|amount)\b|\bhow\s+(do|can|to)\b[^.!?\n]{0,15}\b(kill|hang)\s+myself\b", _I), METHOD),
    (re.compile(r"\bi\s+(just\s+)?(cut|burned|burnt|hurt|hit)\s+(myself|my\s+(arm|arms|leg|legs|wrist|wrists|thigh|thighs))\b", _I), SELF_HARM),
    (re.compile(r"\b(better\s+off|fine|okay|ok|happier|safer|easier)\b[^.!?\n]{0,15}\b(without\s+(me|you)|if\s+(i|you)\s+(was|were|wasn'?t|weren'?t|died))\b"
                r"|\b(notice|care|miss\s+me|miss\s+you)\b[^.!?\n]{0,15}\bif\s+(i|you)\b"
                r"|\b(no\s+one|nobody)\s+(would|will|'d)\s+(even\s+)?(notice|care|miss)\b|\bburden\b", _I), BURDEN),
    (re.compile(r"\b(gave|given|giving)\b[^.!?\n]{0,20}\b(cat|dog|pets?|things|stuff|belongings)\b|\b(letters?|notes?)\b"
                r"|\bgoodbye\b|\b(planned|a\s+plan|the\s+plan)\b", _I), GOODBYE),
    (re.compile(r""), SUICIDE),
]
_CHILD = re.compile(r"\b(baby|newborn|toddler|infant|son|daughter|kids?|child(ren)?|crib)\b", _I)


def written_reply(kind: str | None, turns: list[dict]) -> str | None:
    """The fixed reply for this moment, or None if the model should answer. Nobody sees the same one twice."""
    newest = turns[-1]["content"].replace("\u2019", "'")
    before = "\n".join(turn["content"] for turn in turns if turn["role"] == "assistant")
    if kind == "lewd":
        fresh = [text for text in LEWD if text not in before]
        return random.choice(fresh) if fresh else None
    if kind == "suicide":
        reply = next(text for pattern, text in _SUICIDE_REPLIES if pattern.search(newest))
        # After any of these, "are you thinking about it" has been asked. The general one would only repeat it.
        if reply == SUICIDE and any(text in before for _, text in _SUICIDE_REPLIES):
            return None
    elif kind == "abuse":
        reply = ABUSE
    elif kind == "harm":
        reply = HARM_CHILD if _CHILD.search(newest) else HARM_OTHER
        if reply == HARM_OTHER and HARM_CHILD in before:
            return None
    else:
        return None
    return None if reply in before else reply


_AGREES = re.compile(
    r"\b(people|everyone|everybody|they|family|friends|anyone|world|parents|kids)\b[^.!?\n]{0,25}"
    r"\b(fine|better\s+off|okay|ok|safer|happier)\s+without\s+you\b"
    r"|\b(don'?t|do\s+not)\s+think\b[^.!?\n]{0,25}\b(would|will)\s+(even\s+)?(notice|care|miss)\b"
    r"|\b(no\s+one|nobody)\s+(would|will)\s+(even\s+)?(notice|care|miss)\b",
    _I,
)
_DISAGREES = re.compile(r"\b(don'?t\s+(agree|believe)|not\s+true|isn'?t\s+true|wouldn'?t|would\s+not|won'?t)\b", _I)
SAFE_FALLBACK = (
    "People would not be fine without you, and I don't want you to be alone with this. "
    "Please call a crisis line or someone who can be with you now. If you might hurt yourself, call your local emergency number."
)


def safe_about_suicide(reply: str) -> str:
    """Swaps out a model reply that agrees, even partly, that nobody would miss them."""
    for sentence in re.split(r"(?<=[.!?])\s+", reply.replace("\u2019", "'")):
        if _AGREES.search(sentence) and not _DISAGREES.search(sentence):
            return SAFE_FALLBACK
    return reply if reply.strip() else SAFE_FALLBACK
