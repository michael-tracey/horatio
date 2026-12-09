"""An animal Retainer's benefits (issue #1383, MET: VTM Vol. II Issue 1 pp. 113–115):
picked up to its dots, only on an animal, raising its pools and health where the
book gives a number, and Species Alpha's followers, back one a month."""

from collections.abc import Callable
from datetime import date
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import retainers
from horatio.models import Retainer
from horatio.rules import animal_benefits
from horatio.rules.files import all_rule_set_files
from tests.api_helpers import Troupe, new_character
from tests.test_api_retainers import buy, put


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def with_rex(troupe: Troupe, dots: int = 3) -> str:
    """A character with Rex, a Retainer of `dots` bought on the sheet."""
    character_id = new_character(troupe, troupe.player)
    assert buy(troupe.player, character_id, "Retainers", "Rex", dots).status_code == 200
    return character_id


def rex(**fields: Any) -> dict[str, Any]:
    return {"name": "Rex", "dots": 3, "animal": True, **fields}


def saved_rex(troupe: Troupe, character_id: str, **fields: Any) -> dict[str, Any]:
    response = put(troupe.player, character_id, [rex(**fields)])
    assert response.status_code == 200, response.text
    found: dict[str, Any] = response.json()["retainers"][0]
    return found


def test_the_book_has_seventeen_benefits_at_one_two_and_three_points() -> None:
    known = animal_benefits.benefits()
    by_points = {p: [b.name for b in known.values() if b.points == p] for p in (1, 2, 3)}

    assert by_points[1] == ["Brawny", "Ferocious", "Fleet", "Huge", "Imposing", "Stealthy"]
    assert by_points[2] == [
        "Aquatic Combatant",
        "Burrowing",
        "Climbing",
        "Grappler",
        "Hardened",
        "Natural Weapons",
    ]
    assert by_points[3] == [
        "Ambush Predator",
        "Combat Mount",
        "Elusive",
        "Intelligent",
        "Species Alpha",
    ]
    # Rules data of its own, not a rule set to load.
    assert animal_benefits.BENEFITS_FILE not in list(all_rule_set_files())
    # The book's own samples spend their rating exactly (p. 116).
    assert animal_benefits.points(["Intelligent", "Stealthy", "Fleet"]) == 5
    assert animal_benefits.points(["Natural Weapons", "Ferocious", "Hardened"]) == 5


def test_benefits_cost_up_to_the_retainers_dots(troupe: Troupe) -> None:
    character_id = with_rex(troupe)

    found = saved_rex(troupe, character_id, benefits=["Fleet", "Climbing"])

    assert [b["name"] for b in found["benefits"]] == ["Fleet", "Climbing"]
    assert all(b["in_effect"] for b in found["benefits"])
    assert (found["benefit_points"], found["benefits_over"]) == (3, 0)
    body = troupe.player.client.get(f"/characters/{character_id}/retainers").json()
    assert [b["name"] for b in body["animal_benefits"]][:3] == ["Brawny", "Ferocious", "Fleet"]

    refused = put(troupe.player, character_id, [rex(benefits=["Fleet", "Climbing", "Huge"])])
    assert refused.status_code == 422
    assert "cost 4 points, more than its 3 dots" in refused.json()["detail"]


@pytest.mark.parametrize(
    ("fields", "says"),
    [
        ({"animal": False, "benefits": ["Fleet"]}, "Only an animal Retainer"),
        ({"benefits": ["Venomous"]}, "Venomous is not an animal benefit"),
        ({"benefits": ["Fleet", "Fleet"]}, "takes each benefit once"),
    ],
)
def test_benefits_are_the_books_once_each_on_an_animal_only(
    troupe: Troupe, fields: dict[str, Any], says: str
) -> None:
    character_id = with_rex(troupe)

    refused = put(troupe.player, character_id, [rex(**fields)])

    assert refused.status_code == 422
    assert says in refused.json()["detail"]


def test_a_benefits_number_shows_in_the_retainers_pools_and_health(troupe: Troupe) -> None:
    character_id = with_rex(troupe)

    found = saved_rex(troupe, character_id, specialties=["Stealth"], benefits=["Huge", "Stealthy"])

    # Huge: 2 more health levels (p. 114); Stealthy: +3 to Stealth, on top of the
    # specialty's +5 (core p. 105).
    assert (found["pool"], found["health"]) == (6, 5)
    assert [(b["label"], b["pool"]) for b in found["bonuses"]] == [("Stealth", 6 + 5 + 3)]
    state = troupe.player.client.get(f"/characters/{character_id}/play").json()
    assert [(r["name"], r["health"]["most"]) for r in state["retainers"]] == [("Rex", 5)]

    hardened = saved_rex(troupe, character_id, benefits=["Hardened"])
    assert hardened["health"] == 3
    assert [(b["label"], b["pool"]) for b in hardened["bonuses"]] == [
        ("Defending against Brawl or Melee", 9),
        ("Defending against Ranged", 7),
    ]


def test_lowering_its_dots_asks_which_benefits_go(troupe: Troupe) -> None:
    character_id = with_rex(troupe)
    saved_rex(troupe, character_id, benefits=["Fleet", "Climbing"])

    lowered = buy(troupe.player, character_id, "Retainers", "Rex", 2)
    assert lowered.status_code == 200, lowered.text

    found = troupe.player.client.get(f"/characters/{character_id}/retainers").json()
    [rex_now] = found["retainers"]
    # Until the player chooses, those picked first that fit count.
    assert [(b["name"], b["in_effect"]) for b in rex_now["benefits"]] == [
        ("Fleet", True),
        ("Climbing", False),
    ]
    assert rex_now["benefits_over"] == 1
    # Saving it as it stands asks the player to choose.
    kept = put(troupe.player, character_id, [rex(dots=2, benefits=["Fleet", "Climbing"])])
    assert kept.status_code == 422
    assert "choose which go" in kept.json()["detail"]
    chosen = put(troupe.player, character_id, [rex(dots=2, benefits=["Climbing"])])
    assert chosen.status_code == 200, chosen.text
    assert chosen.json()["retainers"][0]["benefits_over"] == 0


def test_species_alphas_followers_are_lost_and_come_back(troupe: Troupe) -> None:
    character_id = with_rex(troupe)
    found = saved_rex(troupe, character_id, benefits=["Species Alpha"])
    assert found["followers"] == {"most": 2, "here": 2, "next_on": None}
    retainer_id = found["id"]
    url = f"/characters/{character_id}/retainers/{retainer_id}/followers"

    once = troupe.player.client.post(url, json={"lost": True})
    assert once.status_code == 200, once.text
    followers = once.json()["retainers"][0]["followers"]
    assert followers["here"] == 1
    # Back a calendar month after it was lost.
    away = (date.fromisoformat(followers["next_on"]) - date.today()).days
    assert 27 <= away <= 32
    twice = troupe.player.client.post(url, json={"lost": True}).json()
    assert twice["retainers"][0]["followers"]["here"] == 0
    assert troupe.player.client.post(url, json={"lost": True}).status_code == 409

    back = troupe.player.client.post(url, json={"lost": False}).json()
    assert back["retainers"][0]["followers"]["here"] == 1
    log = troupe.player.client.get(f"/characters/{character_id}/log").json()
    actions = [e["action"] for e in log]
    assert actions.count("retainer.follower_lost") == 2
    assert "retainer.follower_back" in actions


def test_a_retainer_without_species_alpha_has_no_followers(troupe: Troupe) -> None:
    character_id = with_rex(troupe)
    found = saved_rex(troupe, character_id, benefits=["Fleet"])

    assert found["followers"] is None
    refused = troupe.player.client.post(
        f"/characters/{character_id}/retainers/{found['id']}/followers", json={"lost": True}
    )
    assert refused.status_code == 409


def test_followers_come_back_one_a_month() -> None:
    # Two lost the same day: one back a month on, the other a month after that.
    assert retainers.replaced(["2027-01-31", "2027-01-31"]) == [
        date(2027, 2, 28),
        date(2027, 3, 28),
    ]
    # One lost after the first is back waits only its own month.
    assert retainers.replaced(["2027-01-01", "2027-03-10"]) == [
        date(2027, 2, 1),
        date(2027, 4, 10),
    ]


def test_followers_here_count_those_not_yet_back(session: Session) -> None:
    row = Retainer(
        name="Rex",
        dots=3,
        animal=True,
        animal_benefits=["Species Alpha"],
        followers_lost=["2027-01-01", "2027-01-01"],
    )
    listed = retainers.Listed(row, "Rex", 3, bought=True)

    assert retainers.followers(listed, date(2027, 1, 15)) == retainers.Followers(
        2, 0, date(2027, 2, 1)
    )
    assert retainers.followers(listed, date(2027, 2, 1)) == retainers.Followers(
        2, 1, date(2027, 3, 1)
    )
    assert retainers.followers(listed, date(2027, 3, 1)) == retainers.Followers(2, 2, None)
    # Below the dots Species Alpha costs, it gives none.
    assert (
        retainers.followers(retainers.Listed(row, "Rex", 2, bought=True), date(2027, 1, 2)) is None
    )
