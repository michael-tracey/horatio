"""Lasting conditions on a character (issue #1372): set by running staff, ending after
games or months (whichever is longer), on a day, or when staff end it; hidden ones seen
by running staff alone; a flaw for a while, costing no XP; and shown at check-in."""

import uuid
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import lasting_conditions
from horatio.models import Character, CharacterCondition
from horatio.models import Troupe as TroupeRow
from horatio.renames import add_months
from tests.api_helpers import Person, Troupe
from tests.test_api_checkin import check_in, game, night, past_game
from tests.test_api_downtimes import member_character
from tests.test_api_equipment_passing import npc
from tests.test_api_npc_assignments import assigned
from tests.test_api_play import view
from tests.test_api_renames import character_log


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture
def agnes(troupe: Troupe) -> str:
    return member_character(troupe, troupe.player, "Agnes")


def path(character_id: str) -> str:
    return f"/characters/{character_id}/conditions"


def put_on(person: Person, character_id: str, **body: Any) -> Any:
    return person.client.post(path(character_id), json=body)


def added(person: Person, character_id: str, **body: Any) -> dict[str, Any]:
    response = put_on(person, character_id, **body)
    assert response.status_code == 200, response.text
    found: dict[str, Any] = response.json()
    return found


def seen(person: Person, character_id: str) -> dict[str, Any]:
    response = person.client.get(path(character_id))
    assert response.status_code == 200, response.text
    found: dict[str, Any] = response.json()
    return found


def names(person: Person, character_id: str) -> list[str]:
    return [c["name"] for c in seen(person, character_id)["conditions"]]


def row(session: Session, character_id: str, name: str) -> CharacterCondition:
    return next(
        r
        for r in session.query(CharacterCondition).filter(
            CharacterCondition.character_id == uuid.UUID(character_id)
        )
        if r.name == name
    )


def set_back(session: Session, found: CharacterCondition, days: int) -> None:
    """Set `days` ago, so games since then count."""
    found.created_at = datetime.now(UTC) - timedelta(days=days)
    found.began_on = found.began_on - timedelta(days=days)
    session.flush()


VOID = {
    "name": "Fear the Void Below",
    "preset": "fear_the_void_below",
    "source": "Daimoinon: Fear the Void Below",
    "page": "p. 127",
    "ends": "clock",
    "games": 2,
    "months": 1,
}


# --- who sets them ------------------------------------------------------------------------


def test_running_staff_put_a_condition_on_a_character(troupe: Troupe, agnes: str) -> None:
    found = added(troupe.assistant, agnes, **VOID, source_by="Prince Vallois")
    assert found["can_manage"] is True
    assert "fear_the_void_below" in [p["key"] for p in found["presets"]]
    assert "Death Sight" in found["flaws"]
    [void] = found["conditions"]
    assert void["lasts"] == "2 games or 1 month, whichever is longer"
    assert void["standing"].startswith("Ends after 2 more games, and not before ")
    assert void["games_left"] == 2
    assert void["source_by"] == "Prince Vallois"
    assert void["added_by"] == "assistant"
    assert not void["over"]

    log = troupe.storyteller.client.get(f"/troupes/{troupe.id}/log").json()
    assert (
        "assistant put the condition Fear the Void Below on Agnes (player), lasting 2 games or 1"
        " month, whichever is longer." in [e["message"] for e in log]
    )


def test_players_and_narrators_cannot(troupe: Troupe, agnes: str) -> None:
    assert put_on(troupe.player, agnes, **VOID).status_code == 403
    # A narrator never sees a member's sheet at all.
    assert put_on(troupe.narrator, agnes, **VOID).status_code == 404
    assert troupe.narrator.client.get(path(agnes)).status_code == 404
    assert put_on(troupe.stranger, agnes, **VOID).status_code == 404
    mine = seen(troupe.player, agnes)
    assert mine["can_manage"] is False
    assert mine["presets"] == [] and mine["flaws"] == []


def test_a_condition_is_checked(troupe: Troupe, agnes: str) -> None:
    assert put_on(troupe.storyteller, agnes, name="  ").status_code == 422
    assert put_on(troupe.storyteller, agnes, **{**VOID, "preset": "nothing"}).status_code == 422
    assert put_on(troupe.storyteller, agnes, name="X", ends="clock").status_code == 422
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    assert (
        put_on(troupe.storyteller, agnes, name="X", ends="date", ends_on=yesterday).status_code
        == 422
    )
    refused = put_on(troupe.storyteller, agnes, name="X", flaw="Not a flaw")
    assert refused.status_code == 422
    assert "isn't a flaw" in refused.json()["detail"]


# --- how each ends -----------------------------------------------------------------------


def test_the_clock_waits_for_its_games_and_its_months(
    troupe: Troupe, agnes: str, session: Session
) -> None:
    added(troupe.storyteller, agnes, **VOID)
    void = row(session, agnes, "Fear the Void Below")
    set_back(session, void, 10)
    # A game the character came to before it was set doesn't count.
    earlier = past_game(troupe, session, days_ago=12)
    assert check_in(troupe.assistant, troupe, earlier, agnes).status_code == 200
    assert seen(troupe.storyteller, agnes)["conditions"][0]["games_left"] == 2

    for days_ago in (8, 3):
        played = past_game(troupe, session, days_ago=days_ago)
        assert check_in(troupe.assistant, troupe, played, agnes).status_code == 200
    # Two games, but the month isn't up.
    [still] = seen(troupe.storyteller, agnes)["conditions"]
    assert still["games_left"] == 0
    assert still["standing"] == f"Ends not before {add_months(void.began_on, 1):%-d %B %Y}"
    assert lasting_conditions.check_due(session) == 0

    # Once the month is up too, it ends: kept, ended, as the character's history.
    later = datetime.now(UTC) + timedelta(days=31)
    assert lasting_conditions.check_due(session, later) == 1
    [ended] = seen(troupe.storyteller, agnes)["conditions"]
    assert ended["over"] is True and ended["ended_how"] == "clock"
    assert view(troupe.player, agnes)["conditions"] == []
    log = troupe.storyteller.client.get(f"/troupes/{troupe.id}/log").json()
    assert "Agnes (player)'s condition Fear the Void Below ended: it ran its course." in [
        e["message"] for e in log
    ]


def test_the_months_wait_for_the_games(troupe: Troupe, agnes: str, session: Session) -> None:
    added(troupe.storyteller, agnes, **VOID)
    set_back(session, row(session, agnes, "Fear the Void Below"), 40)
    played = past_game(troupe, session, days_ago=3)
    assert check_in(troupe.assistant, troupe, played, agnes).status_code == 200
    [void] = seen(troupe.storyteller, agnes)["conditions"]
    assert void["standing"] == "Ends after 1 more game"
    assert lasting_conditions.check_due(session) == 0


def test_a_day_ends_it(troupe: Troupe, agnes: str, session: Session) -> None:
    day = date.today() + timedelta(days=5)
    found = added(troupe.storyteller, agnes, name="Marked", ends="date", ends_on=day.isoformat())
    assert found["conditions"][0]["lasts"] == f"until {day:%-d %B %Y}"
    assert lasting_conditions.check_due(session) == 0
    assert lasting_conditions.check_due(session, datetime.now(UTC) + timedelta(days=7)) == 1
    assert seen(troupe.storyteller, agnes)["conditions"][0]["ended_how"] == "date"


def test_staff_end_one(troupe: Troupe, agnes: str, session: Session) -> None:
    found = added(troupe.storyteller, agnes, name="Conditioning", preset="conditioning")
    [kept] = found["conditions"]
    assert kept["standing"] == "Until staff end it"
    # It waits for staff, however long.
    assert lasting_conditions.check_due(session, datetime.now(UTC) + timedelta(days=4000)) == 0

    assert troupe.player.client.post(f"{path(agnes)}/{kept['id']}/end").status_code == 403
    ended = troupe.assistant.client.post(f"{path(agnes)}/{kept['id']}/end")
    assert ended.status_code == 200, ended.text
    [over] = ended.json()["conditions"]
    assert over["over"] and over["ended_how"] == "staff"
    again = troupe.assistant.client.post(f"{path(agnes)}/{kept['id']}/end")
    assert again.status_code == 409


# --- hidden -------------------------------------------------------------------------------


def test_a_hidden_condition_is_running_staffs_alone(
    troupe: Troupe, agnes: str, session: Session
) -> None:
    added(troupe.storyteller, agnes, **VOID)
    added(
        troupe.storyteller,
        agnes,
        name="Implanted Mesmerism",
        preset="mesmerism",
        hidden=True,
        ends="clock",
        months=1,
    )
    assert names(troupe.storyteller, agnes) == ["Implanted Mesmerism", "Fear the Void Below"]
    assert seen(troupe.storyteller, agnes)["conditions"][0]["hidden"] is True

    # Its player sees only the shown one: on the sheet, the Play View and the log.
    assert names(troupe.player, agnes) == ["Fear the Void Below"]
    assert [c["name"] for c in view(troupe.player, agnes)["conditions"]] == ["Fear the Void Below"]
    told = character_log(troupe.player, agnes)
    assert any("Fear the Void Below" in m for m in told)
    assert not any("Mesmerism" in m for m in told)
    # Staff see both in the character's log.
    assert any("Mesmerism" in m for m in character_log(troupe.storyteller, agnes))

    # Ending it is hidden from the player as well.
    hidden_id = seen(troupe.storyteller, agnes)["conditions"][0]["id"]
    troupe.storyteller.client.post(f"{path(agnes)}/{hidden_id}/end")
    assert names(troupe.player, agnes) == ["Fear the Void Below"]
    assert not any("Mesmerism" in m for m in character_log(troupe.player, agnes))


def test_a_player_who_is_staff_never_sees_one_on_their_own(
    troupe: Troupe, session: Session
) -> None:
    mine = member_character(troupe, troupe.assistant, "Bertrand")
    added(troupe.storyteller, mine, name="Conditioning", hidden=True)
    assert names(troupe.assistant, mine) == []
    assert put_on(troupe.assistant, mine, name="Anything").status_code == 403


def test_npcs_carry_them_and_whoever_plays_one_sees_only_those_shown(
    troupe: Troupe, session: Session
) -> None:
    prince = npc(troupe, "Prince Vallois")
    added(troupe.storyteller, prince, **VOID)
    added(troupe.storyteller, prince, name="Conditioning", hidden=True)
    assigned(troupe, prince, troupe.narrator)
    assert names(troupe.narrator, prince) == ["Fear the Void Below"]
    assert seen(troupe.narrator, prince)["can_manage"] is False
    assert [c["name"] for c in view(troupe.narrator, prince)["conditions"]] == [
        "Fear the Void Below"
    ]

    # An NPC never checks in, so its troupe's games count.
    set_back(session, row(session, prince, "Fear the Void Below"), 40)
    past_game(troupe, session, days_ago=8)
    past_game(troupe, session, days_ago=3)
    assert lasting_conditions.check_due(session) == 1


# --- a flaw for a while --------------------------------------------------------------------


def test_a_flaw_for_a_while_costs_no_xp(troupe: Troupe, agnes: str) -> None:
    before = troupe.player.client.get(f"/characters/{agnes}/sheet").json()
    found = added(
        troupe.storyteller,
        agnes,
        name="Stained Sight",
        preset="stained_sight",
        flaw="Death Sight",
        ends="clock",
        games=2,
        months=1,
    )
    [sight] = found["conditions"]
    assert sight["flaw"] == "Death Sight"
    assert sight["flaw_page"] == "261"
    after = troupe.player.client.get(f"/characters/{agnes}/sheet").json()
    assert after["xp"] == before["xp"]
    assert "Death Sight" not in [t["name"] for t in after["traits"]]
    assert seen(troupe.player, agnes)["conditions"][0]["flaw"] == "Death Sight"


# --- at check-in ---------------------------------------------------------------------------


def test_staff_see_them_at_check_in(troupe: Troupe, agnes: str, session: Session) -> None:
    added(troupe.storyteller, agnes, **VOID)
    added(troupe.storyteller, agnes, name="Conditioning", hidden=True)
    gone = added(troupe.storyteller, agnes, name="Shaken")["conditions"][0]["id"]
    troupe.storyteller.client.post(f"{path(agnes)}/{gone}/end")

    tonight = game(troupe)
    assert check_in(troupe.assistant, troupe, tonight, agnes).status_code == 200
    [agnes_there] = night(troupe, tonight)["attendees"]
    shown = {(c["name"], c["hidden"], c["ended"]) for c in agnes_there["conditions"]}
    assert shown == {
        ("Fear the Void Below", False, False),
        ("Conditioning", True, False),
        ("Shaken", False, True),
    }


def test_presets_are_the_books() -> None:
    found = {p.key: p for p in lasting_conditions.presets()}
    assert found["fear_the_void_below"].page == "p. 127"
    assert (found["fear_the_void_below"].games, found["fear_the_void_below"].months) == (2, 1)
    assert found["conditioning"].ends == "staff" and found["conditioning"].hidden
    assert found["mesmerism_intelligence"].months == 3
    assert found["stained_sight"].flaw == "Death Sight"
    assert all(p.ends in lasting_conditions.KINDS for p in found.values())


def test_an_ended_one_names_the_troupe_s_day(troupe: Troupe, agnes: str, session: Session) -> None:
    added(troupe.storyteller, agnes, name="Hunted", ends="staff")
    found = row(session, agnes, "Hunted")
    # 11:30 pm on 31 October in New York; 1 November in UTC (#1764).
    found.ended_at = datetime(2026, 11, 1, 3, 30, tzinfo=UTC)
    session.get_one(TroupeRow, uuid.UUID(troupe.id)).time_zone = "America/New_York"
    session.flush()

    standing = lasting_conditions.standing(
        session, found, session.get_one(Character, found.character_id)
    )

    assert standing.text == "Ended 31 October 2026"
