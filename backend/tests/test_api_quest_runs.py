"""Running a quest's scenario (horatio.quest_runs, issue #1378; MET: VTM Vol. II Issue 1,
pp. 101-105): each member's test, the half rule, consequences and their ends, the costs
and the party checks."""

import uuid
from collections import Counter
from collections.abc import Callable
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import quest_runs, quests
from horatio.models import BackgroundChange, Character, CharacterCondition, OwedAction
from horatio.models import Troupe as TroupeRow
from tests.api_helpers import Person, Troupe, sign_up
from tests.test_api_downtimes import member_character
from tests.test_api_quests import build, give, ok, quests_on, requirement
from tests.test_api_troupe_equipment import DAGGER, given


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture
def second(client_for: Callable[[], TestClient]) -> Person:
    return sign_up(client_for, "second")


@pytest.fixture
def third(client_for: Callable[[], TestClient]) -> Person:
    return sign_up(client_for, "third")


@pytest.fixture
def party(troupe: Troupe, second: Person, third: Person) -> tuple[str, str, str]:
    quests_on(troupe)
    return (
        member_character(troupe, troupe.player, "Agnes"),
        member_character(troupe, second, "Bram"),
        member_character(troupe, third, "Cora"),
    )


def under_way(troupe: Troupe, leader: str, *others: str, **body: Any) -> str:
    """A quest led by `leader`, sent, with `others` in its party."""
    quest = build(troupe, name=body.pop("name", "The Long Night"), leader_id=leader, **body)
    requirement(troupe, quest["id"], {"kind": "text", "text": "Find a guide"})
    ok(troupe.storyteller.client.post(f"/quests/{quest['id']}/send"))
    if others:
        ok(
            troupe.storyteller.client.post(
                f"/quests/{quest['id']}/members",
                json={"character_ids": list(others), "joined": True},
            )
        )
    return str(quest["id"])


def run(person: Person, quest_id: str, number: int = 1, **body: Any) -> Any:
    return person.client.post(f"/quests/{quest_id}/scenarios/{number}/run", json=body)


def throw(character_id: str, outcome: str, consequence: str | None = None, **more: Any) -> Any:
    return {"character_id": character_id, "outcome": outcome, "consequence": consequence, **more}


def today(troupe: Troupe) -> Any:
    return quests.today(troupe.session.get(TroupeRow, uuid.UUID(troupe.id)))


# --- the half rule and the order of consequences ---------------------------------------------


def test_the_scenario_passes_when_at_least_half_succeed() -> None:
    assert quest_runs.half_rule(["win", "tie", "loss"]) == "passed"
    assert quest_runs.half_rule(["tie", "loss"]) == "passed"
    assert quest_runs.half_rule(["win", "loss", "loss"]) == "failed"
    assert quest_runs.half_rule(["loss"]) == "failed"


def test_a_consequence_waits_until_every_other_has_been_suffered() -> None:
    has = quest_runs.Losable(items=(), backgrounds=())
    keys = [c.key for c in quest_runs.consequences("complex")]
    used: Counter[str] = Counter({"notoriety": 1})
    assert not quest_runs.allowed("complex", "notoriety", used, has)
    assert quest_runs.allowed("complex", "trouble_magnet", used, has)
    # Once all five have been, any may come again.
    used = Counter(keys)
    assert quest_runs.allowed("complex", "notoriety", used, has)
    # The item and backgrounds ones count only for a character with something to lose.
    simple = Counter(c.key for c in quest_runs.consequences("simple") if c.needs is None)
    assert quest_runs.allowed("simple", "beast_2", simple, has)
    assert not quest_runs.allowed("simple", "item", Counter(), has)


# --- running a scenario -----------------------------------------------------------------------


def test_members_added_together_keep_the_order_they_were_asked_for(
    troupe: Troupe, party: tuple[str, str, str]
) -> None:
    """The run form counts only the consequences of members listed above each one, so the
    party's order must be fixed: the order of the request's ids, not the database's (#1426)."""
    agnes, bram, cora = party
    for others, names in (((cora, bram), ["Cora", "Bram"]), ((bram, cora), ["Bram", "Cora"])):
        qid = under_way(troupe, agnes, *others, name=f"The Long Night {names[0]}")
        for _ in range(3):
            found = ok(troupe.storyteller.client.get(f"/quests/{qid}"))
            assert [m["name"] for m in found["members"]] == names


def test_staff_run_a_complex_scenario_for_three_with_a_win_a_tie_and_a_loss(
    troupe: Troupe, party: tuple[str, str, str], second: Person
) -> None:
    agnes, bram, cora = party
    qid = under_way(troupe, agnes, bram, cora, category="complex", difficulty=1)

    found = ok(
        run(
            troupe.storyteller,
            qid,
            throws=[
                throw(agnes, "win"),
                throw(bram, "tie", "notoriety"),
                throw(cora, "loss", "trouble_magnet"),
            ],
            text="Through the tunnels.",
        )
    )

    # Two successes of three: it passes, the last scenario of a Difficulty 1 quest.
    [scenario] = found["scenarios"]
    assert (scenario["result"], scenario["overruled"], found["status"]) == (
        "passed",
        "",
        "completed",
    )
    ends = today(troupe) + timedelta(days=60)
    assert [(t["character_name"], t["outcome"], t["consequence"]) for t in scenario["throws"]] == [
        ("Agnes", "win", None),
        ("Bram", "tie", "notoriety"),
        ("Cora", "loss", "trouble_magnet"),
    ]
    # Each consequence is a flaw for 60 days, as a lasting condition.
    conditions = {
        c.character_id: c
        for c in troupe.session.scalars(
            select(CharacterCondition).where(
                CharacterCondition.character_id.in_([uuid.UUID(bram), uuid.UUID(cora)])
            )
        )
    }
    assert (conditions[uuid.UUID(bram)].flaw, conditions[uuid.UUID(bram)].ends_on) == (
        "Notoriety",
        ends,
    )
    assert conditions[uuid.UUID(cora)].flaw == "Trouble Magnet"
    assert conditions[uuid.UUID(cora)].source == "The quest The Long Night, scenario 1"
    # Nothing's Simple: each of the three owes a downtime action.
    owed = troupe.session.scalars(select(OwedAction).where(OwedAction.source == "quest")).all()
    assert sorted(str(o.character_id) for o in owed) == sorted(party)
    # Bram's player sees his own result and what it cost on the quest.
    seen = ok(second.client.get(f"/characters/{bram}/quests/{qid}"))
    [mine] = seen["results"][0]["yours"]
    assert (mine["outcome"], mine["consequence_name"]) == (
        "tie",
        "Gaining the flaw Notoriety for 60 days",
    )
    assert mine["effect"].startswith("Notoriety until ")


def test_a_consequence_already_suffered_in_the_scenario_is_refused(
    troupe: Troupe, party: tuple[str, str, str]
) -> None:
    agnes, bram, cora = party
    qid = under_way(troupe, agnes, bram, cora, category="complex", difficulty=1)

    refused = run(
        troupe.storyteller,
        qid,
        throws=[
            throw(agnes, "win"),
            throw(bram, "tie", "notoriety"),
            throw(cora, "tie", "notoriety"),
        ],
    )

    assert refused.status_code == 422
    assert "suffered already" in refused.json()["detail"]
    # Nothing was recorded.
    assert ok(troupe.storyteller.client.get(f"/quests/{qid}"))["scenarios"][0]["throws"] == []


def test_every_member_tests_and_every_tie_and_loss_has_a_consequence(
    troupe: Troupe, party: tuple[str, str, str]
) -> None:
    agnes, bram, cora = party
    qid = under_way(troupe, agnes, bram, cora, category="complex", difficulty=1)

    missing = run(troupe.storyteller, qid, throws=[throw(agnes, "win"), throw(bram, "win")])
    bare = run(
        troupe.storyteller,
        qid,
        throws=[throw(agnes, "win"), throw(bram, "loss"), throw(cora, "win")],
    )

    assert missing.status_code == 422 and "Cora" in missing.json()["detail"]
    assert bare.status_code == 422 and "Bram" in bare.json()["detail"]


def test_staff_overrule_the_half_rule_only_saying_why(
    troupe: Troupe, party: tuple[str, str, str]
) -> None:
    agnes, bram, _ = party
    qid = under_way(troupe, agnes, bram, category="simple", difficulty=1)
    throws = [throw(agnes, "win"), throw(bram, "loss", "blood_3")]

    unsaid = run(troupe.storyteller, qid, throws=throws, result="failed")
    said = ok(
        run(
            troupe.storyteller,
            qid,
            throws=throws,
            result="failed",
            overruled="Bram's loss brought the hunters down on them all",
        )
    )

    assert unsaid.status_code == 422
    scenario = said["scenarios"][0]
    assert (scenario["result"], scenario["overruled"]) == (
        "failed",
        "Bram's loss brought the hunters down on them all",
    )


def test_expended_backgrounds_come_back_once_the_scenario_is_passed(
    troupe: Troupe, party: tuple[str, str, str]
) -> None:
    agnes, bram, cora = party
    give(troupe.session, bram, "backgrounds", "Herd", 2)
    give(troupe.session, bram, "backgrounds", "Resources", 2)
    qid = under_way(troupe, agnes, bram, cora, category="simple", difficulty=1)
    expended = [
        {"trait": "Herd", "dots": 2},
        {"trait": "Resources", "dots": 1},
    ]

    # One success of three: it fails, to be tried again.
    failed = ok(
        run(
            troupe.storyteller,
            qid,
            throws=[
                throw(agnes, "win"),
                throw(bram, "loss", "backgrounds_3", expended=expended),
                throw(cora, "loss", "beast_2"),
            ],
        )
    )
    lowered = troupe.session.scalars(
        select(BackgroundChange).where(BackgroundChange.character_id == uuid.UUID(bram))
    ).all()
    assert failed["status"] == "active"
    assert sorted((c.trait, c.delta, c.ended_at is None) for c in lowered) == [
        ("Herd", -2, True),
        ("Resources", -1, True),
    ]
    # Cora's two Beast traits wait for her next game.
    cora_row = troupe.session.get_one(Character, uuid.UUID(cora))
    assert cora_row.beast_next_game == 2

    # Tried again: Cora may take a consequence not yet suffered in the scenario; this
    # time they pass.
    ok(
        run(
            troupe.storyteller,
            qid,
            throws=[throw(agnes, "win"), throw(bram, "win"), throw(cora, "tie", "blood_3")],
        )
    )

    troupe.session.expire_all()
    assert all(
        c.ended_at is not None
        for c in troupe.session.scalars(
            select(BackgroundChange).where(BackgroundChange.character_id == uuid.UUID(bram))
        )
    )
    [first, again] = [
        t["attempt"]
        for t in ok(troupe.storyteller.client.get(f"/quests/{qid}"))["scenarios"][0]["throws"]
        if t["character_name"] == "Bram"
    ]
    assert (first, again) == (1, 2)


def test_an_item_is_out_of_use_until_the_quest_is_over(
    troupe: Troupe, party: tuple[str, str, str]
) -> None:
    agnes, bram, _ = party
    dagger = given(troupe, bram, **DAGGER)
    qid = under_way(troupe, agnes, bram, category="simple", difficulty=1, name="Scouting")

    shown = ok(troupe.storyteller.client.get(f"/quests/{qid}"))
    [bram_run] = [m for m in shown["run_party"] if m["name"] == "Bram"]
    assert [i["name"] for i in bram_run["items"]] == ["Silver Dagger"]

    ok(
        run(
            troupe.storyteller,
            qid,
            throws=[
                throw(agnes, "loss", "blood_3"),
                throw(bram, "loss", "item", item_id=dagger["id"]),
            ],
            ends=False,
        )
    )

    def item() -> Any:
        found = ok(troupe.storyteller.client.get(f"/characters/{bram}/equipment"))
        return next(i for i in found["items"] if i["id"] == dagger["id"])

    def equippable() -> list[str]:
        view = ok(troupe.storyteller.client.get(f"/characters/{bram}/play"))
        return [i["name"] for i in view["equipment"]]

    assert "Scouting" in (item()["out_of_use"] or "")
    assert equippable() == []

    ok(troupe.storyteller.client.post(f"/quests/{qid}/close", json={"note": "Called off"}))

    assert item()["out_of_use"] is None
    assert equippable() == ["Silver Dagger"]


def test_an_epic_quest_holds_a_willpower_and_names_its_derangement(
    troupe: Troupe, party: tuple[str, str, str]
) -> None:
    agnes, bram, _ = party
    before = ok(troupe.player.client.get(f"/characters/{agnes}/play"))
    qid = under_way(troupe, agnes, bram, category="epic", difficulty=1, name="Carthage")

    view = ok(troupe.player.client.get(f"/characters/{agnes}/play"))
    assert view["willpower"]["start"] == before["willpower"]["start"] - 1
    assert "Carthage" in view["willpower_lent"]

    unnamed = run(
        troupe.storyteller,
        qid,
        throws=[throw(agnes, "win"), throw(bram, "loss", "derangement_60")],
    )
    assert unnamed.status_code == 422
    ok(
        run(
            troupe.storyteller,
            qid,
            throws=[
                throw(agnes, "win"),
                throw(bram, "loss", "derangement_60", detail="Paranoia"),
            ],
        )
    )
    condition = troupe.session.scalars(
        select(CharacterCondition).where(CharacterCondition.character_id == uuid.UUID(bram))
    ).one()
    assert (condition.name, condition.flaw, condition.ends_on) == (
        "Derangement: Paranoia",
        "Derangement",
        today(troupe) + timedelta(days=60),
    )

    ok(troupe.storyteller.client.post(f"/quests/{qid}/close", json={"note": "Done for now"}))
    after = ok(troupe.player.client.get(f"/characters/{agnes}/play"))
    assert after["willpower_lent"] is None


# --- the party's checks ------------------------------------------------------------------------


def test_staff_are_warned_of_a_party_the_book_doesnt_allow(
    troupe: Troupe, party: tuple[str, str, str]
) -> None:
    agnes, bram, cora = party
    give(troupe.session, agnes, "skills", "Leadership", 1)
    first = under_way(troupe, bram, category="complex", difficulty=1, name="The Tunnels")
    second_quest = under_way(
        troupe, agnes, bram, cora, category="complex", difficulty=1, name="The Spire"
    )

    shown = ok(troupe.storyteller.client.get(f"/quests/{second_quest}"))

    assert any("Bram is on the Complex quest The Tunnels" in w for w in shown["warnings"])
    assert not any("Leadership" in w for w in shown["warnings"])
    # A third member is one more than Leadership 1 takes.
    dora = member_character(troupe, sign_up(troupe.client_for, "fourth"), "Dora")
    ok(
        troupe.storyteller.client.post(
            f"/quests/{second_quest}/members", json={"character_ids": [dora], "joined": True}
        )
    )
    shown = ok(troupe.storyteller.client.get(f"/quests/{second_quest}"))
    assert any("Leadership 1 takes no more than 2" in w for w in shown["warnings"])
    # The first quest says so too.
    shown = ok(troupe.storyteller.client.get(f"/quests/{first}"))
    assert any("Bram is on the Complex quest The Spire" in w for w in shown["warnings"])
    # A Simple quest has no one-at-a-time rule.
    simple = under_way(troupe, bram, category="simple", difficulty=1, name="An Errand")
    assert ok(troupe.storyteller.client.get(f"/quests/{simple}"))["warnings"] == []


def test_only_running_staff_run_a_scenario(troupe: Troupe, party: tuple[str, str, str]) -> None:
    agnes, bram, _ = party
    qid = under_way(troupe, agnes, bram, category="simple", difficulty=1)
    throws = [throw(agnes, "win"), throw(bram, "win")]

    for person in (troupe.player, troupe.narrator, troupe.stranger):
        assert run(person, qid, throws=throws).status_code in (403, 404)
    assert ok(troupe.storyteller.client.get(f"/quests/{qid}"))["scenarios"][0]["result"] is None
