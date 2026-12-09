"""A scheduled game's venue (issue #1379): staff hold a game at one of the troupe's
locations or a place they name; its members read where it is and an Elysium's
prohibitions on the game, at check-in and on the Play View; a Soothing Elysium takes
a Beast trait off once a game; and at the end of the game staff are offered what a
Traditional or Old Boy's Club Elysium gives those there (MET: VTM Vol. II Issue 1,
pp. 129-132)."""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio.models import (
    BackgroundChange,
    GameAttendance,
    Location,
    PlayEvent,
    ScheduledGame,
)
from horatio.rules.locations import load_catalogue
from tests.api_helpers import Person, Troupe, sign_up
from tests.test_api_checkin import check_in, game, open_checkin, past_game, path, send, tap, view
from tests.test_api_downtimes import member_character
from tests.test_api_sect_status import held, member


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def location(troupe: Troupe, name: str, *qualities: str, **body: Any) -> str:
    made = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/locations",
        json={"name": name, "rating": 3, "qualities": [{"name": q} for q in qualities], **body},
    )
    assert made.status_code == 201, made.text
    return made.json()["id"]


def museum(troupe: Troupe, *qualities: str) -> str:
    """An Elysium a century old, so it can hold three Elysium qualities."""
    return location(
        troupe,
        "The Museum",
        *qualities,
        elysium_since=1900,
        prohibitions="No weapons on the grounds.\nNo feeding within three blocks.",
    )


def set_venue(troupe: Troupe, game_id: str, by: Person | None = None, **body: Any) -> Any:
    return (by or troupe.assistant).client.put(path(troupe, game_id, "/venue"), json=body)


def venue_set(troupe: Troupe, game_id: str, **body: Any) -> dict[str, Any]:
    response = set_venue(troupe, game_id, **body)
    assert response.status_code == 200, response.text
    return response.json()


def listed(person: Person, troupe: Troupe, game_id: str) -> dict[str, Any]:
    games = person.client.get(f"/troupes/{troupe.id}/games")
    assert games.status_code == 200, games.text
    return next(g for g in games.json() if g["id"] == game_id)


def soothe(person: Person, character_id: str) -> Any:
    return person.client.post(f"/characters/{character_id}/play/soothing")


def give(troupe: Troupe, game_id: str, quality: str, *character_ids: str) -> dict[str, Any]:
    response = troupe.assistant.client.post(
        path(troupe, game_id, "/venue/give"),
        json={"quality": quality, "character_ids": list(character_ids)},
    )
    assert response.status_code == 200, response.text
    return response.json()


def offer(troupe: Troupe, game_id: str, quality: str) -> dict[str, Any]:
    night = troupe.assistant.client.get(path(troupe, game_id, "/night")).json()
    return next(o for o in night["venue_offers"] if o["quality"] == quality)


def started_game(troupe: Troupe, session: Session, hours_ago: int = 1) -> str:
    """A game under way: started, not over."""
    start = datetime.now(UTC) - timedelta(hours=hours_ago)
    found = ScheduledGame(
        troupe_id=uuid.UUID(troupe.id), starts_at=start, ends_at=start + timedelta(hours=5)
    )
    session.add(found)
    session.flush()
    return str(found.id)


def test_the_elysium_qualities_say_what_they_do_at_a_game() -> None:
    found = {q.name: q.at_game for q in load_catalogue().qualities if q.kind == "elysium"}
    assert found["Soothing"] is not None and found["Soothing"].effect == "remove_beast"
    assert found["Intimidating Ground"] is not None
    assert found["Intimidating Ground"].effect == "reminder"
    assert "Willpower" in found["Intimidating Ground"].text
    traditional = found["Traditional"]
    assert traditional is not None
    assert (traditional.effect, traditional.status, traditional.every) == ("status", "Courteous", 3)
    club = found["Old Boy's Club"]
    assert club is not None
    assert (club.effect, club.trait, club.delta, club.games, club.months) == (
        "background",
        "Fame",
        1,
        2,
        1,
    )
    assert found["Arena"] is None


def test_members_read_where_a_game_is_and_an_elysiums_prohibitions(troupe: Troupe) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    tonight = game(troupe)
    elysium = museum(troupe, "Soothing", "Intimidating Ground")

    night = venue_set(troupe, tonight, location_id=elysium)
    assert night["venue_location_id"] == elysium
    assert {c["name"]: c["elysium"] for c in night["venue_choices"]} == {"The Museum": True}

    venue = listed(troupe.player, troupe, tonight)["venue"]
    assert venue["name"] == "The Museum"
    assert venue["elysium"] is True
    assert venue["prohibitions"] == "No weapons on the grounds.\nNo feeding within three blocks."
    assert [(q["name"], q["effect"]) for q in venue["qualities"]] == [
        ("Soothing", "remove_beast"),
        ("Intimidating Ground", "reminder"),
    ]
    assert "Willpower" in venue["qualities"][1]["text"]

    # At the door, and on the Play View for the night.
    code = open_checkin(troupe, tonight)["checkin"]["code"]
    assert troupe.player.client.get(f"/checkin/{code}").json()["venue"] == venue
    assert check_in(troupe.player, troupe, tonight, agnes).status_code == 200
    play = view(troupe.player, agnes)
    assert play["venue"] == venue
    assert play["soothed"] is False

    # The public profile never names it.
    profile = troupe.stranger.client.get(f"/troupes/{troupe.id}/profile")
    assert "The Museum" not in profile.text


def test_staff_set_any_place_but_a_haven_or_another_troupes(
    troupe: Troupe, session: Session
) -> None:
    tonight = game(troupe)
    warehouse = location(troupe, "Warehouse", prohibitions="Ignored: not an Elysium")
    # A character's Haven placed on the list, as #682 does.
    agnes = member_character(troupe, troupe.player, "Agnes")
    haven = Location(
        troupe_id=uuid.UUID(troupe.id),
        name="Agnes's flat",
        kind="haven",
        rating=1,
        haven_of_id=uuid.UUID(agnes),
    )
    session.add(haven)
    session.flush()

    plain = venue_set(troupe, tonight, location_id=warehouse)["venue"]
    assert plain == {"name": "Warehouse", "elysium": False, "prohibitions": "", "qualities": []}

    # A hired hall: a name, with no effects.
    hall = venue_set(troupe, tonight, venue_name="  St Jude's   church hall ")
    assert hall["venue"]["name"] == "St Jude's church hall"
    assert hall["venue_location_id"] is None
    assert listed(troupe.player, troupe, tonight)["venue"]["name"] == "St Jude's church hall"

    cleared = venue_set(troupe, tonight)
    assert cleared["venue"] is None
    assert listed(troupe.player, troupe, tonight)["venue"] is None

    refused = set_venue(troupe, tonight, location_id=str(haven.id))
    assert refused.status_code == 422
    assert "Haven" in refused.json()["detail"]
    elsewhere = troupe.custodian.client.post(
        "/troupes", json={"name": "Elsewhere", "lead_handle": troupe.storyteller.handle}
    )
    assert elsewhere.status_code == 201, elsewhere.text
    hall_there = troupe.storyteller.client.post(
        f"/troupes/{elsewhere.json()['id']}/locations", json={"name": "Their hall"}
    )
    assert hall_there.status_code == 201, hall_there.text
    theirs = hall_there.json()["id"]
    assert set_venue(troupe, tonight, location_id=theirs).status_code == 422
    assert set_venue(troupe, tonight, by=troupe.player, venue_name="Mine").status_code == 403


def test_soothing_takes_a_beast_trait_off_once_a_game(troupe: Troupe, session: Session) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    bram = member_character(troupe, troupe.player, "Bram")
    tonight = game(troupe)
    venue_set(troupe, tonight, location_id=museum(troupe, "Soothing"))
    open_checkin(troupe, tonight)
    assert check_in(troupe.player, troupe, tonight, agnes).status_code == 200

    # Not before there is a Beast trait to take off.
    assert soothe(troupe.player, agnes).status_code == 409
    send(troupe.player, agnes, tap("beast", 2, datetime.now(UTC)))
    soothed = soothe(troupe.player, agnes)
    assert soothed.status_code == 200, soothed.text
    assert soothed.json()["beast"]["value"] == 1
    assert soothed.json()["soothed"] is True
    assert "Soothing: The Museum" in soothed.text

    again = soothe(troupe.player, agnes)
    assert again.status_code == 409
    assert "already" in again.json()["detail"]

    # Undoing the tap gives the trait back, and the use with it.
    used = session.scalar(
        select(GameAttendance.soothing_event_id).where(
            GameAttendance.character_id == uuid.UUID(agnes)
        )
    )
    event = session.get_one(PlayEvent, used)
    send(
        troupe.player,
        agnes,
        {
            "id": str(uuid.uuid4()),
            "happened_at": datetime.now(UTC).isoformat(),
            "kind": "undo",
            "undoes": str(event.client_id),
        },
    )
    back = view(troupe.player, agnes)
    assert back["beast"]["value"] == 2
    assert back["soothed"] is False
    assert soothe(troupe.player, agnes).status_code == 200

    # Only a character checked in, and only at a Soothing Elysium.
    send(troupe.player, bram, tap("beast", 1, datetime.now(UTC)))
    assert soothe(troupe.player, bram).status_code == 409
    venue_set(troupe, tonight, location_id=location(troupe, "Warehouse"))
    send(troupe.player, agnes, tap("beast", 1, datetime.now(UTC)))
    assert soothe(troupe.player, agnes).status_code == 409


def test_traditional_gives_courteous_once_every_three_games(
    troupe: Troupe, session: Session
) -> None:
    agnes = member(troupe, "Agnes")
    # No sect, so no status: it can't go to Bram.
    bram = member_character(troupe, troupe.player, "Bram")
    traditional = museum(troupe, "Traditional")

    # A game still to come offers nothing yet.
    upcoming = game(troupe, timedelta(days=2))
    venue_set(troupe, upcoming, location_id=traditional)
    assert (
        troupe.assistant.client.get(path(troupe, upcoming, "/night")).json()["venue_offers"] == []
    )

    games = [past_game(troupe, session, days_ago=d) for d in (21, 14, 7)]
    games.append(started_game(troupe, session))
    for g in games:
        venue_set(troupe, g, location_id=traditional)
        for c in (agnes, bram):
            assert check_in(troupe.assistant, troupe, g, c).status_code == 200

    first = offer(troupe, games[0], "Traditional")
    assert first["gives"] == "Courteous"
    assert [(c["character_name"], c["given"], c["held_back"]) for c in first["candidates"]] == [
        ("Agnes", False, ""),
        ("Bram", False, ""),
    ]
    result = give(troupe, games[0], "Traditional", agnes, bram)
    assert result["given"] == ["Agnes"]
    assert [r["character_name"] for r in result["refused"]] == ["Bram"]
    assert held(troupe.storyteller, agnes) == ["Courteous"]
    assert offer(troupe, games[0], "Traditional")["candidates"][0]["given"] is True
    # Giving again skips her.
    assert give(troupe, games[0], "Traditional", agnes)["given"] == []

    # Not at either of the next two games...
    for g in games[1:3]:
        candidate = offer(troupe, g, "Traditional")["candidates"][0]
        assert candidate["held_back"] == "Given Courteous here within the last 3 games."
        refused = give(troupe, g, "Traditional", agnes)
        assert refused["given"] == []
        assert refused["refused"][0]["why"] == candidate["held_back"]
    # ...and again at the third game after.
    assert give(troupe, games[3], "Traditional", agnes)["given"] == ["Agnes"]
    assert held(troupe.storyteller, agnes) == ["Courteous", "Courteous"]

    # Only running staff give it.
    refused = troupe.player.client.post(
        path(troupe, games[3], "/venue/give"),
        json={"quality": "Traditional", "character_ids": [agnes]},
    )
    assert refused.status_code == 403


def test_old_boys_club_gives_a_dot_of_fame_for_a_month_or_two_games(
    troupe: Troupe, session: Session
) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    tonight = started_game(troupe, session)
    venue_set(troupe, tonight, location_id=museum(troupe, "Old Boy's Club"))
    assert check_in(troupe.assistant, troupe, tonight, agnes).status_code == 200

    found = offer(troupe, tonight, "Old Boy's Club")
    assert found["gives"] == "Fame +1"
    assert "Masquerade" in found["text"]
    assert give(troupe, tonight, "Old Boy's Club", agnes)["given"] == ["Agnes"]
    assert give(troupe, tonight, "Old Boy's Club", agnes)["given"] == []

    change = session.scalars(
        select(BackgroundChange).where(BackgroundChange.character_id == uuid.UUID(agnes))
    ).one()
    assert (change.trait, change.delta, change.source, change.games) == ("Fame", 1, "elysium", 2)
    assert change.ends_at is not None
    assert timedelta(days=27) < change.ends_at - change.starts_at < timedelta(days=32)
    sheet = troupe.player.client.get(f"/characters/{agnes}/play/reference").json()
    assert [(b["trait"], b["now"]) for b in sheet["backgrounds_changed"]] == [("Fame", 1)]


def test_a_location_keeps_its_prohibitions_only_while_an_elysium(troupe: Troupe) -> None:
    elysium = museum(troupe, "Soothing")
    read = troupe.storyteller.client.get(f"/locations/{elysium}").json()
    assert read["prohibitions"].startswith("No weapons")
    changed = troupe.storyteller.client.patch(
        f"/locations/{elysium}", json={"elysium_since": None, "qualities": []}
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["prohibitions"] == ""


def test_a_stranger_reads_no_venue(troupe: Troupe, client_for: Callable[[], TestClient]) -> None:
    tonight = game(troupe)
    venue_set(troupe, tonight, venue_name="St Jude's")
    outsider = sign_up(client_for, "outsider")
    assert outsider.client.get(f"/troupes/{troupe.id}/games").status_code == 403


def test_a_location_taken_off_the_list_leaves_its_games_with_no_venue(troupe: Troupe) -> None:
    tonight = game(troupe)
    hall = location(troupe, "Old hall")
    venue_set(troupe, tonight, location_id=hall)
    removed = troupe.storyteller.client.delete(f"/locations/{hall}")
    assert removed.status_code == 204, removed.text
    assert listed(troupe.assistant, troupe, tonight)["venue"] is None
