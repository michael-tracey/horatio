"""Casting a ritual at a game (issue #1368): the Rituals card's data on the Play
View's reference, and a cast as the Play View sends it."""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import rituals
from horatio.rules.files import DATA_DIR, all_rule_set_files, load_rule_set
from tests.api_helpers import Troupe
from tests.test_play_reference import created, pool, reference

CAST = "Burning Blade (Thaumaturgy ritual)"


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def tap(**what: Any) -> dict[str, Any]:
    return {"id": str(uuid.uuid4()), "happened_at": datetime.now(UTC).isoformat(), **what}


def send(troupe: Troupe, character_id: str, *taps: dict[str, Any]) -> dict[str, Any]:
    response = troupe.player.client.post(
        f"/characters/{character_id}/play/taps", json={"taps": list(taps)}
    )
    assert response.status_code == 200, response.text
    return response.json()


def thaumaturge(troupe: Troupe) -> str:
    return created(
        troupe,
        "Ritualist",
        ("attributes", "Mental", 5),
        ("attributes", "Social", 3),
        ("skills", "Occult", 3),
        ("rituals", "Thaumaturgy: Burning Blade", None),
        ("rituals", "Thaumaturgy: Blood Mastery", None),
        ("rituals", "Thaumaturgy: Blood Wine", None),
        ("rituals", "Abyssal: Dark Hand that Feeds", None),
    )


def test_the_rituals_card_lists_each_kind_with_its_test_cost_and_time(troupe: Troupe) -> None:
    found = reference(troupe, thaumaturge(troupe))

    kinds = {k["name"]: k for k in found["rituals"]}
    assert list(kinds) == ["Thaumaturgy", "Abyss Mysticism"]
    thaumaturgy = kinds["Thaumaturgy"]
    assert thaumaturgy["test"] == "Mental + Occult against Mental + Willpower"
    assert "1 Blood, and 5 minutes of casting a level" in thaumaturgy["rule"]
    shown = {r["name"]: r for r in thaumaturgy["rituals"]}
    # By level, then name.
    assert list(shown) == ["Blood Mastery", "Blood Wine", "Burning Blade"]
    blade = shown["Burning Blade"]
    assert (blade["level"], blade["blood"], blade["time"], blade["at_game"]) == (
        2,
        1,
        "10 minutes",
        True,
    )
    assert blade["page"] == "204-205"
    # Made over thirty days: listed, but not cast at a game (Vol. 2, p. 163).
    assert shown["Blood Wine"]["at_game"] is False
    assert shown["Blood Wine"]["time"] == "Thirty days, 1 Blood every five days"
    # Two points of Blood, where the book says so (Vol. 2, p. 101).
    (hand,) = kinds["Abyss Mysticism"]["rituals"]
    assert (hand["blood"], hand["time"]) == (2, "5 minutes")

    # Each kind's test is a pool of its own, with what changes pools counted.
    assert pool(found, thaumaturgy["pool"])["total"] == 8
    assert pool(found, "ritual:Abyssal")["total"] == 6
    assert pool(found, "ritual:Abyssal")["versus"] == "Social + Willpower"


def test_a_character_without_rituals_has_no_card_or_pool(troupe: Troupe) -> None:
    found = reference(troupe, created(troupe, "Plain", ("skills", "Occult", 3)))
    assert found["rituals"] == []
    assert not any(p["key"].startswith(rituals.POOL) for p in found["pools"])


def test_casting_spends_its_blood_and_undo_gives_it_back(troupe: Troupe) -> None:
    character_id = thaumaturge(troupe)
    cast = tap(kind="change", tracker="blood", amount=-1, note=CAST)

    state = send(troupe, character_id, cast)
    assert state["blood"]["value"] == state["blood"]["most"] - 1
    (entry,) = state["log"]
    assert (entry["note"], entry["undone"]) == (CAST, False)
    assert entry["text"].startswith("Blood ")

    state = send(troupe, character_id, tap(kind="undo", undoes=cast["id"]))
    assert state["blood"]["value"] == state["blood"]["most"]
    assert [e["undone"] for e in state["log"]] == [False, True]


def test_a_cast_that_costs_nothing_is_a_note(troupe: Troupe) -> None:
    character_id = thaumaturge(troupe)
    state = send(troupe, character_id, tap(kind="note", note="Cast Allies Below (ritual)"))
    (entry,) = state["log"]
    assert (entry["kind"], entry["note"]) == ("note", "Cast Allies Below (ritual)")
    assert state["blood"]["value"] == state["blood"]["most"]


def test_every_ritual_belongs_to_a_kind_and_every_exception_to_a_ritual() -> None:
    rule_set = load_rule_set(DATA_DIR / "bns_met_vampire.toml")
    names = [name for category, name in rule_set.traits if category == rituals.CATEGORY]
    assert names
    prefixes = {k.prefix for k in rituals.rules().kinds}
    assert {rituals.split(n)[0] for n in names} <= prefixes
    for name, own in rituals.rules().rituals.items():
        assert (rituals.CATEGORY, name) in rule_set.traits, name
        assert own.get("page"), name
        assert own.keys() <= {"name", "blood", "time", "at_game", "page"}, name


def test_casting_time_is_five_minutes_a_level_unless_the_ritual_says() -> None:
    rule_set = load_rule_set(DATA_DIR / "bns_met_vampire.toml")
    thaumaturgy = rituals.rules().kind("Thaumaturgy")
    assert rituals.ritual("Thaumaturgy: Blood Mastery", thaumaturgy, rule_set).time == "5 minutes"
    # Ten minutes in a circle of wood, though it is level 1 (p. 203).
    wooden = rituals.ritual("Thaumaturgy: Deflection of Wooden Doom", thaumaturgy, rule_set)
    assert wooden.time == "10 minutes in a circle of wood"
    # Dark Thaumaturgy has no rule of its own: each ritual says what it takes.
    dark = rituals.rules().kind("Dark Thaumaturgy")
    allies = rituals.ritual("Dark Thaumaturgy: Allies Below", dark, rule_set)
    assert (allies.blood, allies.time) == (0, None)
    assert rituals.minutes_text(60) == "1 hour"


def test_the_rituals_file_is_not_a_rule_set() -> None:
    assert all(not p.name.endswith("_rituals.toml") for p in all_rule_set_files())
