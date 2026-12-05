"""Catch-up XP (issue #1235): extra XP on each award for a character well below the
troupe's XP ceiling, until it is within the troupe's gap."""

import uuid
from collections.abc import Callable
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import catch_up_xp
from horatio.models import AuditEvent, GameXpAward
from tests.api_helpers import Person, Troupe, sign_up
from tests.test_api_checkin import check_in, game, night, path
from tests.test_api_downtimes import member_character, new_cycle, open_cycle
from tests.test_api_game_xp import TAPERING, configure, earn
from tests.test_api_troupe_settings_share import apply, exported, second
from tests.test_api_xp_awards import award, given, listed, set_ceiling


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def switch_on(troupe: Troupe, **chosen: Any) -> dict[str, Any]:
    response = troupe.storyteller.client.patch(
        f"/troupes/{troupe.id}", json={"catch_up": {"on": True, **chosen}}
    )
    assert response.status_code == 200, response.text
    return response.json()["catch_up"]


def history(person: Person, character_id: str) -> list[tuple[str, int]]:
    entries = person.client.get(f"/characters/{character_id}/xp").json()
    found = [(e["reason"], e["amount"]) for e in entries]
    return [(r, n) for r, n in found if r.startswith(("Game", "Catch"))]


def catch_up_entries(person: Person, character_id: str) -> list[tuple[str, int]]:
    return [(r, n) for r, n in history(person, character_id) if r.startswith("Catch-up XP")]


# --- the sums -----------------------------------------------------------------------------

PLUS = catch_up_xp.CatchUp(on=True, gap=30, extra="plus", plus=2)
DOUBLE = catch_up_xp.CatchUp(on=True, gap=30, extra="double")


@pytest.mark.parametrize(
    ("setting", "given", "award", "ceiling", "extra"),
    [
        # Well below: the plus, or the award again.
        (PLUS, 100, 5, 200, 2),
        (DOUBLE, 100, 5, 200, 5),
        # Just outside the gap after the award: 31 below, so 1 more at most.
        (PLUS, 164, 5, 200, 1),
        (DOUBLE, 164, 5, 200, 1),
        # Just inside the gap after the award (exactly 30 below, then 29): none.
        (PLUS, 165, 5, 200, 0),
        (DOUBLE, 166, 5, 200, 0),
        # Stops at the gap: 4 of the 5 doubled leave it 30 below.
        (DOUBLE, 161, 5, 200, 4),
        # Off, no ceiling or nothing awarded: none.
        (catch_up_xp.CatchUp(), 100, 5, 200, 0),
        (PLUS, 100, 5, None, 0),
        (PLUS, 100, 0, 200, 0),
        # Above the ceiling already: none.
        (PLUS, 250, 5, 200, 0),
    ],
)
def test_the_extra_stops_at_the_gap(
    setting: catch_up_xp.CatchUp, given: int, award: int, ceiling: int | None, extra: int
) -> None:
    assert catch_up_xp.extra(setting, given, award, ceiling) == extra


# --- the setting --------------------------------------------------------------------------


def test_off_by_default_set_by_storytellers_and_logged(troupe: Troupe, session: Session) -> None:
    shown = troupe.player.client.get(f"/troupes/{troupe.id}").json()["catch_up"]
    assert shown == {"on": False, "gap": 30, "extra": "plus", "plus": 2}
    body = {"catch_up": {"on": True, "gap": 40, "extra": "double", "plus": 2}}
    for person in (troupe.assistant, troupe.player):
        assert person.client.patch(f"/troupes/{troupe.id}", json=body).status_code == 403
    assert switch_on(troupe, gap=40, extra="double") == {
        "on": True,
        "gap": 40,
        "extra": "double",
        "plus": 2,
    }
    for wrong in ({"gap": 0}, {"plus": 0}, {"extra": "triple"}):
        refused = troupe.storyteller.client.patch(
            f"/troupes/{troupe.id}", json={"catch_up": {"on": True, **wrong}}
        )
        assert refused.status_code == 422, wrong
    rules = troupe.player.client.get(f"/troupes/{troupe.id}/house-rules").json()
    assert [(o["text"], o["book_text"]) for o in rules["other"] if o["name"] == "Catch-up XP"] == [
        ("Double XP with each award for a character more than 40 XP below the ceiling", "None")
    ]
    logged = session.scalars(
        select(AuditEvent).where(AuditEvent.action == "troupe.xp_catch_up")
    ).all()
    assert [e.data["setting"] for e in logged] == [
        "Double XP with each award for a character more than 40 XP below the ceiling"
    ]


def test_settings_export_and_import_carry_it(troupe: Troupe) -> None:
    switch_on(troupe, gap=25, extra="plus", plus=3)
    document = exported(troupe.storyteller, troupe.id)
    xp = {s["key"]: s["value"] for s in document["sections"]["xp"]}
    assert (xp["catch_up_xp"], xp["catch_up_gap"], xp["catch_up_plus"]) == (True, 25, 3)
    # The extra is the default, so it is left out.
    assert "catch_up_extra" not in xp
    fresh = second(troupe)
    applied = apply(troupe.storyteller, fresh, document, from_troupe_id=troupe.id)
    assert applied.status_code == 200, applied.text
    copied = troupe.storyteller.client.get(f"/troupes/{fresh}").json()["catch_up"]
    assert copied == {"on": True, "gap": 25, "extra": "plus", "plus": 3}


# --- the award to the whole troupe --------------------------------------------------------


def test_the_bulk_award_gives_catch_up_to_those_well_below(
    client_for: Callable[[], TestClient], troupe: Troupe
) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    bram = member_character(troupe, sign_up(client_for, "other"), "Bram")
    cora = member_character(troupe, sign_up(client_for, "third"), "Cora")
    assert award(troupe, [(bram, 40), (cora, 23)], reason="Earlier").status_code == 201
    start = given(troupe)["Agnes"]
    set_ceiling(troupe, start + 50)
    # Off: nothing more, and the page isn't told of it.
    assert listed(troupe)["catch_up"] is None
    switch_on(troupe, gap=20, extra="plus", plus=3)
    assert listed(troupe)["catch_up"] == {"on": True, "gap": 20, "extra": "plus", "plus": 3}

    response = award(troupe, [(agnes, 5), (bram, 5), (cora, 5)])
    assert response.status_code == 201, response.text
    done = response.json()
    # Agnes, 50 below, gets 3 more; Cora, 27 below, is left 22 below by the award, so
    # only 2 more; Bram, 10 below, is within the gap and gets none.
    assert done["caught_up"] == [
        {"character_id": agnes, "character_name": "Agnes", "amount": 3},
        {"character_id": cora, "character_name": "Cora", "amount": 2},
    ]
    assert (done["total"], done["catch_up"]) == (15, 5)
    assert history(troupe.player, agnes) == [
        ("Game, 18 October", 5),
        ("Catch-up XP: Game, 18 October", 3),
    ]
    assert catch_up_entries(troupe.assistant, bram) == []
    assert given(troupe) == {"Agnes": start + 8, "Bram": start + 45, "Cora": start + 30}


def test_the_bulk_award_doubles_and_the_ceiling_still_holds(
    client_for: Callable[[], TestClient], troupe: Troupe
) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    bram = member_character(troupe, sign_up(client_for, "other"), "Bram")
    start = given(troupe)["Agnes"]
    set_ceiling(troupe, start + 20)
    switch_on(troupe, gap=10, extra="double")
    # The game's 8 raise the ceiling to start + 28 first. Agnes's 8 leave her 20 below,
    # so 8 more; Bram's 30 are capped at the ceiling, leaving no room for catch-up.
    response = award(troupe, [(agnes, 8), (bram, 30)], game_xp=8)
    assert response.status_code == 201, response.text
    done = response.json()
    assert done["held_back"] == 2
    assert done["caught_up"] == [{"character_id": agnes, "character_name": "Agnes", "amount": 8}]
    assert given(troupe) == {"Agnes": start + 16, "Bram": start + 28}
    # Next time Agnes is 12 below: the award leaves her 4 below, inside the gap.
    response = award(troupe, [(agnes, 8)], reason="Game, 1 November", game_xp=0)
    assert response.json()["caught_up"] == []


def test_no_ceiling_no_catch_up(troupe: Troupe) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    switch_on(troupe)
    assert listed(troupe)["ceiling"] is None
    response = award(troupe, [(agnes, 5)])
    assert response.json()["caught_up"] == []
    assert catch_up_entries(troupe.player, agnes) == []


# --- a game's award at check-in -----------------------------------------------------------


def checkin_award(troupe: Troupe, game_id: str, **body: Any) -> dict[str, Any]:
    response = troupe.assistant.client.post(
        path(troupe, game_id, "/xp"), json={"amount": 5, "reason": "Game", **body}
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_a_games_award_gives_catch_up_after_the_monthly_cap(
    client_for: Callable[[], TestClient], troupe: Troupe, session: Session
) -> None:
    configure(troupe, bands=TAPERING, cap="cap", monthly_xp=10)
    agnes = member_character(troupe, troupe.player, "Agnes")
    bram = member_character(troupe, sign_up(client_for, "other"), "Bram")
    start = given(troupe)["Agnes"]
    # Agnes has earned 7 this month, so the cap leaves her 3 of the chart's 5. Bram has
    # been given 40 more, from before this month.
    earn(session, agnes, 7)
    earn(session, bram, 40, last_month=True)
    set_ceiling(troupe, start + 60)
    switch_on(troupe, gap=20, extra="double")
    tonight = game(troupe, timedelta(minutes=-60))
    for c in (agnes, bram):
        assert check_in(troupe.assistant, troupe, tonight, c).status_code == 200

    seen = night(troupe, tonight)
    assert seen["catch_up"] == {"on": True, "gap": 20, "extra": "double", "plus": 2}
    assert seen["ceiling"] == start + 60
    # What the game adds to the floor and ceiling: the chart's 5 for the floor's band.
    assert seen["range_xp"] == 5
    assert {x["character_name"]: x["given"] for x in seen["xp_lines"]} == {
        "Agnes": start + 7,
        "Bram": start + 40,
    }

    done = checkin_award(troupe, tonight)

    # The ceiling is start + 65 with the game's 5. Agnes gets the 3 the cap leaves, doubled:
    # the cap doesn't hold back catch-up. Bram's 5 leave him exactly 20 below: none.
    assert done["caught_up"] == [{"character_id": agnes, "character_name": "Agnes", "amount": 3}]
    assert done["capped"] == ["Agnes"]
    assert catch_up_entries(troupe.player, agnes) == [("Catch-up XP: Game", 3)]
    assert catch_up_entries(troupe.assistant, bram) == []
    awarded = {
        g["character_name"]: (g["amount"], g["capped"], g["catch_up"])
        for g in night(troupe, tonight)["given"]
    }
    assert awarded == {"Agnes": (3, 2, 3), "Bram": (5, 0, 0)}
    assert (
        session.scalar(
            select(GameXpAward.catch_up).where(GameXpAward.character_id == uuid.UUID(agnes))
        )
        == 3
    )
    # Catch-up XP isn't earned in play: Agnes's month is the 7 and the 3, at the cap.
    later = game(troupe, timedelta(minutes=-30))
    check_in(troupe.assistant, troupe, later, agnes)
    assert next(x for x in night(troupe, later)["xp_lines"])["month_xp"] == 10


def test_the_ceiling_counts_the_games_xp_only_when_it_adds_it(troupe: Troupe) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    start = given(troupe)["Agnes"]
    set_ceiling(troupe, start + 24)
    switch_on(troupe, gap=20, extra="plus", plus=2)
    tonight = game(troupe, timedelta(minutes=-60))
    check_in(troupe.assistant, troupe, tonight, agnes)
    # With no chart, the game adds its flat amount, which the page has already.
    assert night(troupe, tonight)["range_xp"] is None
    # Not added to the floor and ceiling, the ceiling stays at start + 24, and the 5 leave
    # Agnes 19 below: none. (Added, it would be start + 29, and 2 more.)
    assert checkin_award(troupe, tonight, to_range=False)["caught_up"] == []
    set_ceiling(troupe, start + 34)
    later = game(troupe, timedelta(minutes=-30))
    check_in(troupe.assistant, troupe, later, agnes)
    done = checkin_award(troupe, later)
    # Added: start + 39, and Agnes's 5 leave her 29 below.
    assert done["caught_up"] == [{"character_id": agnes, "character_name": "Agnes", "amount": 2}]


def test_a_games_award_with_a_flat_amount_gives_the_plus(
    client_for: Callable[[], TestClient], troupe: Troupe
) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    start = given(troupe)["Agnes"]
    set_ceiling(troupe, start + 60)
    switch_on(troupe, gap=20, extra="plus", plus=4)
    tonight = game(troupe, timedelta(minutes=-60))
    check_in(troupe.assistant, troupe, tonight, agnes)
    done = checkin_award(troupe, tonight, amount=5, reason="Game, 1 November")
    assert done["caught_up"] == [{"character_id": agnes, "character_name": "Agnes", "amount": 4}]
    assert history(troupe.player, agnes) == [
        ("Game, 1 November", 5),
        ("Catch-up XP: Game, 1 November", 4),
    ]


def test_a_games_award_is_held_to_the_ceiling_before_catch_up(
    client_for: Callable[[], TestClient], troupe: Troupe, session: Session
) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    bram = member_character(troupe, sign_up(client_for, "other"), "Bram")
    start = given(troupe)["Agnes"]
    earn(session, bram, 27, last_month=True)
    set_ceiling(troupe, start + 30)
    switch_on(troupe, gap=10, extra="double")
    tonight = game(troupe, timedelta(minutes=-60))
    for c in (agnes, bram):
        check_in(troupe.assistant, troupe, tonight, c)

    done = checkin_award(troupe, tonight, amount=8, to_range=False)

    # Agnes's 8 leave her 22 below the ceiling: 8 more, doubled, would leave her 14, so
    # all 8. Bram's 8 are held to 3 by the ceiling; at it, he gets no catch-up.
    assert done["held"] == [
        {"character_id": bram, "character_name": "Bram", "asked": 8, "held_back": 5}
    ]
    assert done["caught_up"] == [{"character_id": agnes, "character_name": "Agnes", "amount": 8}]
    assert catch_up_entries(troupe.assistant, bram) == []
    assert given(troupe) == {"Agnes": start + 16, "Bram": start + 30}


# --- a downtime's XP for completing it ----------------------------------------------------


def test_completing_a_downtime_gives_catch_up(
    client_for: Callable[[], TestClient], troupe: Troupe
) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    other = sign_up(client_for, "other")
    bram = member_character(troupe, other, "Bram")
    assert award(troupe, [(bram, 30)], reason="Earlier").status_code == 201
    start = given(troupe)["Agnes"]
    set_ceiling(troupe, start + 40)
    switch_on(troupe, gap=10, extra="double")
    open_cycle(troupe, new_cycle(troupe))
    for person, c in ((troupe.player, agnes), (other, bram)):
        submitted = person.client.post(f"/characters/{c}/downtime/submit")
        assert submitted.status_code == 200, submitted.text

    # The cycle's 2 raise the ceiling to start + 42 first. Agnes's 2 are doubled; Bram's
    # leave him 10 below, within the gap.
    downtime = [
        (r, n)
        for r, n in (
            (e["reason"], e["amount"])
            for e in troupe.player.client.get(f"/characters/{agnes}/xp").json()
        )
        if "downtime" in r
    ]
    assert downtime == [
        ("Completed downtime: October 2026", 2),
        ("Catch-up XP: Completed downtime: October 2026", 2),
    ]
    bram_entries = [e["reason"] for e in other.client.get(f"/characters/{bram}/xp").json()]
    assert not [r for r in bram_entries if r.startswith("Catch-up")]
    # Submitting again gives nothing more.
    again = troupe.player.client.post(f"/characters/{agnes}/downtime/submit")
    assert again.status_code == 200
    assert given(troupe)["Agnes"] == start + 4


# --- the character's sheet ----------------------------------------------------------------


def test_the_sheet_says_when_a_character_is_catching_up(troupe: Troupe) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    start = given(troupe)["Agnes"]
    set_ceiling(troupe, start + 31)

    def catching_up() -> Any:
        sheet = troupe.player.client.get(f"/characters/{agnes}/sheet").json()
        return sheet["xp"]["catching_up"]

    assert catching_up() is None
    switch_on(troupe, gap=30)
    assert catching_up() == {
        "given": start,
        "ceiling": start + 31,
        "setting": {"on": True, "gap": 30, "extra": "plus", "plus": 2},
    }
    set_ceiling(troupe, start + 30)
    assert catching_up() is None
