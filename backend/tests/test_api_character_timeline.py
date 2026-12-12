"""A character's timeline (#1358): its log back to its creation a page at a time,
grouped by the games it went to, narrowed to kinds of change."""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import update
from sqlalchemy.orm import Session

from horatio.models import AuditEvent, Character, GameAttendance, ScheduledGame
from horatio.models import Troupe as TroupeRow
from tests.api_helpers import Person, Troupe, new_character

START = datetime(2025, 1, 1, 19, tzinfo=UTC)


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def event(
    session: Session,
    character_id: str,
    action: str,
    at: datetime,
    troupe_id: str | None = None,
    **data: Any,
) -> str:
    row = AuditEvent(
        character_id=uuid.UUID(character_id),
        troupe_id=uuid.UUID(troupe_id) if troupe_id else None,
        action=action,
        level="notice",
        data={"character_name": "Agnes", **data},
        created_at=at,
    )
    session.add(row)
    session.commit()
    return str(row.id)


def game(
    session: Session, troupe_id: str, character_id: str, starts: datetime, kind: str = "attended"
) -> str:
    """A game in the troupe, from `starts`, that the character came to (or missed,
    as an absentee)."""
    row = ScheduledGame(
        troupe_id=uuid.UUID(troupe_id), starts_at=starts, ends_at=starts + timedelta(hours=4)
    )
    session.add(row)
    session.flush()
    character = session.get_one(Character, uuid.UUID(character_id))
    assert character.player_id is not None
    session.add(
        GameAttendance(
            game_id=row.id,
            character_id=character.id,
            checked_in_by=character.player_id,
            kind=kind,
            created_at=starts + timedelta(hours=1),
        )
    )
    session.commit()
    return str(row.id)


def timeline(person: Person, character_id: str, **params: Any) -> dict[str, Any]:
    response = person.client.get(f"/characters/{character_id}/timeline", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def actions(page: dict[str, Any]) -> list[str]:
    return [e["action"] for e in page["entries"]]


def test_it_pages_back_to_the_creation_without_repeating_or_skipping(troupe: Troupe) -> None:
    character_id = new_character(troupe, troupe.player)
    # Seven changes long ago, three of them at the same moment.
    for i, at in enumerate([0, 1, 2, 2, 2, 3, 4]):
        event(troupe.session, character_id, f"test.step_{i}", START + timedelta(days=at))
    everything = timeline(troupe.player, character_id, limit=500)
    assert everything["next"] is None

    seen: list[str] = []
    page = timeline(troupe.player, character_id, limit=3)
    while True:
        assert len(page["entries"]) <= 3
        seen += [e["id"] for e in page["entries"]]
        if page["next"] is None:
            break
        page = timeline(troupe.player, character_id, limit=3, before=page["next"])
    assert seen == [e["id"] for e in everything["entries"]]
    # Back to the beginning: the oldest is the first of the steps.
    assert everything["entries"][-1]["action"] == "test.step_0"


def test_changes_sit_under_the_game_they_came_after(troupe: Troupe) -> None:
    character_id = new_character(troupe, troupe.player)
    troupe.player.client.post(f"/characters/{character_id}/troupes", json={"troupe_id": troupe.id})
    s = troupe.session
    first = game(s, troupe.id, character_id, START + timedelta(days=10))
    missed = game(s, troupe.id, character_id, START + timedelta(days=20), kind="absentee")
    second = game(s, troupe.id, character_id, START + timedelta(days=30))
    event(s, character_id, "test.before", START)
    # Checked in an hour after it started; a change at the door counts with the game.
    event(s, character_id, "test.at_first", START + timedelta(days=10, minutes=30))
    event(s, character_id, "test.after_missed", START + timedelta(days=21))
    event(s, character_id, "test.at_second", START + timedelta(days=30, hours=2))

    page = timeline(troupe.player, character_id)
    assert [g["id"] for g in page["games"]] == [second, first]
    assert missed not in {g["id"] for g in page["games"]}
    under = {e["action"]: e["game_id"] for e in page["entries"] if e["action"].startswith("test.")}
    assert under == {
        "test.at_second": second,
        "test.after_missed": first,
        "test.at_first": first,
        "test.before": None,
    }
    assert page["games"][0]["troupe_name"] == "Lords of the Night"

    # A jump to the first game starts at its last change, and a jump to a month
    # at the month's end.
    jumped = timeline(troupe.player, character_id, game=first)
    assert actions(jumped) == ["test.after_missed", "test.at_first", "test.before"]
    month = timeline(troupe.player, character_id, until=(START + timedelta(days=15)).isoformat())
    assert actions(month) == ["test.at_first", "test.before"]


def test_it_narrows_to_kinds_of_change(troupe: Troupe) -> None:
    character_id = new_character(troupe, troupe.player)
    s = troupe.session
    for action in ("xp.award", "equipment.given", "title.given", "character.pronouns"):
        event(s, character_id, action, START, amount=1, reason="r", name="n")

    def only(*kinds: str) -> set[str]:
        page = timeline(troupe.player, character_id, kind=list(kinds), limit=500)
        return {a for a in actions(page) if a in {"xp.award", "equipment.given", "title.given"}}

    assert only("xp") == {"xp.award"}
    assert only("equipment", "status") == {"equipment.given", "title.given"}
    assert "character.pronouns" in actions(timeline(troupe.player, character_id, kind="other"))
    assert "character.pronouns" not in actions(timeline(troupe.player, character_id, kind="xp"))
    # A purchase spends XP and changes the sheet: it is of both.
    troupe.player.client.put(
        f"/characters/{character_id}/traits",
        json={"category": "skills", "name": "Brawl", "rating": 1},
    )
    assert "sheet.purchase" in actions(timeline(troupe.player, character_id, kind="xp"))
    assert "sheet.purchase" in actions(timeline(troupe.player, character_id, kind="sheet"))
    kinds = timeline(troupe.player, character_id)["kinds"]
    assert kinds[0] == {"key": "xp", "label": "XP"}
    assert kinds[-1] == {"key": "other", "label": "Other"}
    unknown = troupe.player.client.get(
        f"/characters/{character_id}/timeline", params={"kind": "gossip"}
    )
    assert unknown.status_code == 422


def test_a_trait_change_shows_before_and_after(troupe: Troupe) -> None:
    character_id = new_character(troupe, troupe.player)
    for rating in (2, 3, 1):
        troupe.player.client.put(
            f"/characters/{character_id}/traits",
            json={"category": "skills", "name": "Brawl", "rating": rating},
        )
    changes = [e["change"] for e in timeline(troupe.player, character_id)["entries"][:3]]
    assert changes == [
        {"name": "Brawl", "before": "3", "after": "1", "xp": -5},
        {"name": "Brawl", "before": "2", "after": "3", "xp": 3},
        {"name": "Brawl", "before": "0", "after": "2", "xp": 3},
    ]


def test_it_shows_no_one_more_than_the_log_does(troupe: Troupe) -> None:
    character_id = new_character(troupe, troupe.player)
    troupe.player.client.post(f"/characters/{character_id}/troupes", json={"troupe_id": troupe.id})
    other = troupe.custodian.client.post(
        "/troupes", json={"name": "Elsewhere", "lead_handle": troupe.stranger.handle}
    ).json()["id"]
    troupe.player.client.post(f"/characters/{character_id}/troupes", json={"troupe_id": other})
    s = troupe.session
    here = game(s, troupe.id, character_id, START + timedelta(days=10))
    there = game(s, other, character_id, START + timedelta(days=20))
    event(s, character_id, "character.copied_as_npc", START, troupe.id, npc_name="Agnes (NPC)")
    event(s, character_id, "test.there", START + timedelta(days=21), other)

    def seen(person: Person) -> tuple[list[str], list[str]]:
        page = timeline(person, character_id, limit=500)
        return [g["id"] for g in page["games"]], actions(page)

    games, player_sees = seen(troupe.player)
    assert games == [there, here]
    assert "character.copied_as_npc" not in player_sees
    # Staff of the troupe see its game, and none of the other troupe's.
    games, staff_see = seen(troupe.assistant)
    assert games == [here]
    assert "character.copied_as_npc" in staff_see
    assert "test.there" not in staff_see
    assert sorted(seen(troupe.custodian)[0]) == sorted([here, there])
    # Each sees what their log shows them, no more.
    for person in (troupe.player, troupe.assistant, troupe.stranger, troupe.custodian):
        log = person.client.get(f"/characters/{character_id}/log", params={"limit": 500}).json()
        assert [e["id"] for e in log] == [
            e["id"] for e in timeline(person, character_id, limit=500)["entries"]
        ]
    assert troupe.narrator.client.get(f"/characters/{character_id}/timeline").status_code == 404


def test_no_log_shows_boons_of_a_troupe_whose_ledger_is_off(troupe: Troupe) -> None:
    character_id = new_character(troupe, troupe.player)
    troupe.player.client.post(f"/characters/{character_id}/troupes", json={"troupe_id": troupe.id})
    event(troupe.session, character_id, "boon.talon_given", START, troupe.id)

    def shown() -> bool:
        log = troupe.lead.client.get(f"/characters/{character_id}/log").json()
        return "boon.talon_given" in [e["action"] for e in log]

    assert not shown()
    troupe.session.execute(
        update(TroupeRow).where(TroupeRow.id == uuid.UUID(troupe.id)).values(boons=True)
    )
    troupe.session.commit()
    assert shown()
