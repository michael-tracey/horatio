"""A scheduled game's content warnings (issue #1380): running staff warn of what may
upset players, in the words lines and veils use; players read them on the game and
at check-in; staff see whose lines or veils they touch among those checked in; and
a new warning is told, privately before the game to those it touches, and to all
there once it is on (MET: VTM Vol. II Issue 1, pp. 148, 150)."""

from collections.abc import Callable
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import content_warnings
from tests.api_helpers import Person, Troupe, sign_up
from tests.test_api_checkin import check_in, game, night, open_checkin, past_game, path
from tests.test_api_downtimes import member_character
from tests.test_api_notifications import bell
from tests.test_api_venues import listed, started_game

# The notices (horatio.notification_choices): a new warning touching a player's line
# or veil before the game, and one added while it is on, to those there.
TOUCHES = "game.content_warning_touches"
ADDED = "game.content_warning"


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def warn(troupe: Troupe, game_id: str, *warnings: str, by: Person | None = None) -> Any:
    return (by or troupe.assistant).client.put(
        path(troupe, game_id, "/content-warnings"), json={"warnings": list(warnings)}
    )


def warned(troupe: Troupe, game_id: str, *warnings: str) -> dict[str, Any]:
    response = warn(troupe, game_id, *warnings)
    assert response.status_code == 200, response.text
    return response.json()


def lines_veils(person: Person, lines: list[str], veils: list[str] | None = None) -> None:
    response = person.client.put(
        "/profile/lines-veils", json={"lines": lines, "veils": veils or [], "shared": False}
    )
    assert response.status_code == 200, response.text


def notices(person: Person, kind: str) -> list[str]:
    return [i["summary"] for i in bell(person)["items"] if i["kind"] == kind]


def test_a_warning_touches_the_same_words_in_a_line_or_veil() -> None:
    touches = content_warnings.touches
    assert touches("Spiders", "spiders")
    assert touches("spiders", "Giant spiders!")
    assert touches("spider", "spiders")
    assert touches("Harm to children", "children")
    assert not touches("fire", "firearms")
    assert not touches("torture", "spiders")
    assert content_warnings.touched_by(["blood", "needles"], ["Needles", "drowning"]) == ["Needles"]


def test_staff_warn_of_a_game_and_its_players_read_it(troupe: Troupe) -> None:
    member_character(troupe, troupe.player, "Agnes")
    tonight = game(troupe)

    seen = warned(troupe, tonight, "Spiders", "  spiders ", "torture", "")
    # The same one twice (in any case) and blanks are kept once, or not at all.
    assert seen["content_warnings"] == ["Spiders", "torture"]

    on_the_game = listed(troupe.player, troupe, tonight)
    assert on_the_game["content_warnings"] == ["Spiders", "torture"]
    # Who to tell on stepping out of a scene: the lead storyteller.
    assert on_the_game["tell"] == "lead"

    code = open_checkin(troupe, tonight)["checkin"]["code"]
    offered = troupe.player.client.get(f"/checkin/{code}").json()
    assert offered["content_warnings"] == ["Spiders", "torture"]
    assert offered["tell"] == "lead"

    # Taken off again: none, and no one to tell.
    assert warned(troupe, tonight)["content_warnings"] == []
    assert listed(troupe.player, troupe, tonight)["tell"] == ""


def test_who_warns_of_a_game(troupe: Troupe) -> None:
    tonight = game(troupe)
    for person in (troupe.lead, troupe.storyteller, troupe.assistant):
        assert warn(troupe, tonight, "Fire", by=person).status_code == 200
    for person in (troupe.narrator, troupe.player, troupe.stranger):
        assert warn(troupe, tonight, "Fire", by=person).status_code == 403
    too_long = warn(troupe, tonight, "x" * (content_warnings.MAX_LENGTH + 1))
    assert too_long.status_code == 422
    too_many = warn(troupe, tonight, *(f"warning {n}" for n in range(21)))
    assert too_many.status_code == 422


def test_staff_see_whose_lines_or_veils_tonights_warnings_touch(
    troupe: Troupe, client_for: Callable[[], TestClient]
) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    bea = sign_up(client_for, "bea")
    bea_character = member_character(troupe, bea, "Beatrix")
    cass = sign_up(client_for, "cass")
    member_character(troupe, cass, "Cassius")
    lines_veils(troupe.player, ["giant spiders"], ["Torture"])
    lines_veils(bea, ["needles"])
    lines_veils(cass, ["spiders"])
    tonight = game(troupe)

    # The words the troupe's lines and veils use are offered, whose unsaid.
    offered = night(troupe, tonight)["warning_suggestions"]
    assert set(offered) == {"giant spiders", "Torture", "needles", "spiders"}

    open_checkin(troupe, tonight)
    assert check_in(troupe.player, troupe, tonight, agnes).status_code == 200
    assert check_in(bea, troupe, tonight, bea_character).status_code == 200
    seen = warned(troupe, tonight, "Spiders", "torture")

    # Bea's lines aren't touched; Cass's are, but Cass hasn't checked in.
    assert [
        (t["player"]["handle"], t["characters"], t["lines"], t["veils"])
        for t in seen["warnings_touch"]
    ] == [(troupe.player.handle, ["Agnes"], ["giant spiders"], ["Torture"])]


def test_a_new_warning_is_told_before_the_game_to_those_it_touches_naming_neither(
    troupe: Troupe, client_for: Callable[[], TestClient]
) -> None:
    member_character(troupe, troupe.player, "Agnes")
    bea = sign_up(client_for, "bea")
    member_character(troupe, bea, "Beatrix")
    lines_veils(troupe.player, ["spiders"])
    lines_veils(bea, ["needles"])
    later = game(troupe, timedelta(days=3))

    warned(troupe, later, "Spiders")
    told = notices(troupe.player, TOUCHES)
    assert len(told) == 1
    assert "touches one of your lines or veils" in told[0]
    assert "spider" not in told[0].lower()
    assert notices(bea, TOUCHES) == []

    # Saved again with the same warning and one more, Bea's: only she is told now.
    warned(troupe, later, "Spiders", "Needles")
    assert len(notices(troupe.player, TOUCHES)) == 1
    assert len(notices(bea, TOUCHES)) == 1


def test_a_warning_added_while_the_game_is_on_is_told_to_everyone_there(
    troupe: Troupe, session: Session, client_for: Callable[[], TestClient]
) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    bea = sign_up(client_for, "bea")
    member_character(troupe, bea, "Beatrix")
    lines_veils(bea, ["fire"])
    on = started_game(troupe, session)
    open_checkin(troupe, on)
    assert check_in(troupe.player, troupe, on, agnes).status_code == 200

    warned(troupe, on, "Fire")
    told = notices(troupe.player, ADDED)
    assert len(told) == 1
    assert "Fire" in told[0] and "lead" in told[0]
    # Bea isn't there: her line is touched, but she isn't told mid-game.
    assert notices(bea, ADDED) == []
    assert notices(bea, TOUCHES) == []


def test_a_game_over_tells_no_one(troupe: Troupe, session: Session) -> None:
    member_character(troupe, troupe.player, "Agnes")
    lines_veils(troupe.player, ["spiders"])
    over = past_game(troupe, session)
    warned(troupe, over, "Spiders")
    assert notices(troupe.player, TOUCHES) == []
    assert notices(troupe.player, ADDED) == []
