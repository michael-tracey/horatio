"""Merits and flaws whose effect turns on a particular take a detail (issue #1412):
whom Intolerance is of, the skill Cursed is tied to. It is chosen when the trait is
taken; a character that has one without it keeps it, and its sheet asks for it."""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio.badges import wording
from horatio.reference import Sheet, effects
from horatio.rules.files import DATA_DIR, load_rule_set
from tests.api_helpers import Troupe, new_character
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
