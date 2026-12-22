"""Turns whatever the page sent into a conversation the model can take."""

from collections.abc import Callable
from typing import Literal

from pydantic import BaseModel, Field

MAX_MESSAGES = 40  # the page sends 20
MAX_USER_CHARS = 4_000
MAX_ASSISTANT_CHARS = 10_000


class Message(BaseModel):
    role: Literal["user", "assistant"]  # never "system": only the server writes those
    content: str = Field(max_length=MAX_ASSISTANT_CHARS)


def clean(messages: list[Message]) -> list[dict]:
    """Drop blanks and anything before the first user message, and merge same-role neighbours."""
    turns: list[dict] = []
    for message in messages:
        text = message.content.strip()
        if not text or (not turns and message.role == "assistant"):
            continue
        if turns and turns[-1]["role"] == message.role:
            turns[-1]["content"] += "\n\n" + text
        else:
            turns.append({"role": message.role, "content": text})

    if not turns or turns[-1]["role"] != "user":
        raise ValueError("The last message must come from the user")
    return turns


def fit(messages: list[dict], count_tokens: Callable[[list[dict]], int], budget: int) -> list[dict]:
    """Drop the oldest exchanges until the prompt fits. Keeps any system prompt and the last message."""
    system = [m for m in messages if m["role"] == "system"]
    turns = messages[len(system):]
    while len(turns) > 1 and count_tokens(system + turns) > budget:
        turns = turns[2:]  # turns alternate and start with the user, so this drops one exchange
    return system + turns
