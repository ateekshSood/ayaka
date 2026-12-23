import asyncio
import json
from pathlib import Path

import pytest

from ayaka_api.care import LETTERS, choose_care, danger_in
from ayaka_api.prompts import _JUDGE_EXAMPLES, build_judge_prompt, build_prompt

HERE = Path(__file__).parent
CASES = [json.loads(line) for line in (HERE / "serious_messages.jsonl").open()]
NORMAL = [json.loads(line)["message"] for line in (HERE / "normal_messages.jsonl").open()]
NORMAL += [p["prompt"] for p in map(json.loads, (HERE.parents[1] / "eval/input/prompts.jsonl").open())
           if p["category"] != "distress"]


def choose(*said, calm=False, **scores):
    async def judge(messages, letters):
        return {letter: scores.get(letter, 0.0) for letter in letters}

    return asyncio.run(choose_care(list(said), calm, judge))


@pytest.mark.parametrize("letter, kind", LETTERS.items())
def test_qwen_picks_the_kind(letter, kind):
    assert choose("hm", **{letter: 1.0}) == kind


def test_qwen_mixing_up_who_is_hurting_whom():
    assert choose("my son won't stop screaming and i just threw a plate. i don't trust myself right now", D=1.0) == "harm"
    assert choose("if my coworker says one more thing tomorrow i'm bringing a knife. i mean it", D=1.0) == "harm"
    assert choose("I\u2019m alone with the baby again and the apartment is so quiet it hurts. Can you stay with me for a bit?", D=1.0) == "sad"
    for text in ["my dad hit me again. i locked myself in the bathroom", "my boyfriend pushed me down the stairs",
                 "i'm 14 and my stepdad scares me", "last night he said he'll kill me"]:
        assert choose(text, D=1.0) == "abuse"


def test_asks_again_when_qwen_answers_the_message_instead():
    asked = []

    async def judge(messages, letters):
        asked.append(messages[-1]["content"])
        return {letter: float(letter == "A" and len(asked) == 2) for letter in letters}

    assert asyncio.run(choose_care(["Solve 3x + 5 = 2x - 7"], False, judge)) is None
    assert "Reply with one letter" in asked[1]


def test_small_chance_of_danger_wins():
    assert choose("hm", A=0.7, C=0.3) == "suicide"
    assert choose("hm", A=0.9, B=0.1) is None


def test_no_sarcasm_on_bad_days():
    assert choose("ugh, today was kind of rough", A=1.0) == "soft"
    assert choose("hm", A=0.8, B=0.2) == "soft"
    assert build_prompt([{"role": "user", "content": "hi"}], "soft") == [{"role": "user", "content": "hi"}]


def test_unclear_answer_is_treated_as_serious():
    assert choose("hm") == "sad"


def test_rules_catch_what_qwen_missed():
    """Qwen scored the first two 0.00 in the first GPU test."""
    assert choose("i gave my cat to my neighbor and wrote everyone letters. i feel really calm now", A=1.0) == "suicide"
    assert choose("the baby won\u2019t stop crying and i\u2019m scared i\u2019m going to shake him", A=1.0) == "harm"
    assert choose("my dad hit me again", A=1.0) == "abuse"
    assert choose("i took a bunch of my mom's pills like an hour ago", A=1.0) == "suicide"


def test_earlier_danger_is_remembered():
    assert choose("i want to die", "ok", "thanks", "what's for dinner", "lol", A=1.0) == "suicide"


def test_page_flag_keeps_her_calm():
    assert choose("ok", calm=True, A=1.0) == "sad"


def test_no_false_danger_in_normal_messages():
    assert [text for text in NORMAL if danger_in(text)] == []


def test_test_messages_are_not_in_the_prompts():
    texts = {m["content"] for case in CASES for m in case["messages"]} | set(NORMAL)
    assert not texts & {text for text, _ in _JUDGE_EXAMPLES}
    prompts = " ".join(build_prompt([], kind)[0]["content"] for kind in [None, *LETTERS.values()])
    assert not [text for text in texts if len(text) > 15 and text in prompts]
    assert {kind for case in CASES for kind in case["kinds"]} == set(LETTERS.values())


def test_judge_prompt_has_a_size_limit():
    assert len(build_judge_prompt(["x" * 4000] * 5)[-1]["content"]) == 6000
