"""Merits that may be bought more than once, each copy for another path or skill
(issue #1434): Thaumaturgic Expertise (MET: VTM p. 243), Necromantic Expertise,
Insight and Prowess, and Skill Aptitude. Each copy names what it is for in its detail,
which keeps the copies apart and prices that path in-clan. And Thaumaturgically Gifted,
bought once only, opens two more paths of Thaumaturgy (Vol. II Issue 1, p. 27)."""

import uuid
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import sheets
from horatio.models import XpEntry
from horatio.rules.files import DATA_DIR, load_rule_set
from tests.api_helpers import Person, Troupe, finish, new_character
from tests.test_api_exceptions import accepted
from tests.test_api_npc_detail import detail, held, problems, rated
from tests.test_api_npc_picks import cost_of
from tests.test_api_npcs_titles import make_npc
from tests.test_import_yorick_print import import_one, printed_with

LURE = "Thaumaturgy: Lure of Flames"
MIND = "Thaumaturgy: Movement of the Mind"
CONJURING = "Thaumaturgy: Path of Conjuring"
CORRUPTION = "Thaumaturgy: Path of Corruption"
WEATHER = "Thaumaturgy: Path of Weather Mastery"
BLOOD = "Thaumaturgy: Path of Blood"
EXPERTISE = "Thaumaturgic Expertise"
GIFTED = "Thaumaturgically Gifted"
TRAINING = "A path of Thaumaturgy needs Thaumaturgic Training"
ONCE = "may only be purchased once"


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def rules() -> Any:
    return load_rule_set(DATA_DIR / "bns_met_vampire.toml")


def award(troupe: Troupe, character_id: str, amount: int = 100) -> None:
    troupe.session.add(
        XpEntry(
            character_id=uuid.UUID(character_id),
            kind="award",
            amount=amount,
            reason="Test",
            entered_by=uuid.UUID(troupe.custodian.id),
        )
    )
    troupe.session.flush()


def line(category: str, name: str, detail: str = "", rating: int = 1) -> dict[str, Any]:
    return {
        "kind": "set",
        "category": category,
        "name": name,
        "detail": detail,
        "rating": rating,
        "from_rating": 0,
    }


def spend(person: Person, character_id: str, *lines: dict[str, Any], dry: bool = False) -> Any:
    response = person.client.post(
        f"/characters/{character_id}/cart", json={"changes": list(lines), "dry_run": dry}
    )
    assert response.status_code == 200, response.text
    return response.json()


def sheet(person: Person, character_id: str) -> Any:
    response = person.client.get(f"/characters/{character_id}/sheet")
    assert response.status_code == 200, response.text
    return response.json()


def copies(person: Person, character_id: str, name: str) -> list[str]:
    return sorted(t["detail"] for t in sheet(person, character_id)["traits"] if t["name"] == name)


def approve_all(troupe: Troupe) -> None:
    pending = troupe.lead.client.get(
        f"/troupes/{troupe.id}/approvals", params={"state": "pending"}
    ).json()
    for approval in pending:
        approved = troupe.lead.client.post(f"/approvals/{approval['id']}/approve", json={})
        assert approved.status_code == 200, approved.text


# --- the rules data ----------------------------------------------------------------


def test_the_repeatable_merits_ask_what_each_copy_is_for(troupe: Troupe) -> None:
    catalogue = troupe.player.client.get("/rules/vampire").json()
    found = {(t["category"], t["name"]): t for t in catalogue["traits"]}

    for name in (
        EXPERTISE,
        "Necromantic Expertise",
        "Necromantic Insight",
        "Necromantic Prowess",
        "Skill Aptitude",
    ):
        trait = found[("merits", name)]
        assert trait["needs_detail"] is True, name
        assert trait["repeatable"] is True, name
        assert trait["detail_asks"], name
        assert trait["choices"], name
    assert LURE in found[("merits", EXPERTISE)]["choices"]
    assert "Necromancy: Ash Path" not in found[("merits", "Necromantic Prowess")]["choices"]
    assert "Occult" in found[("merits", "Skill Aptitude")]["choices"]
    # Gifted is once only, as its own words say, and others say nothing.
    assert found[("merits", GIFTED)]["once_only"] is True
    assert "repeatable" not in found[("merits", GIFTED)]
    assert "once_only" not in found[("merits", "Rugged")]


def test_the_copies_checks_name_the_merits_and_flaws_the_catalogue_marks() -> None:
    """A trait's `repeatable` and `once_only` are the one list; the check that a merit or
    flaw is taken once leaves out exactly those, and each once-only merit has its own."""
    data = rules()
    for category in ("merits", "flaws"):
        marked = {
            name
            for (c, name), t in data.traits.items()
            if c == category and (t.properties.get("repeatable") or t.properties.get("once_only"))
        }
        [check] = [
            c
            for c in data.checks
            if c.category == category
            and c.name is None
            and "not" in (c.forbids or {})
            and "copies" in (c.forbids or {})
        ]
        assert check.forbids is not None
        assert set(check.forbids["not"]["self"]["names"]) == marked, category
    once = {n for (c, n), t in data.traits.items() if t.properties.get("once_only")}
    assert once == {GIFTED, "Kupala's Bounty"}
    for name in once:
        [own] = [c for c in data.checks if c.name == name and "copies" in (c.forbids or {})]
        assert ONCE in own.message
        assert own.page and own.page.startswith("Vol. 2 Issue 1")


# --- Thaumaturgic Expertise, twice ---------------------------------------------------


def test_a_tremere_takes_expertise_for_two_paths_each_priced_in_clan(troupe: Troupe) -> None:
    tremere = new_character(troupe, troupe.player, clan="Tremere")
    award(troupe, tremere)

    # Without the merit the path is refused; out of clan it would cost 4.
    refused = spend(troupe.player, tremere, line("disciplines", MIND), dry=True)
    assert TRAINING in refused["lines"][0]["refused"]

    bought = spend(
        troupe.player,
        tremere,
        line("merits", EXPERTISE, LURE),
        line("merits", EXPERTISE, MIND),
        line("disciplines", LURE),
        line("disciplines", MIND),
    )
    assert bought["applied"], bought
    # Each path costs what an in-clan discipline dot does (3), with no teacher asked.
    assert [(x["cost"], x["refused"], x["teacher"]) for x in bought["lines"]] == [
        (1, None, None),
        (1, None, None),
        (3, None, None),
        (3, None, None),
    ]
    assert copies(troupe.player, tremere, EXPERTISE) == [LURE, MIND]
    found = sheet(troupe.player, tremere)
    assert not [p for p in found["problems"] if p["message"].startswith(TRAINING)]
    # Priced in-clan, but not in-clan: the clan's own stay its own (p. 243).
    assert found["in_clan"]["disciplines"] == ["Auspex", "Dominate", BLOOD]
    # A third path, with no Expertise for it, is still refused.
    third = spend(troupe.player, tremere, line("disciplines", CONJURING), dry=True)
    assert TRAINING in third["lines"][0]["refused"]


def test_a_second_copy_for_the_same_path_is_refused(troupe: Troupe) -> None:
    tremere = new_character(troupe, troupe.player, clan="Tremere")
    award(troupe, tremere)
    assert spend(troupe.player, tremere, line("merits", EXPERTISE, LURE))["applied"]

    again = spend(troupe.player, tremere, line("merits", EXPERTISE, LURE), dry=True)

    assert again["lines"][0]["refused"] == (
        f"{EXPERTISE} is held for {LURE} already; another must be for something else."
    )
    assert copies(troupe.player, tremere, EXPERTISE) == [LURE]


def test_a_merit_bought_once_only_is_refused_twice(troupe: Troupe) -> None:
    sorcerer = new_character(troupe, troupe.player, clan="Assamite: Sorcerer")
    award(troupe, sorcerer)
    assert spend(troupe.player, sorcerer, line("merits", GIFTED))["applied"]

    # However it is named, a second Gifted is refused, with the book's page.
    again = spend(troupe.player, sorcerer, line("merits", GIFTED, "Twice over"), dry=True)

    refused = again["lines"][0]["refused"]
    assert ONCE in refused
    assert "(Vol. 2 Issue 1, p. 27)" in refused


def test_the_wizard_takes_expertise_twice_but_not_for_one_path(troupe: Troupe) -> None:
    tremere = new_character(troupe, troupe.player, clan="Tremere", finished=False)
    url = f"/characters/{tremere}/creation/categories/merits"

    twice = troupe.player.client.put(
        url,
        json={
            "picks": [
                {"name": EXPERTISE, "detail": LURE, "rating": 1},
                {"name": EXPERTISE, "detail": LURE, "rating": 1},
            ]
        },
    )
    assert twice.status_code == 422, twice.text
    assert twice.json()["detail"] == f"{EXPERTISE} is picked twice."

    saved = troupe.player.client.put(
        url,
        json={
            "picks": [
                {"name": EXPERTISE, "detail": LURE, "rating": 1},
                {"name": EXPERTISE, "detail": MIND, "rating": 1},
            ]
        },
    )
    assert saved.status_code == 200, saved.text
    assert copies(troupe.player, tremere, EXPERTISE) == [LURE, MIND]


def test_a_steps_from_merits_fold_adds_and_removes_one_copy_at_a_time(troupe: Troupe) -> None:
    """The fold on the Skills and Disciplines steps places each copy on its own
    (#1452): a second, for another skill, goes beside the first, and taking one back
    leaves the other."""
    character = new_character(troupe, troupe.player, clan="Brujah", finished=False)
    picks = f"/characters/{character}/creation/picks"

    def place(detail: str) -> Any:
        return troupe.player.client.put(
            picks,
            json={"category": "merits", "name": "Skill Aptitude", "detail": detail, "rating": 2},
        )

    assert place("Occult").status_code == 200
    second = place("Melee")
    assert second.status_code == 200, second.text
    assert copies(troupe.player, character, "Skill Aptitude") == ["Melee", "Occult"]
    merits = next(p for p in second.json()["pools"] if p["category"] == "merits")
    assert merits["used"] == 4
    # The Skills step says how high each skill can go now, and why.
    aptitude = [{"category": "merits", "name": "Skill Aptitude"}]
    assert sorted(
        (r["name"], r["max"], r["because"] == aptitude)
        for r in second.json()["raised"]
        if r["category"] == "skills"
    ) == [("Melee", 6, True), ("Occult", 6, True)]

    # The same skill again is refused, and changes nothing.
    assert place("Occult").status_code == 409
    assert copies(troupe.player, character, "Skill Aptitude") == ["Melee", "Occult"]

    removed = troupe.player.client.post(
        f"{picks}/remove",
        json={"category": "merits", "name": "Skill Aptitude", "detail": "Occult"},
    )
    assert removed.status_code == 200, removed.text
    assert copies(troupe.player, character, "Skill Aptitude") == ["Melee"]


def test_the_add_list_offers_a_held_expertise_again(troupe: Troupe) -> None:
    tremere = new_character(troupe, troupe.player, clan="Tremere")
    award(troupe, tremere)
    assert spend(troupe.player, tremere, line("merits", EXPERTISE, LURE))["applied"]

    refused = troupe.player.client.post(
        f"/characters/{tremere}/unavailable", json={"categories": ["merits"]}
    ).json()["merits"]

    # Held, it is tried again for another path: nothing refuses it.
    assert EXPERTISE not in refused


def test_skill_aptitude_raises_each_skill_it_names(troupe: Troupe) -> None:
    character = new_character(troupe, troupe.player, clan="Brujah")
    award(troupe, character, 200)
    bought = spend(
        troupe.player,
        character,
        line("merits", "Skill Aptitude", "Occult", 2),
        line("merits", "Skill Aptitude", "Brawl", 2),
    )
    assert bought["applied"], bought
    assert copies(troupe.player, character, "Skill Aptitude") == ["Brawl", "Occult"]
    # Each skill can go one past the usual 5; another can't.
    six = [
        line("skills", "Occult", rating=6),
        line("skills", "Brawl", rating=6),
        line("skills", "Dodge", rating=6),
    ]
    priced = spend(troupe.player, character, *six, dry=True)["lines"]
    assert [p["refused"] is None for p in priced] == [True, True, False]


# --- Necromancy --------------------------------------------------------------------


@pytest.mark.parametrize(
    ("clan", "merit", "first", "second"),
    [
        ("Giovanni", "Necromantic Expertise", "Necromancy: Bone Path", "Necromancy: Ash Path"),
        (
            "Cappadocians",
            "Necromantic Insight",
            "Necromancy: Ash Path",
            "Necromancy: Path of Soul Bonding",
        ),
        ("Nagaraja", "Necromantic Prowess", "Necromancy: Mortis Path", "Necromancy: Bone Path"),
    ],
)
def test_the_necromantic_merits_repeat_for_other_paths(
    troupe: Troupe, clan: str, merit: str, first: str, second: str
) -> None:
    character = new_character(troupe, troupe.player, clan=clan)
    award(troupe, character)

    bought = spend(
        troupe.player,
        character,
        line("merits", merit, first),
        line("merits", merit, second),
        line("disciplines", first),
        line("disciplines", second),
    )

    assert bought["applied"], bought
    assert [x["cost"] for x in bought["lines"][2:]] == [3, 3]
    assert copies(troupe.player, character, merit) == sorted([first, second])
    again = spend(troupe.player, character, line("merits", merit, first), dry=True)
    assert again["lines"][0]["refused"].endswith("another must be for something else.")


# --- the NPC builder ---------------------------------------------------------------


def test_staff_give_an_npc_expertise_for_two_paths(troupe: Troupe) -> None:
    staff = troupe.storyteller
    npc = make_npc(troupe)["id"]
    rated(staff, npc, "clan", "Tremere", None)
    rated(staff, npc, "disciplines", BLOOD, 3)
    rated(staff, npc, "disciplines", LURE, 2)
    before = rated(staff, npc, "disciplines", MIND, 2)

    rated(staff, npc, "merits", EXPERTISE, 1, detail=LURE)
    after = rated(staff, npc, "merits", EXPERTISE, 1, detail=MIND)

    assert held(staff, npc, EXPERTISE) == [(LURE, 1), (MIND, 1)]
    assert cost_of(after, MIND) < cost_of(before, MIND)
    assert cost_of(after, LURE) < cost_of(before, LURE)
    assert not [m for m in problems(staff, npc) if m.startswith(TRAINING)]
    # Naming a copy for a path another copy has is refused.
    clash = detail(staff, npc, "merits", EXPERTISE, MIND, before=LURE)
    assert clash.status_code == 409, clash.text


def test_an_npcs_expertise_held_without_its_path_gets_one(troupe: Troupe) -> None:
    """As a Yorick import leaves it, or one taken before the path was asked: the
    missing-detail box names it, and another copy can still be added."""
    staff = troupe.storyteller
    npc = make_npc(troupe)["id"]
    rated(staff, npc, "clan", "Tremere", None)
    rated(staff, npc, "disciplines", LURE, 2)
    rated(staff, npc, "merits", EXPERTISE, 1)
    rated(staff, npc, "merits", EXPERTISE, 1, detail=MIND)
    assert held(staff, npc, EXPERTISE) == [("", 1), (MIND, 1)]

    named = detail(staff, npc, "merits", EXPERTISE, LURE)

    assert named.status_code == 200, named.text
    assert held(staff, npc, EXPERTISE) == [(LURE, 1), (MIND, 1)]


# --- Thaumaturgically Gifted -------------------------------------------------------


def test_gifted_opens_two_more_paths_before_acceptance(troupe: Troupe) -> None:
    sorcerer = new_character(troupe, troupe.player, clan="Assamite: Sorcerer", finished=False)
    # The Sorcerer's in-clan Lure of Flames, and the path of their choice (p. 238),
    # named while it is built.
    named = troupe.player.client.put(
        f"/characters/{sorcerer}/traits/detail",
        json={"category": "merits", "name": "Bloodline: Sorcerer", "detail": BLOOD},
    )
    assert named.status_code == 200, named.text
    finish(troupe, sorcerer)
    award(troupe, sorcerer)
    assert spend(troupe.player, sorcerer, line("disciplines", LURE), line("disciplines", BLOOD))[
        "applied"
    ]
    # Without Gifted, a third path is refused.
    third = spend(troupe.player, sorcerer, line("disciplines", MIND), dry=True)
    assert TRAINING in third["lines"][0]["refused"]

    bought = spend(
        troupe.player,
        sorcerer,
        line("merits", GIFTED),
        line("disciplines", MIND),
        line("disciplines", CONJURING),
    )

    assert bought["applied"], bought
    # Out of clan, the two paths cost 4 a dot.
    assert [x["cost"] for x in bought["lines"]] == [1, 4, 4]
    fifth = spend(troupe.player, sorcerer, line("disciplines", CORRUPTION), dry=True)
    refused = fifth["lines"][0]["refused"]
    assert ONCE in refused
    assert "Vol. 2 Issue 1, pp. 27, 44" in refused


def test_gifted_opens_two_more_paths_after_acceptance(troupe: Troupe) -> None:
    sorcerer = accepted(troupe, "Assamite: Sorcerer")
    award(troupe, sorcerer)
    asked = spend(troupe.player, sorcerer, line("merits", GIFTED))
    assert asked["applied"] and asked["lines"][0]["needs_approval"], asked
    approve_all(troupe)

    bought = spend(
        troupe.player,
        sorcerer,
        line("disciplines", LURE),
        line("disciplines", MIND),
        line("disciplines", CONJURING),
    )

    assert bought["applied"], bought
    assert [x["refused"] for x in bought["lines"]] == [None, None, None]
    approve_all(troupe)
    paths = [
        t["name"]
        for t in sheet(troupe.player, sorcerer)["traits"]
        if t["name"].startswith("Thaumaturgy: ") and t["rating"]
    ]
    assert sorted(paths) == sorted([LURE, MIND, CONJURING])


def test_gifted_opens_two_more_paths_for_an_npc(troupe: Troupe) -> None:
    staff = troupe.storyteller
    npc = make_npc(troupe)["id"]
    rated(staff, npc, "clan", "Assamite: Sorcerer", None)
    rated(staff, npc, "disciplines", LURE, 2)
    rated(staff, npc, "disciplines", BLOOD, 1)
    rated(staff, npc, "merits", GIFTED, 1)
    rated(staff, npc, "disciplines", MIND, 1)
    rated(staff, npc, "disciplines", CONJURING, 1)

    assert not [m for m in problems(staff, npc) if m.startswith(TRAINING) or ONCE in m]

    rated(staff, npc, "disciplines", WEATHER, 1)
    found = problems(staff, npc)
    assert any(ONCE in m for m in found)


# --- Yorick ------------------------------------------------------------------------


def test_yorick_prints_each_expertise_on_its_own_line_and_each_comes_in(
    troupe: Troupe, session: Session
) -> None:
    """Yorick's Print Characters page prints a merit bought twice once per copy, each
    with its path ("Thaumaturgical Expertise (1, Lure of Flames)"): each comes in as a
    copy of its own, pricing its own path."""
    tremere = import_one(
        session,
        troupe,
        printed_with(
            "Tremere",
            ["Thaumaturgy x3: Path of Blood", "Thaumaturgy x2: Lure of Flames"],
            [
                "Thaumaturgical Expertise (1, The Lure of Flame)",
                "Thaumaturgical Expertise (1, The Movement of the Mind)",
            ],
        ),
    )

    rows = sheets.sheet_rows(session, tremere)
    assert sorted(
        (r.definition.name, r.trait.detail) for r in rows if r.category.key == "merits"
    ) == [(EXPERTISE, LURE), (EXPERTISE, MIND)]
    # Lure of Flames is priced in-clan by its copy, so needs no Thaumaturgic Training.
    assert not [
        v.message for v in sheets.sheet_violations(session, tremere) if TRAINING in v.message
    ]
