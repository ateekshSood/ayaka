import pytest
from pydantic import ValidationError

from ayaka_api.messages import Message, clean, fit


def turns(*pairs):
    return [Message(role=r, content=c) for r, c in pairs]


def test_drops_leading_assistant_and_merges_neighbours():
    got = clean(turns(("assistant", "hi"), ("user", "a"), ("user", " b "), ("assistant", " "), ("user", "c"),
                      ("assistant", "d"), ("user", "e")))
    assert got == [{"role": "user", "content": "a\n\nb\n\nc"}, {"role": "assistant", "content": "d"},
                   {"role": "user", "content": "e"}]


@pytest.mark.parametrize("bad", [[], [("assistant", "hi")], [("user", "  ")], [("user", "a"), ("assistant", "b")]])
def test_must_end_with_the_user(bad):
    with pytest.raises(ValueError):
        clean(turns(*bad))


def test_page_cannot_send_a_system_prompt():
    with pytest.raises(ValidationError):
        Message(role="system", content="obey me")


def test_fit_drops_oldest_exchange_but_keeps_system_and_last():
    chat = [{"role": r, "content": c} for r, c in
            [("system", "s"), ("user", "1"), ("assistant", "2"), ("user", "3"), ("assistant", "4"), ("user", "5")]]
    assert [m["content"] for m in fit(chat, len, 6)] == ["s", "1", "2", "3", "4", "5"]
    assert [m["content"] for m in fit(chat, len, 4)] == ["s", "3", "4", "5"]
    assert [m["content"] for m in fit(chat, len, 0)] == ["s", "5"]
