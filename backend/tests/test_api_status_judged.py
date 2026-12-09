"""Status rules that judge themselves (#1381): sect dates timing the bans on joining and
on a former sect (MET: VTM pp. 403, 484), the 30-day jurisdiction warning (p. 314),
status hanging on a lost patron (p. 312), and breaches of Elysium (p. 386)."""

import uuid
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import elysium_breaches
from horatio.models import (
    Character,
    ElysiumBreach,
    GameAttendance,
    ScheduledGame,
    StatusBanMark,
)
from horatio.renames import add_months
from tests.api_helpers import Person, Troupe
from tests.test_api_sect_status import add, entitle, held, logged, member, npc, status

JOINED = "Joined the Camarilla within the last year."
WAS_SABBAT = "A member of the Sabbat within the past 10 years."
ANARCH_WAS = "A member of the Camarilla or the Sabbat within the past 10 years."


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def today() -> date:
    return datetime.now(UTC).date()


def ban(found: dict[str, Any], words: str) -> dict[str, Any]:
    return next(b for b in found["bans"] if b["applies_to"] == words)


def set_dates(person: Person, character_id: str, **body: Any) -> Any:
    body.setdefault("reason", "From the character's history")
    for key in ("joined_on", "left_on"):
        if isinstance(body.get(key), date):
            body[key] = body[key].isoformat()
    return person.client.put(f"/characters/{character_id}/status/sect-dates", json=body)


# --- 1. sect dates -------------------------------------------------------------------------------


def test_with_no_dates_the_timed_bans_are_staffs_to_judge(troupe: Troupe) -> None:
    agnes = member(troupe)
    found = status(troupe.storyteller, agnes)
    assert found["sect_dates"] == {"joined_on": None, "former_sect": None, "left_on": None}
    joined = ban(found, JOINED)
    assert (joined["by_sheet"], joined["from_dates"], joined["applies"]) == (None, False, False)


def test_joining_within_the_year_is_a_greater_ban_that_lapses_on_its_own(troupe: Troupe) -> None:
    agnes = member(troupe)
    joined_on = today() - timedelta(days=100)
    assert set_dates(troupe.storyteller, agnes, joined_on=joined_on).status_code == 200

    found = status(troupe.player, agnes)
    joined = ban(found, JOINED)
    assert (joined["applies"], joined["from_dates"]) == (True, True)
    assert joined["lapses_on"] == add_months(joined_on, 12).isoformat()
    assert found["fleeting_cap"] == 1
    # Staff recorded when it joined, and no sect before: it was in none.
    assert ban(found, WAS_SABBAT)["applies"] is False

    # A year on, it has lapsed with nobody clearing it.
    assert set_dates(troupe.storyteller, agnes, joined_on=today() - timedelta(days=400)).is_success
    found = status(troupe.player, agnes)
    assert ban(found, JOINED)["applies"] is False
    assert found["fleeting_cap"] == 5
    [logged_dates, _] = logged(troupe.session, agnes, "status.sect_dates")
    assert logged_dates["dates"] == f"joined {joined_on.isoformat()}"


def test_a_former_sabbat_is_under_a_lesser_ban_for_ten_years(troupe: Troupe) -> None:
    agnes = member(troupe)
    left = today() - timedelta(days=5 * 365)
    joined_on = today() - timedelta(days=4 * 365)
    assert set_dates(
        troupe.storyteller, agnes, joined_on=joined_on, former_sect="Sabbat", left_on=left
    ).is_success
    found = status(troupe.player, agnes)
    assert ban(found, WAS_SABBAT)["applies"] is True
    assert ban(found, WAS_SABBAT)["lapses_on"] == add_months(left, 120).isoformat()
    assert found["fleeting_cap"] == 3

    long_ago = today() - timedelta(days=11 * 365)
    assert set_dates(
        troupe.storyteller, agnes, joined_on=joined_on, former_sect="Sabbat", left_on=long_ago
    ).is_success
    assert ban(status(troupe.player, agnes), WAS_SABBAT)["applies"] is False

    # An Anarch before, it was never Sabbat.
    assert set_dates(
        troupe.storyteller, agnes, joined_on=joined_on, former_sect="Anarch", left_on=left
    ).is_success
    assert ban(status(troupe.player, agnes), WAS_SABBAT)["applies"] is False


def test_staff_saying_a_timed_ban_applies_lapses_with_it(troupe: Troupe) -> None:
    agnes = member(troupe)
    marked = troupe.storyteller.client.put(
        f"/characters/{agnes}/status/bans",
        json={"ban": JOINED, "mark": "applies", "reason": "Came over at Christmas"},
    )
    assert marked.status_code == 200, marked.text
    assert ban(status(troupe.player, agnes), JOINED)["applies"] is True
    mark = troupe.session.scalars(
        select(StatusBanMark).where(StatusBanMark.character_id == uuid.UUID(agnes))
    ).one()
    mark.updated_at = datetime.now(UTC) - timedelta(days=500)
    troupe.session.flush()

    assert set_dates(troupe.storyteller, agnes, joined_on=today() - timedelta(days=400)).is_success
    assert ban(status(troupe.player, agnes), JOINED)["applies"] is False


def test_sect_dates_are_staffs_and_must_make_sense(troupe: Troupe) -> None:
    agnes = member(troupe)
    assert set_dates(troupe.player, agnes, joined_on=today()).status_code == 409
    assert set_dates(troupe.storyteller, agnes, joined_on=today(), reason="").status_code == 422
    future = today() + timedelta(days=3)
    assert set_dates(troupe.storyteller, agnes, joined_on=future).status_code == 422
    assert set_dates(troupe.storyteller, agnes, former_sect="Sabbat").status_code == 422
    assert (
        set_dates(troupe.storyteller, agnes, former_sect="Camarilla", left_on=today()).status_code
        == 422
    )
    assert (
        set_dates(
            troupe.storyteller,
            agnes,
            joined_on=today() - timedelta(days=10),
            former_sect="Sabbat",
            left_on=today(),
        ).status_code
        == 422
    )
    # The player sees the dates; only staff are offered the sects.
    assert status(troupe.player, agnes)["sects"] == []
    assert "Sabbat" in status(troupe.storyteller, agnes)["sects"]


def test_changing_sect_records_leaving_and_joining(troupe: Troupe) -> None:
    lucius = npc(troupe, "Lucius", "Camarilla")
    moved = troupe.storyteller.client.put(
        f"/characters/{lucius}/npc/ratings",
        json={"category": "sect", "name": "Anarch", "rating": None},
    )
    assert moved.status_code == 200, moved.text
    found = status(troupe.storyteller, lucius)
    assert found["sect_dates"] == {
        "joined_on": today().isoformat(),
        "former_sect": "Camarilla",
        "left_on": today().isoformat(),
    }
    assert ban(found, ANARCH_WAS)["applies"] is True


# --- 2. jurisdiction -----------------------------------------------------------------------------


def checked_in(session: Session, troupe: Troupe, character_id: str, days_ago: int) -> None:
    starts = datetime.now(UTC) - timedelta(days=days_ago)
    game = ScheduledGame(
        troupe_id=uuid.UUID(troupe.id), starts_at=starts, ends_at=starts + timedelta(hours=4)
    )
    session.add(game)
    session.flush()
    character = session.get_one(Character, uuid.UUID(character_id))
    session.add(
        GameAttendance(
            game_id=game.id, character_id=character.id, checked_in_by=character.player_id
        )
    )
    session.flush()


def test_status_warns_of_a_character_not_checked_in_for_30_days(troupe: Troupe) -> None:
    agnes = member(troupe)
    bertram = member(troupe, "Bertram")
    # A troupe that checks nobody in keeps no record to judge by.
    assert status(troupe.player, agnes)["jurisdiction"] is None

    checked_in(troupe.session, troupe, bertram, 1)
    found = status(troupe.player, agnes)["jurisdiction"]
    assert found == {"troupe_name": troupe_name(troupe), "last_check_in": None, "within": False}

    checked_in(troupe.session, troupe, agnes, 31)
    found = status(troupe.player, agnes)["jurisdiction"]
    assert found["within"] is False
    assert found["last_check_in"] == (today() - timedelta(days=31)).isoformat()

    checked_in(troupe.session, troupe, agnes, 29)
    assert status(troupe.player, agnes)["jurisdiction"]["within"] is True
    # A warning, not a refusal.
    assert add(troupe.player, agnes, "Loyal").status_code == 200


def troupe_name(troupe: Troupe) -> str:
    return troupe.lead.client.get(f"/troupes/{troupe.id}").json()["name"]


# --- 3. patronage --------------------------------------------------------------------------------


def waiting(troupe: Troupe) -> dict[str, Any]:
    lines = troupe.storyteller.client.get(f"/troupes/{troupe.id}/waiting").json()
    return {line["kind"]: line for line in lines}


def test_status_from_a_patron_who_dies_is_shown_to_staff_to_remove(troupe: Troupe) -> None:
    agnes = member(troupe)
    bertram = member(troupe, "Bertram")
    given = add(troupe.player, agnes, "Loyal", patron_id=bertram, patron_text="")
    assert given.status_code == 200, given.text
    assert status(troupe.storyteller, bertram)["lost_patronage"] is None
    assert "patronage_lost" not in waiting(troupe)

    retired = troupe.player.client.post(
        f"/characters/{bertram}/retire",
        json={"reason": "final_death", "note": "", "listed": False},
    )
    assert retired.status_code == 200, retired.text

    lost = status(troupe.storyteller, bertram)["lost_patronage"]
    assert lost["why"] == "met Final Death"
    assert [(h["character_name"], h["name"]) for h in lost["hanging"]] == [("Agnes", "Loyal")]
    assert status(troupe.player, bertram)["lost_patronage"] is None
    line = waiting(troupe)["patronage_lost"]
    assert (line["count"], line["link"]) == (1, f"/characters/{bertram}/status")

    # Its player cannot; staff confirm it.
    assert (
        troupe.player.client.post(f"/characters/{bertram}/status/lost-patronage").status_code == 409
    )
    removed = troupe.storyteller.client.post(f"/characters/{bertram}/status/lost-patronage")
    assert removed.status_code == 200, removed.text
    assert held(troupe.player, agnes) == []
    [gone] = logged(troupe.session, agnes, "status.removed")
    assert "Bertram met Final Death" in gone["reason"]
    assert "patronage_lost" not in waiting(troupe)


def test_status_from_a_patron_who_loses_the_title_it_gave_from(troupe: Troupe) -> None:
    agnes = member(troupe)
    bertram = member(troupe, "Bertram")
    entitle(troupe, bertram, "Prince")
    assert add(troupe.player, agnes, "Loyal", patron_id=bertram, patron_text="").is_success
    # Negative status hangs on no patron.
    assert add(
        troupe.storyteller, agnes, "Warned", patron_id=bertram, patron_text="", reason="Rude"
    ).is_success
    assert status(troupe.storyteller, bertram)["lost_patronage"] is None

    entitle(troupe, bertram)

    lost = status(troupe.storyteller, bertram)["lost_patronage"]
    assert lost["why"] == "no longer holds Prince"
    assert [h["name"] for h in lost["hanging"]] == ["Loyal"]
    assert waiting(troupe)["patronage_lost"]["count"] == 1


# --- 4. breaches of Elysium ----------------------------------------------------------------------


def elysium(troupe: Troupe) -> dict[str, Any]:
    made = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/locations",
        json={
            "name": "The Opera House",
            "rating": 3,
            "elysium_since": 2026,
            "qualities": [{"name": "Soothing", "detail": ""}],
        },
    )
    assert made.status_code == 201, made.text
    return made.json()


def breach(troupe: Troupe, location: dict[str, Any], **body: Any) -> Any:
    if isinstance(body.get("happened_on"), date):
        body["happened_on"] = body["happened_on"].isoformat()
    return troupe.storyteller.client.post(f"/locations/{location['id']}/breaches", json=body)


def detail(troupe: Troupe, location: dict[str, Any]) -> dict[str, Any]:
    return troupe.storyteller.client.get(f"/locations/{location['id']}").json()


def test_a_breach_disgraces_the_violator_and_ends_the_elysium(troupe: Troupe) -> None:
    agnes = member(troupe)
    opera = elysium(troupe)
    happened = today() - timedelta(days=3)

    recorded = breach(troupe, opera, violator_id=agnes, happened_on=happened, story="Frenzied")
    assert recorded.status_code == 201, recorded.text
    assert recorded.json()["warnings"] == []

    [disgraced] = status(troupe.player, agnes)["held"]
    assert disgraced["name"] == "Disgraced"
    assert (
        disgraced["ending"]["not_before"]
        == (add_months(happened, 12) + timedelta(days=1)).isoformat()
    )
    assert disgraced["patron"]["words"] == "Breach of Elysium at The Opera House"

    after = detail(troupe, opera)
    assert after["elysium_since"] is None
    assert after["qualities"] == []
    [entry] = after["breaches"]
    assert (entry["violator_name"], entry["public"], entry["deadline"]) == ("Agnes", False, None)
    assert any(e["action"] == "location.breached" for e in after["log"])

    # Never an Elysium again.
    again = troupe.storyteller.client.patch(
        f"/locations/{opera['id']}", json={"elysium_since": 2026}
    )
    assert again.status_code == 422
    assert "never be an Elysium again" in again.json()["detail"]
    # And no second breach of what is no longer an Elysium.
    assert breach(troupe, opera, violator_name="Someone", happened_on=today()).status_code == 422


def test_a_breach_by_someone_with_no_status_is_still_recorded(troupe: Troupe) -> None:
    opera = elysium(troupe)
    recorded = breach(troupe, opera, violator_name="A Sabbat raider", happened_on=today())
    assert recorded.status_code == 201, recorded.text
    assert detail(troupe, opera)["breaches"][0]["violator"] is None
    assert breach(troupe, elysium_b(troupe), happened_on=today()).status_code == 422


def elysium_b(troupe: Troupe) -> dict[str, Any]:
    made = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/locations",
        json={"name": "The Library", "rating": 2, "elysium_since": 2026},
    )
    assert made.status_code == 201, made.text
    return made.json()


def test_a_public_breach_unpunished_for_30_days_disgraces_the_residents(troupe: Troupe) -> None:
    agnes = member(troupe)
    bertram = member(troupe, "Bertram")
    opera = elysium(troupe)
    happened = today() - timedelta(days=40)
    assert breach(troupe, opera, violator_id=agnes, happened_on=happened, public=True).is_success
    [entry] = detail(troupe, opera)["breaches"]
    assert entry["deadline"] == (happened + timedelta(days=30)).isoformat()
    assert entry["run_out"] is True
    line = waiting(troupe)["breaches_unpunished"]
    assert (line["count"], line["link"]) == (1, f"/troupes/{troupe.id}/locations/{opera['id']}")

    path = f"/locations/{opera['id']}/breaches/{entry['id']}/unpunished"
    assert troupe.storyteller.client.post(path, json={"months": 4}).status_code == 422
    done = troupe.storyteller.client.post(path, json={"months": 3})
    assert done.status_code == 200, done.text
    assert done.json()["breaches"][0]["outcome"] == "residents_disgraced"

    [resident] = status(troupe.player, bertram)["held"]
    assert resident["name"] == "Disgraced"
    assert resident["ending"]["not_before"] == add_months(today(), 3).isoformat()
    # The violator keeps its year and a day, and gains no second.
    assert held(troupe.player, agnes) == ["Disgraced"]
    assert "breaches_unpunished" not in waiting(troupe)
    assert troupe.storyteller.client.post(path, json={"months": 3}).status_code == 409


def test_the_domain_has_30_days_and_a_punished_breach_spares_it(troupe: Troupe) -> None:
    member(troupe, "Bertram")
    opera = elysium(troupe)
    assert breach(
        troupe, opera, violator_name="Hopper", happened_on=today(), public=True
    ).is_success
    [entry] = detail(troupe, opera)["breaches"]
    assert entry["run_out"] is False
    path = f"/locations/{opera['id']}/breaches/{entry['id']}"
    early = troupe.storyteller.client.post(f"{path}/unpunished", json={"months": 3})
    assert early.status_code == 409
    assert "until" in early.json()["detail"]

    punished = troupe.storyteller.client.post(f"{path}/punished")
    assert punished.status_code == 200, punished.text
    assert punished.json()["breaches"][0]["outcome"] == "punished"
    assert punished.json()["breaches"][0]["deadline"] is None


def test_only_staff_who_change_status_record_a_breach(troupe: Troupe) -> None:
    opera = elysium(troupe)
    by_player = troupe.player.client.post(
        f"/locations/{opera['id']}/breaches",
        json={"violator_name": "Hopper", "happened_on": today().isoformat()},
    )
    assert by_player.status_code == 404
    assert troupe.session.scalars(select(ElysiumBreach)).all() == []


def test_the_violators_disgraced_runs_a_year_and_a_day() -> None:
    assert elysium_breaches.violator_ends(date(2026, 2, 28)) == date(2027, 3, 1)
