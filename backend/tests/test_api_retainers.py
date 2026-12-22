"""A character's Retainers and Alternate Identities: each bought on its own with
its own name and dots (MET: VTM pp. 98-99, 104), and the list of Retainers with
what is kept for each, who may link an NPC, and the log."""

import uuid
from collections.abc import Callable
from datetime import UTC, date, datetime, time, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import retainers, sheets, troupe_zones
from horatio.models import (
    Character,
    CharacterTrait,
    Retainer,
    ScheduledGame,
    TraitDefinition,
    XpEntry,
)
from tests.api_helpers import Person, Troupe, new_character
from tests.test_troupe_rule_zones import LATE_ON_THE_31ST, in_new_york


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def accepted(troupe: Troupe) -> str:
    character_id = new_character(troupe, troupe.player)
    request = troupe.player.client.post(
        f"/characters/{character_id}/home-troupe", json={"troupe_id": troupe.id}
    ).json()
    troupe.lead.client.post(f"/approvals/{request['id']}/approve", json={})
    return character_id


def give_retainers(troupe: Troupe, character_id: str, rating: int, name: str) -> None:
    response = troupe.storyteller.client.post(
        f"/characters/{character_id}/give",
        json={
            "category": "backgrounds",
            "name": "Retainers",
            "detail": name,
            "rating": rating,
            "free": True,
            "reason": "test",
        },
    )
    assert response.status_code == 200, response.text


def put(person: Person, character_id: str, rows: list[dict[str, Any]]) -> Any:
    return person.client.put(f"/characters/{character_id}/retainers", json={"retainers": rows})


def buy(person: Person, character_id: str, name: str, detail: str, rating: int) -> Any:
    return person.client.put(
        f"/characters/{character_id}/traits",
        json={"category": "backgrounds", "name": name, "detail": detail, "rating": rating},
    )


def xp(person: Person, character_id: str) -> list[tuple[str, int]]:
    entries = person.client.get(f"/characters/{character_id}/xp").json()
    return [(e["reason"], e["amount"]) for e in entries if e["kind"] == "purchase"]


MARTA = {"name": "Marta, the driver", "dots": 3, "description": "Drives."}
PIKE = {"name": "Pike", "dots": 1}


def with_both(troupe: Troupe) -> str:
    """An accepted character with Marta (3) and Pike (1) bought as Retainers."""
    character_id = accepted(troupe)
    give_retainers(troupe, character_id, 3, "Marta, the driver")
    give_retainers(troupe, character_id, 1, "Pike")
    return character_id


def make_npc(troupe: Troupe, name: str = "Marta") -> str:
    response = troupe.storyteller.client.post(f"/troupes/{troupe.id}/npcs", json={"name": name})
    assert response.status_code == 201, response.text
    npc_id: str = response.json()["id"]
    return npc_id


EACH = pytest.mark.parametrize("name", ["Retainers", "Alternate Identity"])


@EACH
def test_each_is_bought_on_its_own_up_to_five_with_more_than_five_in_all(
    troupe: Troupe, name: str
) -> None:
    character_id = new_character(troupe, troupe.player)

    # Without Generation the rate is 1 x each new dot: 1 + 2 + 3 for each.
    for detail in ("Bocephus", "Dr. Ellen Marsh, coroner"):
        bought = buy(troupe.player, character_id, name, detail, 3)
        assert bought.status_code == 200, bought.text
        assert bought.json()["cost"] == 6
    raised = buy(troupe.player, character_id, name, "Bocephus", 5)
    assert raised.status_code == 200, raised.text
    # Dots 4 and 5 of Bocephus: 8 in all, not dots 7 and 8 of one rating.
    assert raised.json()["cost"] == 9

    held = [
        (t["detail"], t["rating"]) for t in raised.json()["sheet"]["traits"] if t["name"] == name
    ]
    assert held == [("Bocephus", 5), ("Dr. Ellen Marsh, coroner", 3)]
    refused = buy(troupe.player, character_id, name, "Bocephus", 6)
    assert refused.status_code == 422
    assert "cannot go above 5" in refused.json()["detail"]
    # The XP history says which one each dot was for.
    assert (f"{name}: Bocephus 3 → 5", -9) in xp(troupe.player, character_id)


@EACH
def test_each_needs_a_name(troupe: Troupe, name: str) -> None:
    character_id = new_character(troupe, troupe.player)

    refused = buy(troupe.player, character_id, name, "  ", 1)

    assert refused.status_code == 422
    assert refused.json()["detail"].startswith("Name each ")


def test_creation_picks_name_each_one(troupe: Troupe) -> None:
    building = new_character(troupe, troupe.player, "Bertha", finished=False)
    url = f"/characters/{building}/creation/categories/backgrounds"

    unnamed = troupe.player.client.put(url, json={"picks": [{"name": "Retainers", "rating": 3}]})
    assert unnamed.status_code == 422
    saved = troupe.player.client.put(
        url,
        json={
            "picks": [
                {"name": "Retainers", "rating": 3, "detail": "Bocephus"},
                {"name": "Retainers", "rating": 2, "detail": "Marta"},
            ]
        },
    )
    assert saved.status_code == 200, saved.text
    picks = sorted(
        (t["detail"], t["pick"])
        for pool in saved.json()["pools"]
        if pool["category"] == "backgrounds"
        for t in pool["traits"]
    )
    assert picks == [("Bocephus", 3), ("Marta", 2)]


def test_one_held_without_a_name_stays_the_first_with_its_xp(
    troupe: Troupe, session: Session
) -> None:
    character_id = new_character(troupe, troupe.player)
    character = session.get_one(Character, uuid.UUID(character_id))
    # Bought as one rating before each Retainer had its own: 1 + 2 + 3.
    definition, _ = sheets.find_definition(session, character, "backgrounds", "Retainers")
    session.add(
        CharacterTrait(character_id=character.id, trait_definition_id=definition.id, rating=3)
    )
    session.add(
        XpEntry(
            character_id=character.id,
            kind="purchase",
            amount=-6,
            reason="Retainers 0 → 3",
            entered_by=character.player_id,
            trait_definition_id=definition.id,
            from_rating=0,
            to_rating=3,
            cost_basis={},
        )
    )
    session.flush()

    bought = buy(troupe.player, character_id, "Retainers", "Pike", 2)

    assert bought.status_code == 200, bought.text
    assert bought.json()["cost"] == 3
    assert sorted(xp(troupe.player, character_id)) == [
        ("Retainers 0 → 3", -6),
        ("Retainers: Pike 0 → 2", -3),
    ]
    body = troupe.player.client.get(f"/characters/{character_id}/retainers").json()
    assert body["rating"] == 5
    assert [(r["name"], r["dots"], r["bought"]) for r in body["retainers"]] == [
        ("", 3, True),
        ("Pike", 2, True),
    ]
    # Its dots go on as they were; it can be named.
    assert buy(troupe.player, character_id, "Retainers", "", 4).json()["cost"] == 4
    named = troupe.player.client.put(
        f"/characters/{character_id}/traits/detail",
        json={"category": "backgrounds", "name": "Retainers", "detail": "Bocephus"},
    )
    assert named.status_code == 200, named.text


def test_each_retainer_bought_is_listed_with_what_is_kept_for_it(troupe: Troupe) -> None:
    character_id = with_both(troupe)

    listed = troupe.player.client.get(f"/characters/{character_id}/retainers").json()
    assert listed["rating"] == 4
    assert [(r["name"], r["dots"], r["id"]) for r in listed["retainers"]] == [
        ("Marta, the driver", 3, None),
        ("Pike", 1, None),
    ]
    # The dots are the sheet's, whatever is sent.
    saved = put(troupe.player, character_id, [{**MARTA, "dots": 1}, PIKE])

    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert [(r["name"], r["dots"], r["description"]) for r in body["retainers"]] == [
        ("Marta, the driver", 3, "Drives."),
        ("Pike", 1, ""),
    ]
    assert body["can_edit"] and not body["can_link"]
    # A Retainer not bought on the sheet cannot be added to the list.
    refused = put(troupe.player, character_id, [MARTA, {"name": "Rook", "dots": 2}])
    assert refused.status_code == 409
    assert refused.json()["detail"].startswith("Buy Rook on the sheet first")


def test_what_is_kept_follows_a_rename_before_acceptance(troupe: Troupe) -> None:
    character_id = new_character(troupe, troupe.player)
    buy(troupe.player, character_id, "Retainers", "Marta", 2)
    put(troupe.player, character_id, [{"name": "Marta", "dots": 2, "description": "Drives."}])

    troupe.player.client.put(
        f"/characters/{character_id}/traits/detail",
        json={"category": "backgrounds", "name": "Retainers", "detail": "Marta Voss"},
    )

    body = troupe.player.client.get(f"/characters/{character_id}/retainers").json()
    assert [(r["name"], r["description"]) for r in body["retainers"]] == [("Marta Voss", "Drives.")]


def test_each_retainer_has_a_name(troupe: Troupe) -> None:
    character_id = with_both(troupe)
    for rows in ([{**PIKE, "name": "  "}], [PIKE, PIKE]):
        assert put(troupe.player, character_id, rows).status_code == 422


def test_one_listed_before_stays_until_removed(troupe: Troupe, session: Session) -> None:
    character_id = with_both(troupe)
    # Listed with dots of its own before Retainers were bought one by one.
    session.add(Retainer(character_id=uuid.UUID(character_id), name="Rook", dots=2, position=5))
    session.flush()

    body = troupe.player.client.get(f"/characters/{character_id}/retainers").json()
    rook = body["retainers"][2]
    assert (rook["name"], rook["dots"], rook["bought"]) == ("Rook", 2, False)
    kept = put(troupe.player, character_id, [MARTA, PIKE, {**rook, "dots": 6}])
    assert kept.status_code == 422
    kept = put(troupe.player, character_id, [MARTA, PIKE, {**rook, "description": "Old"}])
    assert kept.status_code == 200, kept.text
    assert put(troupe.player, character_id, [MARTA, PIKE]).json()["retainers"][2:] == []


def patch(person: Person, character_id: str, row: dict[str, Any]) -> Any:
    return person.client.patch(f"/characters/{character_id}/retainers", json=row)


def actions(troupe: Troupe, character_id: str) -> list[str]:
    log = troupe.player.client.get(f"/characters/{character_id}/log").json()
    return [e["action"] for e in log]


def test_each_retainer_is_saved_on_its_own_leaving_the_others(troupe: Troupe) -> None:
    character_id = with_both(troupe)
    put(troupe.player, character_id, [MARTA, PIKE])

    saved = patch(troupe.player, character_id, {**PIKE, "description": "Sly", "dots": 4})

    assert saved.status_code == 200, saved.text
    assert [(r["name"], r["dots"], r["description"]) for r in saved.json()["retainers"]] == [
        ("Marta, the driver", 3, "Drives."),
        ("Pike", 1, "Sly"),
    ]
    # Found by its id too, renamed or not.
    pike = saved.json()["retainers"][1]
    lost = patch(troupe.player, character_id, {**pike, "lost": "killed"}).json()["retainers"]
    assert (lost[0]["lost"], lost[1]["lost"], lost[1]["description"]) == (None, "killed", "Sly")
    assert actions(troupe, character_id).count("retainer.changed") == 1


def test_one_saved_on_its_own_keeps_nothing_for_the_others(troupe: Troupe) -> None:
    character_id = with_both(troupe)

    patch(troupe.player, character_id, MARTA)
    # Sent again without its id, as by a page from before it was kept: the same one.
    body = patch(troupe.player, character_id, {**MARTA, "description": "Drives fast."}).json()

    assert [(r["name"], r["id"] is None) for r in body["retainers"]] == [
        ("Marta, the driver", False),
        ("Pike", True),
    ]
    assert body["retainers"][0]["description"] == "Drives fast."
    assert actions(troupe, character_id).count("retainer.added") == 1
    # Still only one bought on the sheet can be kept.
    refused = patch(troupe.player, character_id, {"name": "Rook", "dots": 2})
    assert refused.status_code == 409
    missing = patch(troupe.player, character_id, {**MARTA, "id": str(uuid.uuid4())})
    assert missing.status_code == 404


def test_one_saved_on_its_own_is_not_held_up_by_another(troupe: Troupe, session: Session) -> None:
    character_id = with_both(troupe)
    # Listed before, with more specialties than its dots allow now.
    session.add(
        Retainer(
            character_id=uuid.UUID(character_id),
            name="Rook",
            dots=1,
            specialties=["Brawl", "Dodge"],
            position=5,
        )
    )
    session.flush()

    saved = patch(troupe.player, character_id, MARTA)

    assert saved.status_code == 200, saved.text
    rook = saved.json()["retainers"][2]
    assert (rook["name"], rook["specialties"]) == ("Rook", ["Brawl", "Dodge"])
    # Its own save is checked.
    assert patch(troupe.player, character_id, rook).status_code == 422
    patch(troupe.player, character_id, PIKE)
    clash = patch(troupe.player, character_id, {**rook, "name": "Pike", "specialties": []})
    assert clash.status_code == 422
    assert clash.json()["detail"] == "Give each Retainer its own name."


def test_a_link_stays_when_another_retainer_is_saved(troupe: Troupe) -> None:
    character_id = with_both(troupe)
    npc_id = make_npc(troupe)
    marta = patch(troupe.player, character_id, MARTA).json()["retainers"][0]

    linked = patch(troupe.storyteller, character_id, {**marta, "npc_id": npc_id})
    assert linked.json()["retainers"][0]["npc_id"] == npc_id
    # The player saves Pike, and Marta's link stays; staff save Pike, and it stays too.
    patch(troupe.player, character_id, PIKE)
    body = patch(troupe.storyteller, character_id, {**PIKE, "description": "x"}).json()

    assert body["retainers"][0]["npc_id"] == npc_id
    assert body["retainers"][1]["description"] == "x"


def test_a_retainer_from_a_merit_is_added_and_removed_on_its_own(troupe: Troupe) -> None:
    character_id = with_both(troupe)
    put(troupe.player, character_id, [MARTA, PIKE])
    hound = {"name": "Second hound", "dots": 3, "from_merit": "Master of the Hounds"}
    assert patch(troupe.player, character_id, hound).status_code == 409
    give_merit(troupe, character_id, "Master of the Hounds", 2)

    added = patch(troupe.player, character_id, hound).json()["retainers"]
    assert [(r["name"], r["description"]) for r in added] == [
        ("Marta, the driver", "Drives."),
        ("Pike", ""),
        ("Second hound", ""),
    ]
    removed = troupe.player.client.delete(f"/characters/{character_id}/retainers/{added[2]['id']}")

    assert removed.status_code == 200, removed.text
    assert [r["name"] for r in removed.json()["retainers"]] == ["Marta, the driver", "Pike"]
    assert actions(troupe, character_id).count("retainer.removed") == 1
    gone = troupe.player.client.delete(f"/characters/{character_id}/retainers/{added[2]['id']}")
    assert gone.status_code == 404
    stranger = troupe.stranger.client.delete(
        f"/characters/{character_id}/retainers/{added[0]['id']}"
    )
    assert stranger.status_code == 404


def give_merit(troupe: Troupe, character_id: str, name: str, rating: int) -> None:
    gave = troupe.storyteller.client.post(
        f"/characters/{character_id}/give",
        json={
            "category": "merits",
            "name": name,
            "rating": rating,
            "free": True,
            "despite": True,
            "reason": "test",
        },
    )
    assert gave.status_code == 200, gave.text


def test_a_retainer_from_a_merit_is_not_part_of_the_background(troupe: Troupe) -> None:
    character_id = with_both(troupe)
    # Master of the Hounds' second hellhound, added by hand: no rule says its dots.
    hound = {"name": "Second hound", "dots": 3, "from_merit": "Master of the Hounds"}
    # Only a merit the character has.
    assert put(troupe.player, character_id, [hound]).status_code == 409
    give_merit(troupe, character_id, "Master of the Hounds", 2)

    body = put(troupe.player, character_id, [MARTA, PIKE, hound]).json()

    assert body["rating"] == 4
    assert [(r["name"], r["dots"], r["bought"]) for r in body["retainers"]][2:] == [
        ("Second hound", 3, False)
    ]
    assert body["retainers"][2]["from_merit"] == "Master of the Hounds"
    assert not body["retainers"][2]["given"]
    # A merit's Retainer can go above 5.
    assert put(troupe.player, character_id, [{**hound, "dots": 7}]).status_code == 200


def test_a_merit_that_gives_a_retainer_lists_it_at_once_at_its_dots(troupe: Troupe) -> None:
    character_id = accepted(troupe)
    give_merit(troupe, character_id, "Ardent Companion", 3)

    body = troupe.player.client.get(f"/characters/{character_id}/retainers").json()

    [companion] = body["retainers"]
    assert (companion["id"], companion["name"], companion["dots"], companion["bought"]) == (
        None,
        "",
        7,
        False,
    )
    assert (companion["given"], companion["kind"], companion["from_merit"]) == (
        True,
        "Ghouled animal",
        "Ardent Companion",
    )
    assert (companion["ghoul"], companion["blood"], companion["health"]) == (True, 5, 7)
    assert companion["tracker"] == "retainer:from:Ardent Companion"
    assert body["rating"] == 0
    reference = troupe.player.client.get(f"/characters/{character_id}/play/reference").json()
    assert [(r["dots"], r["kind"]) for r in reference["retainers"]] == [(7, "Ghouled animal")]

    # Named, it keeps the merit's dots and stays a ghoul, whatever is sent.
    rex = {"name": "Rex", "dots": 2, "from_merit": "Ardent Companion", "ghoul": False}
    saved = put(troupe.player, character_id, [rex])
    assert saved.status_code == 200, saved.text
    [named] = saved.json()["retainers"]
    assert (named["name"], named["dots"], named["ghoul"], named["given"]) == ("Rex", 7, True, True)
    # An animal, as the merit says (#854), whatever is sent.
    assert named["animal"] is True
    assert companion["animal"] is True
    # The merit gives one.
    refused = put(troupe.player, character_id, [rex, {**rex, "name": "Fido"}])
    assert refused.status_code == 409


def test_a_walking_dead_zombie_takes_fortitude_or_obfuscate(troupe: Troupe) -> None:
    character_id = accepted(troupe)
    give_merit(troupe, character_id, "Walking Dead", 2)
    zombie = {"name": "Old Silas", "dots": 5, "from_merit": "Walking Dead"}

    assert (
        put(troupe.player, character_id, [{**zombie, "discipline": "Celerity"}]).status_code == 422
    )
    body = put(troupe.player, character_id, [{**zombie, "discipline": "Fortitude"}]).json()

    [silas] = body["retainers"]
    assert (silas["dots"], silas["ghoul"], silas["discipline"]) == (5, False, "Fortitude")
    assert silas["given_disciplines"] == ["Fortitude", "Obfuscate"]


def test_a_lost_retainer_stays_listed_with_its_date(troupe: Troupe) -> None:
    character_id = with_both(troupe)
    row = {**PIKE, "lost": "killed", "lost_on": "2026-10-20"}

    body = put(troupe.player, character_id, [MARTA, row]).json()

    assert body["retainers"][1]["lost"] == "killed"
    assert body["retainers"][1]["lost_on"] == "2026-10-20"
    assert body["rating"] == 4


def pike_away(troupe: Troupe, character_id: str) -> bool:
    shown = troupe.player.client.get(f"/characters/{character_id}/retainers").json()
    away: bool = shown["retainers"][1]["away"]
    return away


def test_a_retainer_lost_without_a_day_is_lost_on_the_home_troupes(
    troupe: Troupe, session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Lost at 11 pm on 31 October, a Retainer is lost on the 31st in a New York troupe
    (#1226), and on 1 November with no zone, in UTC. Its games' days, and today, are on
    the same clock, so its dot is back the same day after: a game ending at 10 pm on 14
    November there, and a fortnight on."""
    character_id = with_both(troupe)
    put(troupe.player, character_id, [MARTA, PIKE])
    session.add(
        ScheduledGame(
            troupe_id=uuid.UUID(troupe.id),
            starts_at=datetime(2026, 11, 14, 22, tzinfo=UTC),
            ends_at=datetime(2026, 11, 15, 3, tzinfo=UTC),
        )
    )
    session.flush()
    monkeypatch.setattr(troupe_zones, "now", lambda: LATE_ON_THE_31ST)

    def lose() -> dict[str, Any]:
        response = patch(troupe.player, character_id, {**PIKE, "lost": "killed"})
        assert response.status_code == 200, response.text
        return response.json()["retainers"][1]

    pike = lose()
    assert (pike["lost_on"], pike["back_from"], pike["back_on"]) == (
        "2026-11-01",
        "2026-11-15",
        "2026-11-16",
    )
    assert patch(troupe.player, character_id, PIKE).status_code == 200

    in_new_york(troupe)
    pike = lose()
    assert (pike["lost_on"], pike["back_from"], pike["back_on"]) == (
        "2026-10-31",
        "2026-11-14",
        "2026-11-15",
    )
    # 11:30 pm on 14 November there: away until the 15th begins there.
    monkeypatch.setattr(troupe_zones, "now", lambda: datetime(2026, 11, 15, 4, 30, tzinfo=UTC))
    assert pike_away(troupe, character_id) is True
    monkeypatch.setattr(troupe_zones, "now", lambda: datetime(2026, 11, 15, 5, 30, tzinfo=UTC))
    assert pike_away(troupe, character_id) is False


def test_only_staff_link_a_retainer_to_an_npc(troupe: Troupe) -> None:
    character_id = with_both(troupe)
    npc_id = make_npc(troupe)
    listed = put(troupe.player, character_id, [MARTA]).json()["retainers"][0]

    # The player's attempt to link is ignored.
    body = put(troupe.player, character_id, [{**listed, "npc_id": npc_id}]).json()
    assert body["retainers"][0]["npc_id"] is None

    body = put(troupe.storyteller, character_id, [{**listed, "npc_id": npc_id}]).json()
    assert body["can_link"]
    assert body["retainers"][0]["npc_id"] == npc_id
    assert body["retainers"][0]["npc_name"] == "Marta"
    # The player edits on, and the link stays; they cannot see the NPC.
    body = put(troupe.player, character_id, [{**listed, "npc_id": None, "description": "x"}]).json()
    assert body["retainers"][0]["description"] == "x"
    assert body["retainers"][0]["npc_id"] is None
    again = troupe.storyteller.client.get(f"/characters/{character_id}/retainers").json()
    assert again["retainers"][0]["npc_id"] == npc_id


def test_a_retainer_can_be_linked_to_a_stock_npc(troupe: Troupe) -> None:
    # The book builds Retainers as Stock NPCs (p. 104).
    character_id = with_both(troupe)
    response = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/npcs",
        json={"name": "Marta", "npc_kind": "mortal", "npc_form": "stock", "stock": {"rating": 3}},
    )
    assert response.status_code == 201, response.text
    npc_id = response.json()["id"]
    listed = put(troupe.player, character_id, [MARTA]).json()["retainers"][0]

    body = put(troupe.storyteller, character_id, [{**listed, "npc_id": npc_id}]).json()

    assert (body["retainers"][0]["npc_id"], body["retainers"][0]["npc_name"]) == (npc_id, "Marta")


def test_a_link_must_be_an_npc_of_the_home_troupe(troupe: Troupe) -> None:
    character_id = with_both(troupe)
    other = new_character(troupe, troupe.player, "Beatrice")
    listed = put(troupe.player, character_id, [MARTA]).json()["retainers"][0]

    refused = put(troupe.storyteller, character_id, [{**listed, "npc_id": other}])

    assert refused.status_code == 409


def test_others_cannot_change_or_see_the_list(troupe: Troupe) -> None:
    character_id = with_both(troupe)
    assert put(troupe.stranger, character_id, [PIKE]).status_code == 404
    assert put(troupe.narrator, character_id, [PIKE]).status_code == 404
    assert put(troupe.assistant, character_id, [PIKE]).status_code == 200


def test_changes_are_on_the_characters_log(troupe: Troupe) -> None:
    character_id = with_both(troupe)
    listed = put(troupe.player, character_id, [MARTA, PIKE]).json()["retainers"]
    put(troupe.player, character_id, [{**listed[0], "description": "x", "lost": "released"}])

    log = troupe.player.client.get(f"/characters/{character_id}/log").json()
    actions = [e["action"] for e in log]

    assert actions.count("retainer.added") == 2
    assert "retainer.changed" in actions
    assert "retainer.lost" in actions
    assert "retainer.removed" in actions


def test_the_printed_sheet_and_play_reference_list_them(troupe: Troupe) -> None:
    character_id = with_both(troupe)
    put(troupe.player, character_id, [MARTA, PIKE])

    printed = troupe.player.client.get(f"/characters/{character_id}/print").json()
    reference = troupe.player.client.get(f"/characters/{character_id}/play/reference").json()

    assert [r["name"] for r in printed["retainers"]] == ["Marta, the driver", "Pike"]
    assert [r["dots"] for r in reference["retainers"]] == [3, 1]


def nosferatu_with_bocephus(troupe: Troupe) -> str:
    """A Nosferatu with Bocephus, a four-dot Retainer (the book's own, p. 105)."""
    character_id = new_character(troupe, troupe.player, clan="Nosferatu")
    assert buy(troupe.player, character_id, "Retainers", "Bocephus", 4).status_code == 200
    return character_id


BOCEPHUS = {
    "name": "Bocephus",
    "dots": 4,
    "ghoul": True,
    "specialties": ["Brawl", "Stealth", "Dodge"],
    "discipline": "Obfuscate",
}


def test_each_retainer_has_its_own_pool_specialties_and_powers(troupe: Troupe) -> None:
    character_id = nosferatu_with_bocephus(troupe)

    saved = put(troupe.player, character_id, [BOCEPHUS])

    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert "Obfuscate" in body["disciplines"] and "Brawl" in body["skills"]
    bocephus = body["retainers"][0]
    assert (bocephus["pool"], bocephus["health"], bocephus["blood"]) == (8, 4, 5)
    assert bocephus["specialties"] == ["Brawl", "Stealth", "Dodge"]
    assert [p["level"] for p in bocephus["powers"]] == [1, 2, 3, 4]
    assert bocephus["tracker"] == "retainer:Bocephus"


def test_a_retainers_specialties_are_one_a_dot_and_a_discipline_only_for_a_ghoul(
    troupe: Troupe,
) -> None:
    character_id = nosferatu_with_bocephus(troupe)
    for wrong in (
        {"specialties": ["Brawl", "Stealth", "Dodge", "Melee"]},
        {"specialties": ["Brawl", "Brawl"]},
        {"specialties": ["Juggling"]},
        {"discipline": "Dominate"},
    ):
        refused = put(troupe.player, character_id, [{**BOCEPHUS, **wrong}])
        assert refused.status_code == 422, wrong

    # Not a ghoul: no discipline, no Blood.
    body = put(troupe.player, character_id, [{**BOCEPHUS, "ghoul": False}]).json()
    assert (body["retainers"][0]["discipline"], body["retainers"][0]["blood"]) == ("", 0)


def test_a_retainers_health_and_blood_are_tapped_at_a_game(troupe: Troupe) -> None:
    character_id = nosferatu_with_bocephus(troupe)
    put(troupe.player, character_id, [BOCEPHUS])
    taps = [
        {
            "id": str(uuid.uuid4()),
            "happened_at": f"2026-10-24T20:0{n}:00+00:00",
            "kind": "change",
            "tracker": f"retainer:Bocephus/{what}",
            "amount": -1,
        }
        for n, what in enumerate(("health", "blood", "blood"))
    ]

    response = troupe.player.client.post(
        f"/characters/{character_id}/play/taps", json={"taps": taps}
    )

    assert response.status_code == 200, response.text
    state = response.json()
    [tracked] = state["retainers"]
    assert tracked["name"] == "Bocephus"
    assert (tracked["health"]["value"], tracked["health"]["most"]) == (3, 4)
    assert (tracked["blood"]["value"], tracked["blood"]["most"]) == (3, 5)
    assert "Bocephus: Blood 4 → 3" in [e["text"] for e in state["log"]]


def played(person: Person, character_id: str, *taps: dict[str, Any]) -> dict[str, Any]:
    """The Play View, after these taps."""
    path = f"/characters/{character_id}/play"
    response = (
        person.client.post(f"{path}/taps", json={"taps": taps}) if taps else person.client.get(path)
    )
    assert response.status_code == 200, response.text
    return response.json()


def retainer_tap(tracker: str, amount: int, minute: int) -> dict[str, Any]:
    return {
        "id": str(uuid.uuid4()),
        "happened_at": f"2026-10-24T20:{minute:02}:00+00:00",
        "kind": "change",
        "tracker": tracker,
        "amount": amount,
    }


def undo(tap: dict[str, Any], minute: int) -> dict[str, Any]:
    at = f"2026-10-24T20:{minute:02}:00+00:00"
    return {"id": str(uuid.uuid4()), "happened_at": at, "kind": "undo", "undoes": tap["id"]}


def pools(state: dict[str, Any]) -> list[tuple[str, int, int]]:
    return [(r["name"], r["health"]["value"], r["blood"]["value"]) for r in state["retainers"]]


REX = {"name": "Rex", "dots": 7, "from_merit": "Ardent Companion"}
# What a merit's Retainer is tapped under until it is saved.
UNSAVED = "retainer:from:Ardent Companion"


def test_taps_on_a_merits_retainer_count_after_the_player_names_it_mid_game(
    troupe: Troupe,
) -> None:
    """Issue #1585: naming it saves it, and what it is tapped under changes."""
    character_id = accepted(troupe)
    give_merit(troupe, character_id, "Ardent Companion", 3)
    hurt, fed = retainer_tap(f"{UNSAVED}/health", -2, 0), retainer_tap(f"{UNSAVED}/blood", -1, 1)
    assert pools(played(troupe.player, character_id, hurt, fed)) == [("Ghouled animal", 5, 4)]

    assert patch(troupe.player, character_id, REX).status_code == 200

    state = played(troupe.player, character_id)
    assert pools(state) == [("Rex", 5, 4)]
    [rex] = state["retainers"]
    assert rex["key"] != UNSAVED
    assert rex["was"] == [UNSAVED]
    # The log calls it by its name, and says what each tap changed.
    assert [e["text"] for e in state["log"]] == ["Rex: Blood 5 → 4", "Rex: health 7 → 5"]

    # A tap under the new name goes on from there, as does one made under the old name
    # on a phone with no signal, and sent only now.
    late = retainer_tap(f"{UNSAVED}/health", -1, 2)
    state = played(troupe.player, character_id, retainer_tap(f"{rex['key']}/health", -1, 3), late)
    assert pools(state) == [("Rex", 3, 4)]
    assert [e["text"] for e in state["log"]][:2] == ["Rex: health 4 → 3", "Rex: health 5 → 4"]

    # Undo takes back a tap made under either.
    state = played(troupe.player, character_id, undo(hurt, 4), undo(late, 5))
    assert pools(state) == [("Rex", 6, 4)]
    assert [e["text"] for e in state["log"]][:2] == [
        "Undid: Rex: health 5 → 4",
        "Undid: Rex: health 7 → 5",
    ]


def name_retainer(person: Person, character_id: str, name: str) -> None:
    response = person.client.put(
        f"/characters/{character_id}/traits/detail",
        json={"category": "backgrounds", "name": "Retainers", "detail": name},
    )
    assert response.status_code == 200, response.text


def healths(state: dict[str, Any]) -> list[tuple[str, int]]:
    return [(r["name"], r["health"]["value"]) for r in state["retainers"]]


def remove_retainer(person: Person, character_id: str, name: str) -> None:
    path = f"/characters/{character_id}/retainers"
    [row] = [r["id"] for r in person.client.get(path).json()["retainers"] if r["name"] == name]
    response = person.client.delete(f"{path}/{row}")
    assert response.status_code == 200, response.text


def test_taps_on_a_bought_retainer_with_no_name_count_after_it_is_named_mid_game(
    troupe: Troupe, session: Session
) -> None:
    """Issue #1592: one bought is tapped under its name, so naming it changes that."""
    character_id = accepted(troupe)
    give_retainers(troupe, character_id, 1, "Pike")
    character = session.get_one(Character, uuid.UUID(character_id))
    definition, _ = sheets.find_definition(session, character, "backgrounds", "Retainers")
    # Bought before each Retainer was bought by name.
    session.add(
        CharacterTrait(character_id=character.id, trait_definition_id=definition.id, rating=3)
    )
    session.flush()
    hurt = retainer_tap("retainer:/health", -2, 0)
    pike = retainer_tap("retainer:Pike/health", -1, 1)
    assert healths(played(troupe.player, character_id, hurt, pike)) == [("", 1), ("Pike", 0)]

    name_retainer(troupe.player, character_id, "Bocephus")

    state = played(troupe.player, character_id)
    assert healths(state) == [("Bocephus", 1), ("Pike", 0)]
    assert [e["text"] for e in state["log"]] == ["Pike: health 1 → 0", "Bocephus: health 3 → 1"]
    # One made under the old name with no signal counts when it is sent, and so does Undo.
    late = retainer_tap("retainer:/health", -1, 2)
    state = played(troupe.player, character_id, late)
    assert healths(state) == [("Bocephus", 0), ("Pike", 0)]
    assert state["log"][0]["text"] == "Bocephus: health 1 → 0"
    state = played(troupe.player, character_id, undo(hurt, 3))
    assert healths(state) == [("Bocephus", 2), ("Pike", 0)]
    assert state["log"][0]["text"] == "Undid: Bocephus: health 3 → 1"


def test_taps_on_a_bought_retainer_follow_each_new_name(troupe: Troupe) -> None:
    """Before acceptance its player can rename one as often as they like."""
    character_id = new_character(troupe, troupe.player)
    buy(troupe.player, character_id, "Retainers", "Marta", 3)
    played(troupe.player, character_id, retainer_tap("retainer:Marta/health", -1, 0))

    for name in ("Marta Voss", "Madame Voss"):
        name_retainer(troupe.player, character_id, name)
    state = played(troupe.player, character_id, retainer_tap("retainer:Marta Voss/health", -1, 1))
    assert healths(state) == [("Madame Voss", 1)]

    # Back to a name it had: nothing is counted twice or lost.
    name_retainer(troupe.player, character_id, "Marta")
    assert healths(played(troupe.player, character_id)) == [("Marta", 1)]


def test_taps_on_a_merits_retainer_count_after_it_is_removed_mid_game(troupe: Troupe) -> None:
    """Issue #1592: the merit still gives it, so it is listed again with no name, as
    hurt as it was."""
    character_id = accepted(troupe)
    give_merit(troupe, character_id, "Ardent Companion", 3)
    first = retainer_tap(f"{UNSAVED}/health", -1, 0)
    played(troupe.player, character_id, first)
    patch(troupe.player, character_id, REX)
    [rex] = played(troupe.player, character_id)["retainers"]
    second = retainer_tap(f"{rex['key']}/health", -2, 1)
    assert pools(played(troupe.player, character_id, second)) == [("Rex", 4, 5)]

    remove_retainer(troupe.player, character_id, "Rex")

    state = played(troupe.player, character_id)
    assert pools(state) == [("Ghouled animal", 4, 5)]
    assert state["retainers"][0]["key"] == UNSAVED
    assert [e["text"] for e in state["log"]] == [
        "Ghouled animal: health 6 → 4",
        "Ghouled animal: health 7 → 6",
    ]

    # Named again, it is still the merit's one Retainer, and Undo works on every tap.
    patch(troupe.player, character_id, {**REX, "name": "Fido"})
    late = retainer_tap(f"{rex['key']}/health", -1, 2)
    assert pools(played(troupe.player, character_id, late)) == [("Fido", 3, 5)]
    state = played(troupe.player, character_id, undo(second, 3))
    assert pools(state) == [("Fido", 5, 5)]
    assert state["log"][0]["text"] == "Undid: Fido: health 6 → 4"


def test_the_log_still_names_a_retainer_removed_for_good_mid_game(troupe: Troupe) -> None:
    """One added by hand from a merit whose rules give none is gone once removed."""
    character_id = accepted(troupe)
    give_merit(troupe, character_id, "Master of the Hounds", 2)
    hound = {"name": "Second hound", "dots": 3, "from_merit": "Master of the Hounds"}
    patch(troupe.player, character_id, hound)
    [kept] = played(troupe.player, character_id)["retainers"]
    hurt = retainer_tap(f"{kept['key']}/health", -1, 0)
    played(troupe.player, character_id, hurt)

    remove_retainer(troupe.player, character_id, "Second hound")

    state = played(troupe.player, character_id)
    assert state["retainers"] == []
    assert [e["text"] for e in state["log"]] == ["Second hound: health 3 → 2"]
    # Later taps leave it nothing to change, and the log says so by its name.
    state = played(troupe.player, character_id, retainer_tap("blood", -1, 1), undo(hurt, 2))
    assert state["log"][0]["text"].startswith("Undid: Second hound: health")
    assert state["log"][2]["text"].startswith("Second hound: health")


def test_the_log_still_names_a_retainer_whose_merit_goes_mid_game(
    troupe: Troupe, session: Session
) -> None:
    character_id = accepted(troupe)
    give_merit(troupe, character_id, "Ardent Companion", 3)
    played(troupe.player, character_id, retainer_tap(f"{UNSAVED}/health", -1, 0))

    merit = select(TraitDefinition.id).where(TraitDefinition.name == "Ardent Companion")
    session.delete(
        session.scalars(
            select(CharacterTrait).where(
                CharacterTrait.character_id == uuid.UUID(character_id),
                CharacterTrait.trait_definition_id.in_(merit),
            )
        ).one()
    )
    session.flush()
    session.expire_all()

    state = played(troupe.player, character_id)
    assert state["retainers"] == []
    assert [e["text"] for e in state["log"]] == ["Retainer from Ardent Companion: health 7 → 6"]


def test_two_retainers_from_one_merit_keep_their_own_taps(troupe: Troupe, session: Session) -> None:
    """No merit gives two yet, and one that gives a Retainer is taken only once, so
    the second is put on the sheet directly."""
    character_id = accepted(troupe)
    give_merit(troupe, character_id, "Ardent Companion", 3)
    held = session.scalars(
        select(CharacterTrait).where(
            CharacterTrait.character_id == uuid.UUID(character_id),
            CharacterTrait.rating == 3,
            CharacterTrait.trait_definition_id.in_(
                select(TraitDefinition.id).where(TraitDefinition.name == "Ardent Companion")
            ),
        )
    ).one()
    session.add(
        CharacterTrait(
            character_id=held.character_id,
            trait_definition_id=held.trait_definition_id,
            detail="A second",
            rating=3,
        )
    )
    session.flush()
    session.expire_all()

    first, second = (r["key"] for r in played(troupe.player, character_id)["retainers"])
    assert first != second
    state = played(
        troupe.player,
        character_id,
        retainer_tap(f"{first}/health", -1, 0),
        retainer_tap(f"{second}/health", -3, 1),
    )
    assert [health for _, health, _ in pools(state)] == [6, 4]

    # The first is saved, then the second: each keeps what it was tapped.
    assert patch(troupe.player, character_id, REX).status_code == 200
    state = played(troupe.player, character_id)
    assert [(name, health) for name, health, _ in pools(state)] == [
        ("Rex", 6),
        ("Ghouled animal", 4),
    ]
    assert patch(troupe.player, character_id, {**REX, "name": "Fido"}).status_code == 200
    state = played(troupe.player, character_id)
    assert [(name, health) for name, health, _ in pools(state)] == [("Rex", 6), ("Fido", 4)]

    # And with the list put in another order: the older one is still the first.
    rex, fido = session.scalars(select(Retainer).order_by(Retainer.position)).all()
    rex.created_at -= timedelta(minutes=1)
    rex.position, fido.position = 1, 0
    session.flush()
    session.expire_all()
    state = played(troupe.player, character_id)
    assert [(name, health) for name, health, _ in pools(state)] == [("Fido", 4), ("Rex", 6)]


def test_a_retainer_can_be_an_animal_and_the_play_view_says_so(troupe: Troupe) -> None:
    """Issue #854: whether a Retainer is an animal is kept beside whether it is a ghoul,
    and the Play View's Retainers carry it, for Beast's Vigor's animal ghouls."""
    character_id = nosferatu_with_bocephus(troupe)
    saved = put(troupe.player, character_id, [{**BOCEPHUS, "animal": True}])
    assert saved.status_code == 200, saved.text
    assert saved.json()["retainers"][0]["animal"] is True

    state = troupe.player.client.get(f"/characters/{character_id}/play").json()
    assert [(r["name"], r["animal"]) for r in state["retainers"]] == [("Bocephus", True)]

    # Not an animal any more: a change on the character's log.
    body = put(troupe.player, character_id, [{**BOCEPHUS, "animal": False}]).json()
    assert body["retainers"][0]["animal"] is False


def test_each_identity_is_listed_with_its_rating_and_who_accepts_it(troupe: Troupe) -> None:
    character_id = new_character(troupe, troupe.player)
    for name, dots in (("Dr. Ellen Marsh, coroner", 1), ("Father Kell", 4)):
        assert buy(troupe.player, character_id, "Alternate Identity", name, dots).status_code == 200
    url = f"/characters/{character_id}/identities"

    saved = troupe.player.client.put(
        url, json={"identities": [{"name": "Father Kell", "accepted_by": "the Sabbat"}]}
    )

    assert saved.status_code == 200, saved.text
    listed = saved.json()["identities"]
    assert [(i["name"], i["dots"], i["accepted_by"]) for i in listed] == [
        ("Dr. Ellen Marsh, coroner", 1, ""),
        ("Father Kell", 4, "the Sabbat"),
    ]
    assert listed[0]["line"].startswith("Shallow")
    assert listed[1]["line"].startswith("Built to infiltrate another clan or sect")
    refused = troupe.player.client.put(url, json={"identities": [{"name": "Nobody"}]})
    assert refused.status_code == 409
    assert troupe.stranger.client.get(url).status_code == 404
    for path in ("print", "play/reference"):
        found = troupe.player.client.get(f"/characters/{character_id}/{path}").json()
        assert [i["name"] for i in found["identities"]] == [
            "Dr. Ellen Marsh, coroner",
            "Father Kell",
        ]


def test_a_lost_retainer_is_back_after_two_weeks_or_one_game_a_dot_whichever_is_longer() -> None:
    lost = date(2026, 10, 3)
    fortnightly = [date(2026, 10, 3), date(2026, 10, 10), date(2026, 10, 24), date(2026, 11, 21)]

    # Two dots: four weeks, by which time two games have gone by.
    assert retainers.returns(lost, 2, fortnightly) == retainers.Return(
        date(2026, 10, 31), 2, date(2026, 10, 31)
    )
    # Three dots: six weeks are up on 14 November, but the third game is the 21st.
    assert retainers.returns(lost, 3, fortnightly).on == date(2026, 11, 22)
    # Four: the schedule doesn't have a fourth game yet.
    four = retainers.returns(lost, 4, fortnightly)
    assert (four.earliest, four.games, four.on) == (date(2026, 11, 28), 4, None)
    assert four.away(date(2027, 1, 1))
    # One dot with no games scheduled: still out, however long.
    assert retainers.returns(lost, 1, []).away(date(2027, 1, 1))


def test_a_lost_retainer_says_when_its_dots_come_back(troupe: Troupe, session: Session) -> None:
    character_id = with_both(troupe)
    lost_on = date.today() - timedelta(days=7)
    for days in (3, 10):
        ends = datetime.combine(lost_on + timedelta(days=days), time(23), tzinfo=UTC)
        session.add(
            ScheduledGame(
                troupe_id=uuid.UUID(troupe.id), starts_at=ends - timedelta(hours=5), ends_at=ends
            )
        )
    session.flush()

    body = put(
        troupe.player,
        character_id,
        [{**MARTA, "lost": "killed", "lost_on": lost_on.isoformat()}, PIKE],
    ).json()

    marta, pike = body["retainers"]
    # Three dots: six weeks, and three games, of which two are scheduled.
    assert marta["back_from"] == (lost_on + timedelta(weeks=6)).isoformat()
    assert (marta["back_games"], marta["back_on"], marta["away"]) == (3, None, True)
    assert (pike["back_on"], pike["away"]) == (None, False)
