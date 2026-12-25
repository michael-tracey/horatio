"""Location quests and what locations give (horatio.location_quests, issue #326):
players ask to acquire, add a quality to, undermine and repair locations; staff
build the quest from the location; its success changes the location; and a
location's qualities give its controller what they say, unless a negative switches
them off."""

import uuid
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from horatio import xp_range
from horatio.models import InfluenceEntry, Notification, QuestRequest
from horatio.models import Troupe as TroupeRecord
from tests.api_helpers import Person, Troupe, sign_up
from tests.test_api_checkin import check_in, past_game, path
from tests.test_api_downtimes import member_character, my_downtime, new_cycle, open_cycle
from tests.test_api_quests import give, member_character_of, ok, quests_on


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    found = Troupe(client_for, session)
    quests_on(found, per_cycle=5)
    return found


@pytest.fixture
def agnes(troupe: Troupe) -> str:
    return member_character(troupe, troupe.player, "Agnes")


@pytest.fixture
def second(troupe: Troupe) -> Person:
    return sign_up(troupe.client_for, "second")


@pytest.fixture
def bram(troupe: Troupe, second: Person) -> str:
    return member_character_of(troupe, second, "Bram")


@pytest.fixture
def cora(troupe: Troupe, client_for: Callable[[], TestClient]) -> str:
    return member_character_of(troupe, sign_up(client_for, "third"), "Cora")


def location(troupe: Troupe, **body: Any) -> Any:
    return ok(troupe.storyteller.client.post(f"/troupes/{troupe.id}/locations", json=body), 201)


def read(troupe: Troupe, location_id: str) -> Any:
    return ok(troupe.storyteller.client.get(f"/locations/{location_id}"))


def ask(person: Person, character_id: str, **body: Any) -> Any:
    return person.client.post(f"/characters/{character_id}/location-requests", json=body)


def plan(troupe: Troupe, location_id: str, change: dict[str, Any], **body: Any) -> Any:
    return ok(
        troupe.storyteller.client.post(
            f"/locations/{location_id}/quest-plan", json={"change": change, **body}
        )
    )


def build(troupe: Troupe, location_id: str, change: dict[str, Any], **body: Any) -> Any:
    found = plan(
        troupe,
        location_id,
        change,
        request_id=body.get("request_id"),
        leader_id=body.get("leader_id"),
    )
    return troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/location-quests",
        json={
            "location_id": location_id,
            "change": change,
            "category": found["category"],
            "difficulty": found["difficulty"],
            "requirements": [{"options": s["options"]} for s in found["suggestions"]],
            **body,
        },
    )


def complete(troupe: Troupe, quest: dict[str, Any]) -> Any:
    ok(troupe.storyteller.client.post(f"/quests/{quest['id']}/send"))
    found = quest
    for s in quest["scenarios"]:
        found = ok(
            troupe.storyteller.client.post(
                f"/quests/{quest['id']}/scenarios/{s['number']}/result", json={"result": "passed"}
            )
        )
    return found


def held(person: Person, character_id: str) -> Any:
    return ok(person.client.get(f"/characters/{character_id}/held-locations"))


def effects(person: Person, character_id: str) -> list[tuple[str, str, bool, str]]:
    return [
        (e["quality"], e["gives"], e["on"], e["off_because"])
        for loc in held(person, character_id)["locations"]
        for e in loc["effects"]
    ]


def told_lost(session: Session) -> list[str]:
    """The characters whose players were told they lost a location, once for each time."""
    found = session.scalars(
        select(Notification.character_id).where(Notification.kind == "location.lost")
    ).all()
    return sorted(str(c) for c in found)


def queue(troupe: Troupe) -> list[Any]:
    return ok(troupe.storyteller.client.get(f"/troupes/{troupe.id}/quest-requests"))


def ruby(troupe: Troupe, agnes: str) -> dict[str, Any]:
    """Ruby's Bar: asked for by Agnes's player, made a standard 2 with a Hangout, and
    acquired with a Simple 2 quest."""
    ok(
        ask(
            troupe.player,
            agnes,
            kind="acquire",
            name="Ruby's Bar",
            address="12 Main St",
            reason="Somewhere of my own",
        ),
        201,
    )
    request = queue(troupe)[0]
    matched = ok(
        troupe.storyteller.client.put(
            f"/quest-requests/{request['id']}/location",
            json={"new": {"rating": 2, "qualities": [{"name": "Hangout", "detail": "Regulars"}]}},
        )
    )
    quest = ok(
        build(
            troupe,
            matched["location"]["id"],
            {"kind": "acquire"},
            name="Ruby's Bar",
            request_id=request["id"],
        ),
        201,
    )
    complete(troupe, quest)
    return read(troupe, matched["location"]["id"])


# --- acquiring ------------------------------------------------------------------------------


def test_a_player_acquires_a_new_location(troupe: Troupe, agnes: str) -> None:
    asked = ok(
        ask(troupe.player, agnes, kind="acquire", name="Ruby's Bar", address="12 Main St"), 201
    )
    assert (asked["kind"], asked["objective"]) == ("acquire", "Acquire Ruby's Bar, 12 Main St")
    request = queue(troupe)[0]
    assert request["details"]["address"] == "12 Main St"
    assert request["can_match"] is True

    # Matched to a new standard 2, made from the request.
    matched = ok(
        troupe.storyteller.client.put(
            f"/quest-requests/{request['id']}/location",
            json={"new": {"rating": 2, "qualities": [{"name": "Hangout", "detail": "Regulars"}]}},
        )
    )
    bar = read(troupe, matched["location"]["id"])
    assert (bar["name"], bar["kind"], bar["rating"], bar["address"]) == (
        "Ruby's Bar",
        "standard",
        2,
        "12 Main St",
    )
    assert bar["control"] == "none"

    # A Simple 2, with what its Hangout suggests at rating 2.
    found = plan(troupe, bar["id"], {"kind": "acquire"}, request_id=request["id"])
    assert (found["category"], found["difficulty"], found["refusal"]) == ("simple", 2, None)
    assert [m["reason"] for m in found["modifiers"]] == ["Rating 2"]
    assert [s["label"] for s in found["suggestions"]] == [
        "Empathy 2",
        "Contacts 2 or Influences: The Elite 2 or Influences: The Underworld 2 or Allies 2",
    ]
    assert found["change"] == "control passes to its leader"

    quest = ok(
        build(troupe, bar["id"], {"kind": "acquire"}, name="Ruby's Bar", request_id=request["id"]),
        201,
    )
    assert (quest["category"], quest["difficulty"]) == ("simple", 2)
    assert quest["leader"]["name"] == "Agnes"
    assert quest["location"]["name"] == "Ruby's Bar"
    assert len(quest["requirements"]) == 2

    done = complete(troupe, quest)
    assert done["status"] == "completed"
    assert any("Ruby's Bar: Agnes controls it now" in e["text"] for e in done["log"])
    bar = read(troupe, bar["id"])
    assert bar["controller"] == {"id": agnes, "name": "Agnes"}
    assert any("was completed for Ruby's Bar" in e["message"] for e in bar["log"])

    # Its player sees its name, and what its Hangout gives.
    mine = held(troupe.player, agnes)
    assert [loc["name"] for loc in mine["locations"]] == ["Ruby's Bar"]
    assert effects(troupe.player, agnes) == [("Hangout", "Contacts 1 (Regulars)", True, "")]


def test_staffs_own_requirements_are_kept_beside_the_suggested_ones(
    troupe: Troupe, agnes: str
) -> None:
    bar = location(troupe, name="Ruby's Bar", rating=2, qualities=[{"name": "Hangout"}])
    change = {"kind": "acquire"}
    suggested = plan(troupe, bar["id"], change, leader_id=agnes)["suggestions"][0]
    medicine = {"kind": "trait", "category": "skills", "name": "Medicine", "rating": 3}
    biology = {
        "kind": "trait",
        "category": "skills",
        "name": "Science",
        "specialization": "Biology",
    }
    requirements = [
        {"options": suggested["options"]},
        {"options": [{"kind": "pool", "pool": "blood", "amount": 2}]},
        {"options": [medicine, biology]},
    ]
    quest = ok(
        build(troupe, bar["id"], change, name="Hers", leader_id=agnes, requirements=requirements),
        201,
    )
    assert [r["label"] for r in quest["requirements"]] == [
        suggested["label"],
        "Expend 2 Blood",
        "Medicine 3 or Science (Biology)",
    ]


@pytest.mark.parametrize(
    "options",
    [
        [],
        [{"kind": "text", "text": "A key"}] * 7,
        [{"kind": "text", "text": ""}],
        [{"kind": "trait", "category": "skills", "name": "Medicine", "rating": 11}],
        [{"kind": "trait", "category": "spells", "name": "Medicine"}],
        [{"kind": "wish"}],
    ],
)
def test_an_added_requirement_is_checked_as_on_the_quests_page(
    troupe: Troupe, agnes: str, options: list[dict[str, Any]]
) -> None:
    bar = location(troupe, name="Ruby's Bar", rating=2)
    change = {"kind": "acquire"}
    refused = build(troupe, bar["id"], change, name="Hers", requirements=[{"options": options}])
    assert refused.status_code == 422
    assert ok(troupe.storyteller.client.get(f"/troupes/{troupe.id}/quests")) == []
    quest = ok(build(troupe, bar["id"], change, name="Hers", leader_id=agnes), 201)
    on_its_page = troupe.storyteller.client.post(
        f"/quests/{quest['id']}/requirements", json={"options": options}
    )
    assert on_its_page.status_code == 422
    assert on_its_page.json()["detail"][0]["msg"] == refused.json()["detail"][0]["msg"]


def test_a_request_is_matched_only_by_those_who_keep_locations(troupe: Troupe, agnes: str) -> None:
    ok(ask(troupe.player, agnes, kind="acquire", name="Ruby's Bar"), 201)
    request = queue(troupe)[0]
    ok(
        troupe.storyteller.client.put(
            f"/quest-requests/{request['id']}/assignment", json={"any_narrator": True}
        )
    )
    refused = troupe.narrator.client.put(
        f"/quest-requests/{request['id']}/location", json={"new": {"rating": 1}}
    )
    assert refused.status_code == 403
    seen = ok(troupe.narrator.client.get(f"/troupes/{troupe.id}/quest-requests"))[0]
    assert (seen["can_match"], seen["location"]) == (False, None)


NOT_WEB_ADDRESSES = [
    "javascript:alert(1)",
    "  JavaScript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "//evil.example/map",
]


def test_a_map_link_must_be_a_web_address(troupe: Troupe, agnes: str) -> None:
    for url in NOT_WEB_ADDRESSES:
        refused = ask(troupe.player, agnes, kind="acquire", name="Ruby's Bar", map_link=url)
        assert refused.status_code == 422, url
        assert refused.json()["detail"] == (
            f"{url.strip()} is not a web address: start it with https://."
        )
    assert queue(troupe) == []

    map_link = "https://maps.example.com/?q=12+Main+St"
    ok(ask(troupe.player, agnes, kind="acquire", name="Ruby's Bar", map_link=f" {map_link} "), 201)
    request = queue(troupe)[0]
    assert request["details"]["map_link"] == map_link
    matched = ok(
        troupe.storyteller.client.put(
            f"/quest-requests/{request['id']}/location", json={"new": {"rating": 1}}
        )
    )
    assert read(troupe, matched["location"]["id"])["map_link"] == map_link


def test_a_stored_map_link_that_isnt_a_web_address_is_not_carried_over(
    troupe: Troupe, agnes: str, session: Session
) -> None:
    ok(ask(troupe.player, agnes, kind="acquire", name="Ruby's Bar"), 201)
    request = queue(troupe)[0]
    session.execute(
        update(QuestRequest)
        .where(QuestRequest.id == request["id"])
        .values(details={"name": "Ruby's Bar", "address": "", "map_link": "javascript:alert(1)"})
    )
    session.flush()
    matched = ok(
        troupe.storyteller.client.put(
            f"/quest-requests/{request['id']}/location", json={"new": {"rating": 1}}
        )
    )
    assert read(troupe, matched["location"]["id"])["map_link"] == ""


# --- adding a quality -----------------------------------------------------------------------


def test_adding_profitable_raises_the_rating_and_gives_resources(
    troupe: Troupe, agnes: str
) -> None:
    bar = ruby(troupe, agnes)
    choices = held(troupe.player, agnes)["qualities"]
    assert "Profitable" in [q["name"] for q in choices]

    asked = ok(
        ask(troupe.player, agnes, kind="quality", location_id=bar["id"], quality="Profitable"), 201
    )
    assert asked["objective"] == "Add Profitable to Ruby's Bar"
    request = next(r for r in queue(troupe) if r["kind"] == "quality")
    assert request["location"]["name"] == "Ruby's Bar"

    change = {"kind": "quality", "quality": "Profitable"}
    found = plan(troupe, bar["id"], change, request_id=request["id"])
    assert (found["category"], found["difficulty"]) == ("simple", 2)
    assert "Leadership 2" in [s["label"] for s in found["suggestions"]]
    quest = ok(build(troupe, bar["id"], change, name="Profit", request_id=request["id"]), 201)
    complete(troupe, quest)

    bar = read(troupe, bar["id"])
    assert [q["name"] for q in bar["qualities"]] == ["Hangout", "Profitable"]
    assert bar["rating"] == 3
    assert ("Profitable", "Resources 1", True, "") in effects(troupe.player, agnes)


def test_a_quality_is_asked_only_for_the_characters_own_location(
    troupe: Troupe, agnes: str, bram: str, second: Person
) -> None:
    bar = ruby(troupe, agnes)
    refused = ask(second, bram, kind="quality", location_id=bar["id"], quality="Profitable")
    assert refused.status_code == 422
    assert refused.json()["detail"] == "Choose one of Bram's locations."


# --- undermining and repairing --------------------------------------------------------------


def test_insolvent_switches_profitable_off_and_a_repair_brings_it_back(
    troupe: Troupe, agnes: str, bram: str, second: Person, session: Session
) -> None:
    bar = ruby(troupe, agnes)
    ok(
        troupe.storyteller.client.patch(
            f"/locations/{bar['id']}",
            json={
                "qualities": [{"name": "Hangout", "detail": "Regulars"}, {"name": "Profitable"}],
                "rating": 3,
            },
        )
    )

    # Bram's player asks to make it Insolvent; staff match his request to the record.
    asked = ok(
        ask(
            second,
            bram,
            kind="undermine",
            name="Ruby's",
            address="12 Main St",
            negative="Insolvent",
        ),
        201,
    )
    assert asked["objective"] == "Undermine Ruby's, 12 Main St: Insolvent"
    request = next(r for r in queue(troupe) if r["kind"] == "undermine")
    ok(
        troupe.storyteller.client.put(
            f"/quest-requests/{request['id']}/location", json={"location_id": bar["id"]}
        )
    )
    change = {"kind": "negative", "negative": "Insolvent", "secret": True}
    found = plan(troupe, bar["id"], change, request_id=request["id"])
    assert (found["category"], found["difficulty"]) == ("simple", 3)
    quest = ok(build(troupe, bar["id"], change, name="Bad debts", request_id=request["id"]), 201)
    complete(troupe, quest)

    bar = read(troupe, bar["id"])
    assert [(n["name"], n["level"], n["secret"], n["by"]) for n in bar["negatives"]] == [
        ("Insolvent", 1, True, "Bram")
    ]
    # Agnes's player sees the Resources switched off, not why; staff see why.
    assert ("Profitable", "Resources 1", False, "") in effects(troupe.player, agnes)
    assert ("Profitable", "Resources 1", False, "Insolvent ×1") in effects(
        troupe.storyteller, agnes
    )

    # Her player asks to repair it; staff remove Insolvent for an Elite 3 action of hers.
    asked = ok(ask(troupe.player, agnes, kind="repair", location_id=bar["id"]), 201)
    assert asked["objective"] == "Repair Ruby's Bar"
    repair = next(r for r in queue(troupe) if r["kind"] == "repair")
    removing = {"name": "Insolvent", "character_id": agnes, "request_id": repair["id"]}
    short = troupe.storyteller.client.post(
        f"/locations/{bar['id']}/negatives/remove", json=removing
    )
    assert short.status_code == 409
    assert short.json()["detail"] == (
        "Removing Insolvent takes Expend Elite 3, which Agnes can't take."
    )
    give(session, agnes, "backgrounds", "Influences: The Elite", 3)
    bar = ok(
        troupe.storyteller.client.post(f"/locations/{bar['id']}/negatives/remove", json=removing)
    )
    assert bar["negatives"] == []
    assert any(
        "removed Insolvent ×1 from Ruby's Bar: Elite 3 from Agnes" in e["message"]
        for e in bar["log"]
    )
    entry = session.scalars(
        select(InfluenceEntry).where(InfluenceEntry.purpose.like("%Ruby's Bar%"))
    ).one()
    assert entry.purpose == "To remove Insolvent from Ruby's Bar"
    assert ("Profitable", "Resources 1", True, "") in effects(troupe.player, agnes)
    mine = ok(troupe.player.client.get(f"/characters/{agnes}/quests"))
    answered = next(r for r in mine["requests"] if r["kind"] == "repair")
    assert (answered["status"], answered["outcome"], answered["note"]) == (
        "answered",
        "done",
        "Ruby's Bar is repaired.",
    )


def test_an_infiltration_records_its_victory_and_guards_add_one(
    troupe: Troupe, agnes: str, bram: str, second: Person
) -> None:
    hall = location(troupe, name="Guild Hall", rating=3, qualities=[{"name": "Guards"}])
    asked = ok(
        ask(second, bram, kind="undermine", name="Guild Hall", victory="Steal the ledger"), 201
    )
    assert asked["objective"] == "Infiltrate Guild Hall: Steal the ledger"
    change = {"kind": "infiltrate", "victory": "Steal the ledger"}
    found = plan(troupe, hall["id"], change, leader_id=bram)
    assert found["difficulty"] == 4
    assert [m["reason"] for m in found["modifiers"]] == ["Rating 3", "Guards +1"]
    quest = ok(build(troupe, hall["id"], change, name="The ledger", leader_id=bram), 201)
    done = complete(troupe, quest)
    assert any("the party achieves its goal: Steal the ledger" in e["text"] for e in done["log"])


# --- difficulty and refusals ----------------------------------------------------------------


def test_historic_adds_one_to_taking_control(troupe: Troupe, agnes: str) -> None:
    hall = location(troupe, name="Old Courthouse", rating=2, qualities=[{"name": "Historic"}])
    found = plan(troupe, hall["id"], {"kind": "acquire"}, leader_id=agnes)
    assert found["difficulty"] == 3
    assert [(m["reason"], m["amount"]) for m in found["modifiers"]] == [
        ("Rating 2", 2),
        ("Historic +1", 1),
    ]
    # Only to taking control: not to adding a quality.
    assert plan(troupe, hall["id"], {"kind": "negative", "negative": "Damaged"})["difficulty"] == 2


def test_a_prestige_location_takes_a_complex_quest_and_an_iconic_one_epic(troupe: Troupe) -> None:
    prestige = location(troupe, name="Opera House", kind="prestige", rating=3)
    assert plan(troupe, prestige["id"], {"kind": "acquire"})["category"] == "complex"
    upgrade = plan(troupe, prestige["id"], {"kind": "upgrade"})
    assert (upgrade["category"], upgrade["category_note"]) == (
        "epic",
        "The book's Heroic quest is Epic here.",
    )
    iconic = location(troupe, name="Cathedral", kind="iconic", rating=3)
    assert plan(troupe, iconic["id"], {"kind": "upgrade"})["refusal"] == (
        "An iconic location can't be upgraded further (Vol. II Issue 1, p. 126)."
    )


def test_a_locked_location_cant_be_targeted(troupe: Troupe, agnes: str) -> None:
    vault = location(troupe, name="The Vault", rating=2, locked=True)
    assert plan(troupe, vault["id"], {"kind": "acquire"}, leader_id=agnes)["refusal"] == (
        "The Vault is locked: no quest may target it."
    )
    refused = build(troupe, vault["id"], {"kind": "acquire"}, name="Vault", leader_id=agnes)
    assert refused.status_code == 409
    assert refused.json()["detail"] == "The Vault is locked: no quest may target it."


def test_a_controlled_location_is_acquired_only_once_insolvent_three_times(
    troupe: Troupe, agnes: str, bram: str
) -> None:
    bar = ruby(troupe, agnes)
    found = plan(troupe, bar["id"], {"kind": "acquire"}, leader_id=bram)
    assert found["refusal"] == (
        "Ruby's Bar is controlled by Agnes: it must be undermined first (Vol. II Issue 1, p. "
        "121). Insolvent ×3 opens it to anyone, with a Complex quest (Vol. II Issue 1, p. 128)."
    )
    ok(
        troupe.storyteller.client.patch(
            f"/locations/{bar['id']}", json={"negatives": [{"name": "Insolvent", "level": 3}]}
        )
    )
    found = plan(troupe, bar["id"], {"kind": "acquire"}, leader_id=bram)
    assert (found["refusal"], found["category"]) == (None, "complex")
    assert found["category_note"].startswith("Insolvent ×3: anyone may take it")

    quest = ok(
        build(troupe, bar["id"], {"kind": "acquire"}, name="Foreclosure", leader_id=bram), 201
    )
    complete(troupe, quest)
    assert read(troupe, bar["id"])["controller"]["name"] == "Bram"
    # Agnes's player is told, without the record.
    told = ok(troupe.player.client.get("/notifications"))
    items = told["items"] if isinstance(told, dict) else told
    assert "Your character no longer controls Ruby's Bar." in [i["summary"] for i in items]
    assert held(troupe.player, agnes)["locations"] == []


def test_acquiring_a_jointly_controlled_location_tells_both_controllers(
    troupe: Troupe, agnes: str, bram: str, cora: str, session: Session
) -> None:
    bar = ruby(troupe, agnes)
    ok(
        troupe.storyteller.client.patch(
            f"/locations/{bar['id']}",
            json={"joint_id": cora, "negatives": [{"name": "Insolvent", "level": 3}]},
        )
    )
    # The joint controller can't take it over, so never loses it to themselves.
    assert plan(troupe, bar["id"], {"kind": "acquire"}, leader_id=cora)["refusal"] == (
        "Cora already controls Ruby's Bar."
    )
    quest = ok(
        build(troupe, bar["id"], {"kind": "acquire"}, name="Foreclosure", leader_id=bram), 201
    )
    complete(troupe, quest)
    found = read(troupe, bar["id"])
    assert (found["controller"]["name"], found["joint"]) == ("Bram", None)
    # Agnes's and Cora's players are told; Bram's, who took it, isn't.
    assert told_lost(session) == sorted([agnes, cora])


def test_a_joint_known_only_by_name_is_told_nothing(
    troupe: Troupe, agnes: str, bram: str, session: Session
) -> None:
    bar = ruby(troupe, agnes)
    ok(
        troupe.storyteller.client.patch(
            f"/locations/{bar['id']}",
            json={"joint_name": "Old Tom", "negatives": [{"name": "Insolvent", "level": 3}]},
        )
    )
    quest = ok(
        build(troupe, bar["id"], {"kind": "acquire"}, name="Foreclosure", leader_id=bram), 201
    )
    complete(troupe, quest)
    assert read(troupe, bar["id"])["joint"] is None
    assert told_lost(session) == [agnes]


# --- negatives acting on their own ----------------------------------------------------------


def out_of_code(troupe: Troupe) -> dict[str, Any]:
    return location(
        troupe, name="Ruby's Bar", rating=2, negatives=[{"name": "Out of Code", "level": 1}]
    )


def counted(troupe: Troupe, bar: dict[str, Any]) -> list[tuple[int, int]]:
    """Out of Code's level, and the games it has counted since it last got worse."""
    found = read(troupe, bar["id"])
    return [(n["level"], n.get("games", 0)) for n in found["negatives"]]


def award_game(troupe: Troupe, session: Session, agnes: str, **body: Any) -> Any:
    """A scheduled game that has passed, Agnes checked in, and its XP awarded."""
    game_id = past_game(troupe, session)
    assert check_in(troupe.assistant, troupe, game_id, agnes).status_code == 200
    return ok(
        troupe.lead.client.post(
            path(troupe, game_id, "/xp"), json={"amount": 1, "reason": "Game", **body}
        )
    )


def test_out_of_code_gets_worse_after_two_games_and_staff_are_told(
    troupe: Troupe, agnes: str, session: Session
) -> None:
    bar = out_of_code(troupe)

    award_game(troupe, session, agnes)
    assert counted(troupe, bar) == [(1, 1)]
    told = session.scalars(
        select(Notification.summary).where(Notification.kind == "location.out_of_code")
    ).all()
    assert "Out of Code on Ruby's Bar goes to ×2 after the next game unless it is removed." in told

    # Editing the location keeps the count.
    ok(troupe.storyteller.client.patch(f"/locations/{bar['id']}", json={"notes": "Watch it"}))
    award_game(troupe, session, agnes)
    assert counted(troupe, bar) == [(2, 0)]
    told = session.scalars(
        select(Notification.summary).where(Notification.kind == "location.out_of_code")
    ).all()
    assert "Out of Code on Ruby's Bar is now ×2: two games passed without it being removed." in told


def test_a_game_counts_once_however_its_xp_goes_into_the_floor_and_ceiling(
    troupe: Troupe, agnes: str, session: Session
) -> None:
    """Out of Code counts a scheduled game when its XP is awarded, with the XP range
    option off, and with a range figure of 0 (issue #617)."""
    bar = out_of_code(troupe)
    record = session.get_one(TroupeRecord, uuid.UUID(troupe.id))
    start = xp_range.figures(session, record).floor

    award_game(troupe, session, agnes, to_range=False)
    assert counted(troupe, bar) == [(1, 1)]
    assert xp_range.figures(session, record).floor == start

    # The monthly cap of 5 is used up by one game: the next adds 0 to the floor.
    ok(
        troupe.storyteller.client.put(
            f"/troupes/{troupe.id}/game-xp",
            json={
                "bands": [{"up_to": None, "attended": 5, "absentee": 0}],
                "cap": "cap",
                "monthly_xp": 5,
            },
        )
    )
    award_game(troupe, session, agnes)
    assert counted(troupe, bar) == [(2, 0)]
    assert xp_range.figures(session, record).floor == start + 5
    award_game(troupe, session, agnes)
    assert counted(troupe, bar) == [(2, 1)]
    assert xp_range.figures(session, record).floor == start + 5


def test_a_games_xp_awarded_again_isnt_counted_again(
    troupe: Troupe, agnes: str, session: Session
) -> None:
    bar = out_of_code(troupe)
    game_id = past_game(troupe, session)
    assert check_in(troupe.assistant, troupe, game_id, agnes).status_code == 200
    body = {"amount": 1, "reason": "Game"}
    ok(troupe.lead.client.post(path(troupe, game_id, "/xp"), json=body))
    assert counted(troupe, bar) == [(1, 1)]

    again = troupe.lead.client.post(path(troupe, game_id, "/xp"), json=body)
    assert again.status_code == 409
    assert counted(troupe, bar) == [(1, 1)]


def test_the_floor_and_ceiling_by_hand_and_the_award_xp_tab_count_no_game(
    troupe: Troupe, agnes: str, session: Session
) -> None:
    """Setting the floor or ceiling by hand isn't a game. Nor is Characters › Award
    XP: it isn't tied to a game, and is used for any award, such as a late arrival's."""
    bar = out_of_code(troupe)
    record = session.get_one(TroupeRecord, uuid.UUID(troupe.id))
    start = xp_range.figures(session, record)

    for figures in ({"floor": start.floor + 10, "ceiling": start.ceiling + 10}, {"ceiling": 500}):
        ok(
            troupe.storyteller.client.put(
                f"/troupes/{troupe.id}/xp-range", json={"reason": "Old chronicle", **figures}
            )
        )
    assert counted(troupe, bar) == [(1, 0)]

    ok(
        troupe.lead.client.post(
            f"/troupes/{troupe.id}/xp-awards",
            json={"reason": "Game", "awards": [{"character_id": agnes, "amount": 1}], "game_xp": 1},
        ),
        201,
    )
    # The floor and ceiling still go up by the game's XP.
    assert xp_range.figures(session, record).floor == start.floor + 11
    assert counted(troupe, bar) == [(1, 0)]


def test_insolvent_twice_makes_it_forfeit_when_the_rating_is_above_resources(
    troupe: Troupe, agnes: str
) -> None:
    bar = ruby(troupe, agnes)
    found = ok(
        troupe.storyteller.client.patch(
            f"/locations/{bar['id']}", json={"negatives": [{"name": "Insolvent", "level": 2}]}
        )
    )
    assert found["forfeit"] == (
        "Insolvent ×2: Ruby's Bar's rating 2 is above Agnes's Resources 0, so it is forfeit "
        "(Vol. II Issue 1, p. 128)."
    )
    found = ok(troupe.storyteller.client.post(f"/locations/{bar['id']}/forfeit"))
    assert (found["control"], found["controller"], found["forfeit"]) == ("none", None, None)


def test_a_forfeit_tells_the_joint_controller_too(
    troupe: Troupe, agnes: str, cora: str, session: Session
) -> None:
    bar = ruby(troupe, agnes)
    ok(
        troupe.storyteller.client.patch(
            f"/locations/{bar['id']}",
            json={"joint_id": cora, "negatives": [{"name": "Insolvent", "level": 2}]},
        )
    )
    found = ok(troupe.storyteller.client.post(f"/locations/{bar['id']}/forfeit"))
    assert (found["controller"], found["joint"]) == (None, None)
    assert told_lost(session) == sorted([agnes, cora])


def test_damaged_switches_off_what_staff_choose(troupe: Troupe, agnes: str) -> None:
    bar = location(
        troupe,
        name="Ruby's Bar",
        rating=2,
        qualities=[{"name": "Profitable"}, {"name": "Hangout", "detail": "Regulars"}],
        control="character",
        controller_id=agnes,
        negatives=[{"name": "Damaged", "level": 1}],
        damaged_off=["Hangout"],
    )
    assert bar["damaged_off"] == ["Hangout"]
    assert effects(troupe.storyteller, agnes) == [
        ("Profitable", "Resources 1", True, ""),
        ("Hangout", "Contacts 1 (Regulars)", False, "Damaged ×1"),
    ]


# --- Fancy in the allowance -----------------------------------------------------------------


def test_fancy_gives_an_elite_action_in_the_next_cycle(troupe: Troupe, agnes: str) -> None:
    location(
        troupe,
        name="The Gala",
        rating=4,
        qualities=[{"name": "Fancy"}],
        control="character",
        controller_id=agnes,
    )
    open_cycle(troupe, new_cycle(troupe))
    mine = my_downtime(troupe.player, agnes).json()
    assert mine["allowance"]["influence_elite"] == 1
    assert {
        "action_kind": "influence_elite",
        "source": "The Gala (Fancy)",
        "amount": 1,
        "note": "",
        "only": "",
    } in mine["breakdown"]


def test_shunned_switches_fancy_off_for_the_cycle(troupe: Troupe, agnes: str) -> None:
    location(
        troupe,
        name="The Gala",
        rating=4,
        qualities=[{"name": "Fancy"}],
        control="character",
        controller_id=agnes,
        negatives=[{"name": "Shunned", "level": 1, "secret": True}],
    )
    open_cycle(troupe, new_cycle(troupe))
    mine = my_downtime(troupe.player, agnes).json()
    assert mine["allowance"]["influence_elite"] == 0
    assert {
        "action_kind": "influence_elite",
        "source": "The Gala (Fancy)",
        "amount": 0,
        "note": "Not available this cycle.",
        "only": "",
    } in mine["breakdown"]


# --- the Resources shortcut and Contacts ----------------------------------------------------


def test_resources_over_the_difficulty_give_more_successes(
    troupe: Troupe, agnes: str, session: Session
) -> None:
    hall = location(troupe, name="Medical Centre", rating=3)
    quest = ok(
        build(
            troupe,
            hall["id"],
            {"kind": "acquire"},
            name="Clinic",
            leader_id=agnes,
            requirements=[{"options": [{"kind": "text", "text": "A willing seller"}]}],
        ),
        201,
    )
    ok(troupe.storyteller.client.post(f"/quests/{quest['id']}/send"))
    url = f"/quests/{quest['id']}/scenarios/1/resources"
    give(session, agnes, "backgrounds", "Resources", 5)
    short = troupe.storyteller.client.post(url, json={"character_id": agnes, "dots": 2})
    assert short.status_code == 422
    found = ok(troupe.storyteller.client.post(url, json={"character_id": agnes, "dots": 5}))
    assert found["scenarios"][0]["resources"] == [
        {"character_id": agnes, "name": "Agnes", "dots": 5, "successes": 3}
    ]


def test_contacts_learns_whose_locations_are_whose(
    troupe: Troupe, agnes: str, bram: str, second: Person, session: Session
) -> None:
    ruby(troupe, agnes)
    location(
        troupe,
        name="The Cellar",
        rating=1,
        qualities=[{"name": "Hole in the Wall"}],
        control="character",
        controller_id=agnes,
    )
    refused = ask(second, bram, kind="whose", target="Agnes")
    assert refused.status_code == 409
    give(session, bram, "backgrounds", "Contacts", 1)
    ok(ask(second, bram, kind="whose", target="Agnes"), 201)
    request = next(r for r in queue(troupe) if r["kind"] == "whose")
    assert request["whose"] == [
        {
            "name": "Agnes",
            "locations": [
                "Ruby's Bar",
                "The Cellar (Hole in the Wall: only if they have been there)",
            ],
        }
    ]
    answered = ok(
        troupe.storyteller.client.post(
            f"/quest-requests/{request['id']}/answer",
            json={"outcome": "done", "note": "Agnes controls Ruby's Bar."},
        )
    )
    assert answered["outcome"] == "done"
