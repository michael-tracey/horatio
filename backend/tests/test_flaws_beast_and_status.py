"""The Beast trait Conspicuous Consumption starts each evening with, and the passive bonuses
Notoriety takes from fleeting status (issue #1620)."""

import uuid
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import downtimes, lasting_conditions, play
from horatio.models import Character, CharacterCondition, CharacterTrait, TraitDefinition
from tests.api_helpers import Troupe
from tests.test_api_checkin import check_in, game
from tests.test_api_play import reset, send, tap, view
from tests.test_api_sect_status import add, entitle, member, npc, put_trait, status
from tests.test_play_reference import add_traits, created

CONSPICUOUS = ("flaws", "Conspicuous Consumption", 3)
GIVEN = [{"name": "Conspicuous Consumption", "page": "261", "traits": 1}]


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def drop(session: Session, character_id: str, flaw: str) -> None:
    session.delete(
        session.scalars(
            select(CharacterTrait)
            .join(TraitDefinition)
            .where(
                CharacterTrait.character_id == uuid.UUID(character_id),
                TraitDefinition.name == flaw,
            )
        ).one()
    )
    session.flush()


def for_a_while(troupe: Troupe, character_id: str, flaw: str, **more: Any) -> None:
    """The flaw for 60 days, as a complex quest's consequence gives it (Vol. 2 Issue 1)."""
    body = {"name": flaw, "flaw": flaw, "ends": "date", **more}
    body["ends_on"] = (date.today() + timedelta(days=60)).isoformat()
    response = troupe.storyteller.client.post(f"/characters/{character_id}/conditions", json=body)
    assert response.status_code == 200, response.text


def sixty_days_on(session: Session, character_id: str) -> None:
    row = session.scalars(
        select(CharacterCondition).where(CharacterCondition.character_id == uuid.UUID(character_id))
    ).one()
    row.ends_on = date.today() - timedelta(days=1)
    session.flush()


def beast(troupe: Troupe, character_id: str) -> tuple[int, int, list[dict[str, Any]]]:
    state = view(troupe.player, character_id)
    return state["beast"]["value"], state["beast"]["start"], state["beast_from"]


# --- Conspicuous Consumption ----------------------------------------------------------


def test_each_evening_starts_with_its_beast_trait_and_says_why(troupe: Troupe) -> None:
    character_id = created(troupe, "Glutton", CONSPICUOUS)
    # Before the first tap, and after it.
    assert beast(troupe, character_id) == (1, 1, GIVEN)
    assert send(troupe.player, character_id, tap("blood", -1))["beast"]["value"] == 1
    assert beast(troupe, character_id) == (1, 1, GIVEN)
    [flaw] = view(troupe.player, character_id)["flaws"]["beast"]
    assert (flaw["name"], flaw["page"], flaw["start"], flaw["feeding"]) == (
        "Conspicuous Consumption",
        "261",
        1,
        1,
    )
    # One without the flaw starts with none.
    assert beast(troupe, created(troupe, "Sated")) == (0, 0, [])


def test_it_adds_to_other_starting_beast_traits_up_to_five(
    troupe: Troupe, session: Session
) -> None:
    character_id = created(troupe, "Diablerist", CONSPICUOUS)
    found = session.get_one(Character, uuid.UUID(character_id))
    play.add_beast(session, found, 2)
    assert beast(troupe, character_id)[0] == 3
    play.add_beast(session, found, 4)
    assert beast(troupe, character_id)[0] == 5


def test_a_tap_sent_again_and_undo_count_it_once(troupe: Troupe) -> None:
    character_id = created(troupe, "Resender", CONSPICUOUS)
    gained = tap("beast", 1)
    for _ in range(2):
        assert send(troupe.player, character_id, gained)["beast"]["value"] == 2
    back = {**tap(at=1), "kind": "undo", "tracker": "", "amount": 0, "undoes": gained["id"]}
    for _ in range(2):
        assert send(troupe.player, character_id, back)["beast"]["value"] == 1
    # The player takes it off by hand, and the page read again doesn't bring it back.
    send(troupe.player, character_id, tap("beast", -1, at=2))
    assert beast(troupe, character_id) == (0, 1, GIVEN)


def test_a_flaw_gained_or_lost_during_a_game_counts_from_the_next(
    troupe: Troupe, session: Session
) -> None:
    character_id = created(troupe, "Changing")
    send(troupe.player, character_id, tap("blood", -1))
    add_traits(troupe, character_id, CONSPICUOUS)
    assert beast(troupe, character_id) == (0, 0, [])
    reset(troupe.player, character_id)
    assert beast(troupe, character_id) == (1, 1, GIVEN)

    # Bought off before the next evening begins, it isn't counted that evening.
    drop(session, character_id, "Conspicuous Consumption")
    assert beast(troupe, character_id) == (0, 0, [])
    add_traits(troupe, character_id, CONSPICUOUS)

    # Bought off in the middle of one, tonight's trait stays.
    send(troupe.player, character_id, tap("blood", -1, at=1))
    drop(session, character_id, "Conspicuous Consumption")
    assert beast(troupe, character_id) == (1, 1, GIVEN)
    reset(troupe.player, character_id)
    assert beast(troupe, character_id) == (0, 0, [])


def test_check_in_begins_the_evening_and_twice_adds_nothing(
    troupe: Troupe, session: Session
) -> None:
    character_id = created(troupe, "Punctual", CONSPICUOUS)
    tonight = game(troupe)
    for _ in range(2):
        assert check_in(troupe.assistant, troupe, tonight, character_id).status_code == 200
        assert beast(troupe, character_id) == (1, 1, GIVEN)
    # Tonight's is settled at the door, whatever the sheet says after.
    drop(session, character_id, "Conspicuous Consumption")
    assert beast(troupe, character_id) == (1, 1, GIVEN)
    # Checked in again with nothing done since, the evening begins as the sheet is now.
    later = game(troupe, timedelta(hours=2))
    assert check_in(troupe.assistant, troupe, later, character_id).status_code == 200
    assert beast(troupe, character_id) == (0, 0, [])


def test_check_in_after_a_game_never_reset_starts_the_next(troupe: Troupe) -> None:
    character_id = created(troupe, "Forgetful", CONSPICUOUS)
    send(troupe.player, character_id, tap("beast", 3))
    tonight = game(troupe)
    assert check_in(troupe.assistant, troupe, tonight, character_id).status_code == 200
    assert view(troupe.player, character_id)["game"]["number"] == 2
    assert beast(troupe, character_id) == (1, 1, GIVEN)


def test_staff_see_it_on_an_npc_and_a_mortal_has_none(troupe: Troupe, session: Session) -> None:
    ghoul_eater = npc(troupe, "Mister Crumb", "Camarilla")
    put_trait(session, ghoul_eater, *CONSPICUOUS)
    state = view(troupe.storyteller, ghoul_eater)
    assert (state["beast"]["value"], state["beast_from"]) == (1, GIVEN)

    mortal = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/npcs", json={"name": "Porter", "wizard": False, "npc_kind": "mortal"}
    )
    assert mortal.status_code == 201, mortal.text
    porter = mortal.json()["id"]
    put_trait(session, porter, *CONSPICUOUS)
    state = view(troupe.storyteller, porter)
    assert not state["panels"]["beast"]
    assert (state["beast"]["value"], state["beast_from"]) == (0, [])


def test_it_counts_while_a_condition_gives_it(troupe: Troupe, session: Session) -> None:
    character_id = member(troupe)
    for_a_while(troupe, character_id, "Conspicuous Consumption")
    assert beast(troupe, character_id) == (1, 1, GIVEN)
    sixty_days_on(session, character_id)
    assert beast(troupe, character_id) == (0, 0, [])


# --- Notoriety ------------------------------------------------------------------------

LOST = {"name": "Notoriety", "page": "264"}


def lost(troupe: Troupe, character_id: str) -> tuple[Any, Any]:
    """As the Status tab and the sheet's Status card have it."""
    tab = view(troupe.player, character_id)["status"]["passives_lost"]
    return tab, status(troupe.player, character_id)["passives_lost"]


def test_notoriety_takes_fleeting_statuss_passive_bonuses(troupe: Troupe, session: Session) -> None:
    agnes = member(troupe)
    entitle(troupe, agnes, "Harpy")
    assert add(troupe.player, agnes, "Triumphant").status_code == 200
    assert lost(troupe, agnes) == (None, None)
    put_trait(session, agnes, "flaws", "Notoriety", 2)
    assert lost(troupe, agnes) == (LOST, LOST)
    # The status is still held, counted toward the cap and there to spend.
    state = view(troupe.player, agnes)["status"]
    triumphant = next(c for c in state["carried"] if c["name"] == "Triumphant")
    assert (triumphant["type"], triumphant["spendable"]) == ("Fleeting", True)
    spent = send(troupe.player, agnes, tap(triumphant["key"], -1))
    assert next(c for c in spent["status"]["carried"] if c["name"] == "Triumphant")["spent"]


def test_notoriety_for_sixty_days_holds_until_it_ends(troupe: Troupe, session: Session) -> None:
    agnes = member(troupe)
    for_a_while(troupe, agnes, "Notoriety")
    assert lost(troupe, agnes) == (LOST, LOST)
    # Its day has come, though the worker hasn't ended it yet; and once it has.
    sixty_days_on(session, agnes)
    assert lost(troupe, agnes) == (None, None)
    assert lasting_conditions.check_due(session, datetime.now(UTC)) == 1
    assert lost(troupe, agnes) == (None, None)


def test_a_hidden_conditions_flaw_is_not_given_away(troupe: Troupe) -> None:
    agnes = member(troupe)
    for_a_while(troupe, agnes, "Notoriety", hidden=True)
    for_a_while(troupe, agnes, "Conspicuous Consumption", hidden=True)
    assert lost(troupe, agnes) == (None, None)
    assert beast(troupe, agnes) == (0, 0, [])


def test_the_others_at_the_game_are_not_told(troupe: Troupe, session: Session) -> None:
    agnes, bram = member(troupe), member(troupe, "Bram")
    put_trait(session, bram, "flaws", "Notoriety", 2)
    assert add(troupe.player, bram, "Loyal").status_code == 200
    others = troupe.player.client.get(f"/characters/{agnes}/play/others")
    assert others.status_code == 200, others.text
    assert "Notoriety" not in others.text


def test_triumphant_feeds_no_easier_with_notoriety(troupe: Troupe, session: Session) -> None:
    agnes = member(troupe)
    found = session.get_one(Character, uuid.UUID(agnes))
    for name in ("Triumphant", "Warned"):
        assert add(troupe.player, agnes, name).status_code == 200
    assert sorted(downtimes.held_statuses(session, found)) == ["Triumphant", "Warned"]
    # Negative status isn't fleeting, so keeps what it does.
    for_a_while(troupe, agnes, "Notoriety")
    assert downtimes.held_statuses(session, found) == ["Warned"]
    sixty_days_on(session, agnes)
    assert sorted(downtimes.held_statuses(session, found)) == ["Triumphant", "Warned"]
