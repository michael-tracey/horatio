"""An NPC's specialisations and the troupe's own lists (issue #1360). Staff are offered
the list and may name their own, unless the troupe holds its NPCs to its lists as it
does its player characters."""

import uuid
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import influence
from horatio.models import Character
from tests.api_helpers import Person, Troupe
from tests.test_api_npcs_titles import make_npc

ELITE = "influence_elite_specializations"
LORE = "lore_specializations"
REFUSED = "This troupe's Influence: Elite are: Finance, Police."


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def rate(
    person: Person, npc: str, category: str, name: str, detail: str = "", rating: int = 1
) -> Any:
    return person.client.put(
        f"/characters/{npc}/npc/ratings",
        json={"category": category, "name": name, "detail": detail, "rating": rating},
    )


def elite(person: Person, npc: str) -> dict[str, Any]:
    kinds = person.client.get(f"/characters/{npc}/specializations").json()
    return next(k for k in kinds if k["category"] == ELITE)


def listed(troupe: Troupe) -> str:
    """An NPC with Influences: The Elite, in a troupe with its own list for it."""
    staff = troupe.storyteller
    path = f"/troupes/{troupe.id}/specializations/{ELITE}"
    assert staff.client.put(path, json={"names": ["Police", "Finance"]}).status_code == 200
    npc: str = make_npc(troupe)["id"]
    assert rate(staff, npc, "backgrounds", "Influences: The Elite", rating=3).status_code == 200
    return npc


def held_to_lists(troupe: Troupe, on: bool) -> Any:
    return troupe.storyteller.client.put(
        f"/troupes/{troupe.id}/npc-specializations", json={"on": on}
    )


def test_by_default_staff_are_offered_the_list_and_may_name_their_own(troupe: Troupe) -> None:
    staff = troupe.storyteller
    npc = listed(troupe)

    kind = elite(staff, npc)
    assert (kind["options"], kind["from_troupe"], kind["custom"]) == (
        ["Finance", "Police"],
        True,
        True,
    )
    assert rate(staff, npc, ELITE, "Custom", "Police").status_code == 200
    own = rate(staff, npc, ELITE, "Custom", "Legal")
    assert own.status_code == 200, own.text
    # Free text still needs words.
    assert rate(staff, npc, ELITE, "Custom").status_code == 422
    assert [h["detail"] for h in elite(staff, npc)["held"]] == ["Legal", "Police"]


def test_held_to_the_lists_an_npc_chooses_from_them_as_a_player_does(troupe: Troupe) -> None:
    staff = troupe.storyteller
    npc = listed(troupe)
    rate(staff, npc, ELITE, "Custom", "Legal")
    assert (
        troupe.assistant.client.put(
            f"/troupes/{troupe.id}/npc-specializations", json={"on": True}
        ).status_code
        == 403
    )

    switched = held_to_lists(troupe, True)

    assert switched.status_code == 200, switched.text
    assert switched.json()["npcs_choose_from_lists"] is True
    kind = elite(staff, npc)
    assert (kind["options"], kind["from_troupe"], kind["custom"]) == (
        ["Finance", "Police"],
        True,
        False,
    )
    refused = rate(staff, npc, ELITE, "Custom", "Shipping")
    assert refused.status_code == 409
    assert refused.json()["detail"] == REFUSED
    assert rate(staff, npc, ELITE, "Custom", "Finance").status_code == 200
    # What it held already stays, and keeps its dot.
    assert [h["detail"] for h in elite(staff, npc)["held"]] == ["Finance", "Legal"]
    assert rate(staff, npc, ELITE, "Custom", "Legal").status_code == 200
    # Renaming one to something off the list is refused too.
    renamed = staff.client.put(
        f"/characters/{npc}/npc/detail",
        json={"category": ELITE, "name": "Custom", "detail": "Finance", "to": "Shipping"},
    )
    assert renamed.status_code == 409
    assert renamed.json()["detail"] == REFUSED
    # A kind with no list of the troupe's keeps the catalogue and free text.
    rate(staff, npc, "skills", "Lore", rating=2)
    assert rate(staff, npc, LORE, "Custom", "The Sabbat").status_code == 200

    assert held_to_lists(troupe, False).json()["npcs_choose_from_lists"] is False
    assert rate(staff, npc, ELITE, "Custom", "Shipping").status_code == 200


def test_a_pick_from_the_list_counts_in_the_npcs_influence(
    troupe: Troupe, session: Session
) -> None:
    staff = troupe.storyteller
    npc = listed(troupe)
    held_to_lists(troupe, True)

    assert rate(staff, npc, ELITE, "Custom", "Police").status_code == 200

    character = session.get_one(Character, uuid.UUID(npc))
    standing = influence.standings(session, character)["elite"]
    assert (standing.rating, standing.held) == (3, ["Police"])
