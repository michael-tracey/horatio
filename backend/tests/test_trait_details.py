"""Merits and flaws whose effect turns on a particular take a detail (issue #1412):
whom Intolerance is of, the skill Cursed is tied to. It is chosen when the trait is
taken; a character that has one without it keeps it, and its sheet asks for it."""

import uuid
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio.badges import visible_to_others, wording
from horatio.models import Character
from horatio.reference import Sheet, effects
from horatio.rules.files import DATA_DIR, load_rule_set
from tests.api_helpers import Person, Troupe, new_character
from tests.test_api_badges import give
from tests.test_api_creation import creating


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def rules() -> Any:
    return load_rule_set(DATA_DIR / "bns_met_vampire.toml")


def test_the_detail_check_names_the_merits_and_flaws_the_catalogue_marks() -> None:
    """The traits' `requires_specialization` is the one list; the checks must agree."""
    for category in ("merits", "flaws"):
        marked = {
            name
            for (c, name), t in rules().traits.items()
            if c == category and t.properties.get("requires_specialization")
        }
        [check] = [c for c in rules().checks if c.key == f"{category}/needs-detail"]
        assert check.step == category
        assert check.requires is not None
        named = next(set(c["not"]["self"]["names"]) for c in check.requires["any_of"] if "not" in c)
        assert named == marked, category


def test_the_catalogue_says_what_to_ask(troupe: Troupe) -> None:
    catalogue = troupe.player.client.get("/rules/vampire").json()
    found = {(t["category"], t["name"]): t for t in catalogue["traits"]}

    intolerance = found[("flaws", "Intolerance")]
    assert intolerance["needs_detail"] is True
    assert intolerance["detail_asks"].startswith("Intolerant of whom")
    assert intolerance["detail_example"] == "Tremere"
    acute = found[("merits", "Acute Sense")]
    assert (acute["needs_detail"], acute["choices"]) == (
        True,
        ["Hearing", "Sight", "Smell", "Taste", "Touch"],
    )
    # Skills keep their own flag, and a merit with no particular asks nothing.
    assert "needs_detail" not in found[("skills", "Crafts")]
    assert "needs_detail" not in found[("merits", "Rugged")]


def needs(troupe: Troupe, character_id: str) -> list[dict[str, str]]:
    response = troupe.player.client.get(f"/characters/{character_id}/creation")
    assert response.status_code == 200, response.text
    return [n for n in response.json()["needs"] if n["step"] in ("merits", "flaws")]


def test_the_merits_and_flaws_step_asks_for_the_detail(troupe: Troupe) -> None:
    building = creating(troupe)
    url = f"/characters/{building}/creation/categories/flaws"
    saved = troupe.player.client.put(url, json={"picks": [{"name": "Intolerance"}]})
    assert saved.status_code == 200, saved.text
    assert needs(troupe, building) == [
        {"step": "flaws", "message": "Intolerance needs its detail: say whom or what it is about."}
    ]

    saved = troupe.player.client.put(
        url, json={"picks": [{"name": "Intolerance", "detail": "Tremere"}]}
    )
    assert saved.status_code == 200, saved.text
    assert needs(troupe, building) == []


def test_a_finished_character_without_the_detail_keeps_working(troupe: Troupe) -> None:
    """One that took Intolerance before it asked whom: the trait stays, the sheet
    notes it, other changes go through, and the player fills it in."""
    character_id = new_character(troupe, troupe.player)
    give(troupe, character_id, ("flaws", "Intolerance", None, ""))
    client = troupe.player.client

    sheet = client.get(f"/characters/{character_id}/sheet").json()
    [problem] = [p for p in sheet["problems"] if p["name"] == "Intolerance"]
    assert (problem["strength"], problem["message"]) == (
        "note",
        "Intolerance needs its detail: say whom or what it is about.",
    )
    other = client.put(
        f"/characters/{character_id}/traits",
        json={"category": "merits", "name": "Rugged", "rating": 3},
    )
    assert other.status_code == 200, other.text

    named = client.put(
        f"/characters/{character_id}/traits/detail",
        json={"category": "flaws", "name": "Intolerance", "detail": "Tremere"},
    )
    assert named.status_code == 200, named.text
    held = [(t["name"], t["detail"]) for t in named.json()["traits"] if t["category"] == "flaws"]
    assert held == [("Intolerance", "Tremere")]
    assert not [p for p in named.json()["problems"] if p["name"] == "Intolerance"]


def test_the_pool_change_names_the_detail() -> None:
    rule_set = rules()

    def when(name: str, category: str, *details: str) -> list[str | None]:
        sheet = Sheet()
        for detail in details or ("",):
            sheet.add(category, category.title(), name, 1, rule_set, detail=detail)
        return [e.when for e in effects(sheet, {}) if e.source == name]

    assert when("Intolerance", "flaws", "Tremere") == ["forced to work with Tremere"]
    assert when("Intolerance", "flaws") == ["forced to work with someone you're intolerant of"]
    assert when("Cursed", "flaws", "Occult", "Melee") == [
        "with Occult or Melee, while the curse is triggered"
    ]
    assert when("Spellslinger", "merits", "Lure of Flames") == ["attacking with Lure of Flames"]
    assert when("Power Object", "merits") == [
        "with your Power Object's skill, while you hold or wear it"
    ]


def test_pied_piper_says_which_animals_on_the_badge() -> None:
    said = rules().traits[("flaws", "Pied Piper")].properties["visible"]
    assert wording(said, "Rats") == "Animals flock to them (Pied Piper: Rats)"
    assert wording(said, "") == "Animals flock to them (Pied Piper)"


def test_to_the_manor_born_gives_its_code_to_its_code_of_honor(troupe: Troupe) -> None:
    """The code of the player's choosing is To the Manor Born's detail, and the Code of
    Honor it gives takes it: named once, filled in later moves the grant with it."""
    character_id = new_character(troupe, troupe.player, clan="Ventrue: Crusader")
    give(troupe, character_id, ("merits", "To the Manor Born", 1, ""))
    client = troupe.player.client

    def held(sheet: dict[str, Any]) -> list[tuple[str, str]]:
        return sorted(
            (t["name"], t["detail"])
            for t in sheet["traits"]
            if t["name"] in ("Code of Honor", "To the Manor Born") and t["rating"]
        )

    # Changed through the sheet, so its grants are brought into line.
    named = client.put(
        f"/characters/{character_id}/traits/detail",
        json={"category": "merits", "name": "To the Manor Born", "detail": "Never lie"},
    )
    assert named.status_code == 200, named.text
    assert held(named.json()) == [
        ("Code of Honor", "Never lie"),
        ("To the Manor Born", "Never lie"),
    ]
    # The given Code of Honor has its detail, so neither asks for one.
    assert not [p for p in named.json()["problems"] if "needs its detail" in p["message"]]


def test_an_optional_detail_is_asked_but_never_needed(troupe: Troupe) -> None:
    catalogue = troupe.player.client.get("/rules/vampire").json()
    [power] = [t for t in catalogue["traits"] if t["name"] == "Infernal Power"]
    assert (power.get("needs_detail"), power["detail_asks"]) == (None, "Which infernal gift?")

    character_id = new_character(troupe, troupe.player)
    give(troupe, character_id, ("merits", "Infernal Power", 3, ""))
    sheet = troupe.player.client.get(f"/characters/{character_id}/sheet").json()
    assert not [p for p in sheet["problems"] if p["name"] == "Infernal Power"]
    building = creating(troupe)
    saved = troupe.player.client.put(
        f"/characters/{building}/creation/categories/merits",
        json={"picks": [{"name": "Infernal Power"}]},
    )
    assert saved.status_code == 200, saved.text
    assert needs(troupe, building) == []


def test_a_dark_secret_stays_off_what_others_see(troupe: Troupe) -> None:
    """On the sheet, for its player and staff; never on the badge or to another player."""
    character_id = new_character(troupe, troupe.player)
    give(troupe, character_id, ("flaws", "Dark Secret", 1, "Sold her sire"))
    assert "visible" not in rules().traits[("flaws", "Dark Secret")].properties

    sheet = troupe.player.client.get(f"/characters/{character_id}/sheet").json()
    assert ("Dark Secret", "Sold her sire") in [(t["name"], t["detail"]) for t in sheet["traits"]]
    other = troupe.stranger.client.get(f"/characters/{character_id}/sheet")
    assert other.status_code == 404
    # What the badge and Who's Who say others can see or sense.
    character = troupe.session.get_one(Character, uuid.UUID(character_id))
    assert visible_to_others(troupe.session, [character])[character.id] == []


# --- Who fills in a missing detail (#1433) --------------------------------------------


def accepted(troupe: Troupe) -> str:
    """A player's character, accepted into the troupe as its home."""
    character_id = new_character(troupe, troupe.player)
    request = troupe.player.client.post(
        f"/characters/{character_id}/home-troupe", json={"troupe_id": troupe.id}
    ).json()
    approved = troupe.lead.client.post(f"/approvals/{request['id']}/approve", json={})
    assert approved.status_code == 200, approved.text
    return character_id


def npc(troupe: Troupe) -> str:
    response = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/npcs", json={"name": "Prince Vasquez"}
    )
    assert response.status_code == 201, response.text
    npc_id: str = response.json()["id"]
    return npc_id


def fill_in(person: Person, character_id: str, name: str, detail: str) -> Any:
    return person.client.put(
        f"/characters/{character_id}/traits/detail",
        json={"category": "flaws", "name": name, "detail": detail},
    )


def flaws(response: Any) -> list[tuple[str, str]]:
    assert response.status_code == 200, response.text
    return sorted(
        (t["name"], t["detail"]) for t in response.json()["traits"] if t["category"] == "flaws"
    )


def missing(sheet: dict[str, Any]) -> list[tuple[str, str | None]]:
    return [(p["name"], p["key"]) for p in sheet["problems"] if "needs its detail" in p["message"]]


def test_the_sheet_says_which_check_asks_for_the_detail(troupe: Troupe) -> None:
    character_id = accepted(troupe)
    give(troupe, character_id, ("flaws", "Haunted", 1, ""), ("merits", "Acute Sense", 1, ""))
    sheet = troupe.player.client.get(f"/characters/{character_id}/sheet").json()
    assert sorted(missing(sheet)) == [
        ("Acute Sense", "merits/needs-detail"),
        ("Haunted", "flaws/needs-detail"),
    ]


def test_the_player_fills_in_a_missing_detail_once(troupe: Troupe) -> None:
    character_id = accepted(troupe)
    give(troupe, character_id, ("flaws", "Haunted", 1, ""))

    filled = fill_in(troupe.player, character_id, "Haunted", "Her drowned sister")

    assert flaws(filled) == [("Haunted", "Her drowned sister")]
    assert missing(filled.json()) == []
    # Once it is set, changing it is the staff's (by exception), not this.
    again = fill_in(troupe.player, character_id, "Haunted", "Someone else")
    assert again.status_code == 409
    assert again.json()["detail"] == "Haunted already has its detail: Her drowned sister."


@pytest.mark.parametrize("who", ["lead", "storyteller", "assistant"])
def test_home_troupe_staff_fill_in_a_players_missing_detail(troupe: Troupe, who: str) -> None:
    character_id = accepted(troupe)
    give(troupe, character_id, ("flaws", "Prey Exclusion", 1, ""))

    filled = fill_in(getattr(troupe, who), character_id, "Prey Exclusion", "Children")

    assert flaws(filled) == [("Prey Exclusion", "Children")]
    assert missing(filled.json()) == []
    # The player is told, as when staff give a trait.
    said = [n["summary"] for n in troupe.player.client.get("/notifications").json()["items"]]
    assert any("filled in Agnes's Prey Exclusion: Children" in s for s in said), said


def test_staff_never_change_a_detail_already_set_this_way(troupe: Troupe) -> None:
    character_id = accepted(troupe)
    give(troupe, character_id, ("flaws", "Haunted", 1, "Her drowned sister"))

    changed = fill_in(troupe.storyteller, character_id, "Haunted", "Someone else")

    assert changed.status_code == 409
    assert changed.json()["detail"] == "Haunted already has its detail: Her drowned sister."


def test_staff_fill_in_only_once_it_is_their_troupes(troupe: Troupe) -> None:
    """Before a home troupe accepts it, the character is its player's alone."""
    character_id = new_character(troupe, troupe.player)
    give(troupe, character_id, ("flaws", "Haunted", 1, ""))

    refused = fill_in(troupe.storyteller, character_id, "Haunted", "A ghost")

    assert refused.status_code in (403, 404), refused.text


def test_running_staff_fill_in_an_npcs_missing_detail(troupe: Troupe) -> None:
    npc_id = npc(troupe)
    give(troupe, npc_id, ("flaws", "Haunted", 1, ""))
    sheet = troupe.storyteller.client.get(f"/characters/{npc_id}/sheet").json()
    assert missing(sheet) == [("Haunted", "flaws/needs-detail")]

    filled = fill_in(troupe.assistant, npc_id, "Haunted", "The last Prince")

    assert flaws(filled) == [("Haunted", "The last Prince")]
    assert missing(filled.json()) == []
    again = fill_in(troupe.storyteller, npc_id, "Haunted", "Someone else")
    assert again.status_code == 409


@pytest.mark.parametrize("who", ["narrator", "stranger"])
def test_nobody_else_fills_in_a_missing_detail(troupe: Troupe, who: str) -> None:
    character_id = accepted(troupe)
    npc_id = npc(troupe)
    for held in (character_id, npc_id):
        give(troupe, held, ("flaws", "Haunted", 1, ""))
        refused = fill_in(getattr(troupe, who), held, "Haunted", "A ghost")
        assert refused.status_code in (403, 404), refused.text
    assert flaws(troupe.player.client.get(f"/characters/{character_id}/sheet")) == [("Haunted", "")]


def test_another_player_in_the_troupe_does_not_fill_it_in(troupe: Troupe) -> None:
    character_id = accepted(troupe)
    give(troupe, character_id, ("flaws", "Haunted", 1, ""))
    other = new_character(troupe, troupe.stranger, "Bertrand")
    request = troupe.stranger.client.post(
        f"/characters/{other}/home-troupe", json={"troupe_id": troupe.id}
    ).json()
    troupe.lead.client.post(f"/approvals/{request['id']}/approve", json={})

    refused = fill_in(troupe.stranger, character_id, "Haunted", "A ghost")

    assert refused.status_code in (403, 404), refused.text


def test_staff_fill_in_a_missing_field_or_name_the_same_way(troupe: Troupe) -> None:
    """The older fill-ins, a Crafts without its field and an unnamed Retainer, follow the
    same rule: the same endpoint, the same people."""
    character_id = accepted(troupe)
    give(troupe, character_id, ("skills", "Crafts", 1, ""), ("backgrounds", "Retainers", 1, ""))

    for category, name, detail in (
        ("skills", "Crafts", "Painting"),
        ("backgrounds", "Retainers", "Bocephus"),
    ):
        filled = troupe.storyteller.client.put(
            f"/characters/{character_id}/traits/detail",
            json={"category": category, "name": name, "detail": detail},
        )
        assert filled.status_code == 200, filled.text
        held = [(t["name"], t["detail"]) for t in filled.json()["traits"] if t["name"] == name]
        assert held == [(name, detail)]
