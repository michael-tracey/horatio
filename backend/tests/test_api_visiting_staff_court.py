"""Staff of a troupe a character visits see the character, not its home troupe's court
(#1289): who holds the home troupe's titles, who could be a patron there, and who else
is at its games are for its player and the home troupe's staff."""

from collections.abc import Callable

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from tests.api_helpers import Person, Troupe, backstory_optional, sign_up
from tests.test_api_sect_status import entitle, member, npc


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture
def other(client_for: Callable[[], TestClient]) -> Person:
    return sign_up(client_for, "other")


def visiting(troupe: Troupe, other: Person) -> tuple[str, str, str]:
    """Agnes, at home in the troupe and visiting Second City, whose lead (the stranger)
    has no role in the home troupe; Elena, another player's PC at home there; and
    Vasquez, the home troupe's Prince, an NPC."""
    made = troupe.custodian.client.post(
        "/troupes", json={"name": "Second City", "lead_handle": troupe.stranger.handle}
    )
    assert made.status_code == 201, made.text
    second = made.json()["id"]
    backstory_optional(troupe.session, second)
    agnes = member(troupe)
    elena = member(troupe, "Elena", player=other)
    vasquez = npc(troupe, "Prince Vasquez", "Camarilla")
    entitle(troupe, vasquez, "Prince")
    joined = troupe.player.client.post(f"/characters/{agnes}/troupes", json={"troupe_id": second})
    assert joined.status_code in (200, 201), joined.text
    return agnes, elena, vasquez


def holders(person: Person, character_id: str) -> dict[str, list[str]]:
    response = person.client.get(f"/characters/{character_id}/titles")
    assert response.status_code == 200, response.text
    return {c["name"]: c["holders"] for c in response.json()["choices"] if c["holders"]}


def names(person: Person, path: str) -> list[str]:
    response = person.client.get(path)
    assert response.status_code == 200, response.text
    return sorted(c["name"] for c in response.json())


def test_staff_of_a_visited_troupe_see_the_character_not_its_home_court(
    troupe: Troupe, other: Person
) -> None:
    agnes, elena, vasquez = visiting(troupe, other)
    visitor = troupe.stranger
    assert visitor.client.get(f"/troupes/{troupe.id}/whos-who").status_code == 403
    # They see Agnes herself.
    assert visitor.client.get(f"/characters/{agnes}").status_code == 200
    titles = visitor.client.get(f"/characters/{agnes}/titles")
    assert titles.status_code == 200, titles.text
    assert "Prince" in {c["name"] for c in titles.json()["choices"]}

    # Not who holds the home troupe's titles, who could be a patron there, or who
    # else is at her games.
    assert holders(visitor, agnes) == {}
    assert names(visitor, f"/characters/{agnes}/status/patrons") == []
    assert names(visitor, f"/characters/{agnes}/play/others") == []
    assert names(visitor, f"/characters/{agnes}/play/targets") == []
    for other_id in (elena, vasquez):
        found = visitor.client.get(f"/characters/{agnes}/play/others/{other_id}")
        assert found.status_code == 404, found.text

    # Her player and the home troupe's staff still do.
    for person in (troupe.player, troupe.lead):
        assert holders(person, agnes) == {"Prince": ["Prince Vasquez"]}
        assert names(person, f"/characters/{agnes}/status/patrons") == [
            "Elena",
            "Prince Vasquez",
        ]
        assert names(person, f"/characters/{agnes}/play/others") == ["Elena", "Prince Vasquez"]
        assert names(person, f"/characters/{agnes}/play/targets") == ["Elena", "Prince Vasquez"]
        seen = person.client.get(f"/characters/{agnes}/play/others/{vasquez}")
        assert seen.status_code == 200, seen.text
