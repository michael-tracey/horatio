"""On an NPC the rules warn, never refuse; a player's character is refused as before
(issue #1411)."""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from tests.api_helpers import Person, Troupe, new_character, sign_up
from tests.test_api_character_backup import built, exported, review, sheet
from tests.test_api_npc_gifts import given
from tests.test_api_npcs_titles import make_npc, rate
from tests.test_api_troupe_import import by_name, run, troupe_zip
from tests.test_api_troupe_import import review as review_zip

pytestmark = pytest.mark.usefixtures("without_bank")

CALM_HEART = "Brujah cannot take Calm Heart (True Brujah can). (p. 249)"
ROYALTY = "Ventrue Royalty is only for Ventrue. (Vol. 2 Issue 1, p. 44)"


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def tally(person: Person, npc_id: str) -> dict[str, Any]:
    response = person.client.get(f"/characters/{npc_id}/npc/tally")
    assert response.status_code == 200, response.text
    return response.json()


def broken(person: Person, npc_id: str) -> dict[tuple[str, str], str]:
    return {(b["category"], b["name"]): b["message"] for b in tally(person, npc_id)["broken"]}


def rule_breaking_npc(troupe: Troupe, name: str = "Margrave Ulm") -> str:
    """A Brujah NPC with a merit Brujah can't take, another clan's merit, Brawl past
    the skills' highest of 10 and Dodge past the usual 5, a technique without its
    disciplines, and more than 7 points of merits."""
    npc = make_npc(troupe, name)["id"]
    for category, trait, rating in (
        ("clan", "Brujah", None),
        ("merits", "Calm Heart", 1),
        ("merits", "Ventrue Royalty", 2),
        ("merits", "Iron Will", 3),
        ("merits", "Lucky", 2),
        ("skills", "Brawl", 12),
        ("skills", "Dodge", 6),
        ("techniques", "An Da Shealladh", 1),
    ):
        response = rate(troupe.storyteller, npc, category, trait, rating)
        assert response.status_code == 200, f"{trait}: {response.text}"
    return npc


def test_staff_give_an_npc_what_the_rules_refuse_and_are_told_each_rule_it_breaks(
    troupe: Troupe,
) -> None:
    npc = rule_breaking_npc(troupe)

    found = broken(troupe.assistant, npc)

    assert found[("merits", "Calm Heart")] == CALM_HEART
    assert found[("merits", "Ventrue Royalty")] == ROYALTY
    assert found[("techniques", "An Da Shealladh")].startswith("An Da Shealladh needs Dementation")
    assert found[("skills", "Brawl")] == "Brawl is rated 12; the rules allow at most 5."
    assert found[("skills", "Dodge")] == "Dodge is rated 6; the rules allow at most 5."
    assert found[("merits", "")] == "Its merits come to 8 points; a character holds at most 7."
    # The sheet says so too, as it does for any character.
    problems = troupe.storyteller.client.get(f"/characters/{npc}/sheet").json()["problems"]
    assert {p["message"] for p in problems} >= {CALM_HEART, ROYALTY}


def test_the_tally_still_costs_every_trait_as_it_is(troupe: Troupe) -> None:
    npc = rule_breaking_npc(troupe)

    lines = {line["name"]: line for line in tally(troupe.storyteller, npc)["lines"]}

    # A rule-breaking pick is counted, not left out: Brawl past the skills' 10 too.
    assert lines["Calm Heart"]["cost"] == 1
    assert lines["Ventrue Royalty"]["cost"] == 2
    assert lines["Brawl"]["cost"] is not None
    assert lines["Brawl"]["rating"] == 12


def test_an_npc_in_order_breaks_no_rule(troupe: Troupe) -> None:
    npc = make_npc(troupe, "Steward Pell")["id"]
    rate(troupe.storyteller, npc, "clan", "Brujah", None)
    rate(troupe.storyteller, npc, "backgrounds", "Generation", 1)
    rate(troupe.storyteller, npc, "skills", "Brawl", 5)

    assert tally(troupe.storyteller, npc)["broken"] == []
    # Putting it back in order clears the warning.
    rate(troupe.storyteller, npc, "skills", "Brawl", 7)
    assert ("skills", "Brawl") in broken(troupe.storyteller, npc)
    rate(troupe.storyteller, npc, "skills", "Brawl", 4)
    assert tally(troupe.storyteller, npc)["broken"] == []


def test_an_npcs_ratings_still_end_and_its_merits_keep_their_points(troupe: Troupe) -> None:
    npc = make_npc(troupe, "Warden Ossory")["id"]

    assert rate(troupe.storyteller, npc, "skills", "Brawl", 20).status_code == 200
    assert rate(troupe.storyteller, npc, "skills", "Brawl", 21).status_code == 422
    # A merit is worth what it is: Acute Sense is always 1 point, not a rating to raise.
    assert rate(troupe.storyteller, npc, "merits", "Acute Sense", 3).status_code == 422


def test_the_rest_of_the_app_reads_a_rule_breaking_npc(troupe: Troupe) -> None:
    npc = rule_breaking_npc(troupe)
    st = troupe.storyteller.client

    for path in ("sheet", "play", "play/reference", "badge", "backup", "backup/sheet"):
        response = st.get(f"/characters/{npc}/{path}")
        assert response.status_code == 200, f"{path}: {response.text}"
    brawl = next(
        t for t in st.get(f"/characters/{npc}/sheet").json()["traits"] if t["name"] == "Brawl"
    )
    assert brawl["rating"] == 12


def test_a_players_character_is_still_refused_what_an_npc_is_given(troupe: Troupe) -> None:
    character_id = new_character(troupe, troupe.player, clan="Brujah")
    troupe.custodian.client.post(
        f"/characters/{character_id}/xp", json={"amount": 100, "reason": "Test"}
    )

    def take(category: str, name: str, rating: int) -> Any:
        return troupe.player.client.put(
            f"/characters/{character_id}/traits",
            json={"category": category, "name": name, "rating": rating},
        )

    calm = take("merits", "Calm Heart", 1)
    assert (calm.status_code, calm.json()["detail"]) == (409, CALM_HEART)
    royalty = take("merits", "Ventrue Royalty", 2)
    assert (royalty.status_code, royalty.json()["detail"]) == (409, ROYALTY)
    dodge = take("skills", "Dodge", 6)
    assert (dodge.status_code, dodge.json()["detail"]) == (422, "Dodge cannot go above 5.")
    assert take("techniques", "An Da Shealladh", 1).status_code == 409
    held = {
        t["name"]
        for t in troupe.player.client.get(f"/characters/{character_id}/sheet").json()["traits"]
    }
    assert not held & {"Calm Heart", "Ventrue Royalty", "Dodge", "An Da Shealladh"}
    # Only an NPC has a tally to warn in.
    assert troupe.player.client.get(f"/characters/{character_id}/npc/tally").status_code == 409


def test_a_rule_breaking_npc_comes_through_an_export_and_import(troupe: Troupe) -> None:
    npc = rule_breaking_npc(troupe, "Margrave Ulm")
    other = troupe.custodian.client.post(
        "/troupes", json={"name": "Court of Brine", "lead_handle": troupe.storyteller.handle}
    ).json()["id"]
    content = troupe_zip(troupe, which="npcs")

    assert (
        by_name(review_zip(troupe.storyteller, other, content))["Margrave Ulm"]["outcome"] == "new"
    )
    done = run(troupe.storyteller, other, content)

    assert done.status_code == 201, done.text
    copy = by_name(done.json())["Margrave Ulm"]["character_id"]
    assert sheet(troupe.storyteller, copy) == sheet(troupe.storyteller, npc)
    assert ("skills", "Brawl") in broken(troupe.storyteller, copy)


def test_a_players_backup_past_the_highest_rating_is_still_refused(troupe: Troupe) -> None:
    document = exported(troupe.player, built(troupe, troupe.player))
    brawl = next(t for t in document["traits"] if t["name"] == "Brawl")
    brawl["rating"] = 12

    response = review(sign_up(troupe.client_for, "heir"), document)

    assert response.status_code == 200, response.text
    cannot = [i for p in response.json()["parts"] for i in p["items"] if i["status"] == "cannot"]
    assert [(i["label"], i["reason"]) for i in cannot] == [
        ("Skills: Brawl", "Skills go no higher than 10.")
    ]


def test_a_rule_breaking_npc_can_still_be_given_to_a_player(troupe: Troupe) -> None:
    npc = rule_breaking_npc(troupe)
    heir = sign_up(troupe.client_for, "heir")

    given(troupe.storyteller, npc, heir)

    traits = heir.client.get(f"/characters/{npc}/sheet").json()["traits"]
    assert next(t for t in traits if t["name"] == "Brawl")["rating"] == 12
