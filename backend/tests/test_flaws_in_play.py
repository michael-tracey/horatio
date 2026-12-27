"""What flaws do at a game beyond a pool (issue #1617): dearer powers and healing, damage
to the character itself, retests it can't take, and reminders, all from the rules data."""

import uuid
from collections.abc import Callable
from datetime import date
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio.flaws_in_play import FlawBeast, FlawHurt, FlawReminder, FlawRetest
from horatio.models import CharacterTrait, TraitCategory, TraitDefinition
from horatio.reference import Cost, Sheet, dearer
from horatio.rules.files import all_rule_set_files, load_rule_set
from tests.api_helpers import Troupe
from tests.test_api_bonds import Scene
from tests.test_api_play import send, tap, view
from tests.test_clan_names import at_home
from tests.test_play_reference import add_traits, created, pool, reference


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def flaws(troupe: Troupe, character_id: str) -> dict[str, Any]:
    response = troupe.player.client.get(f"/characters/{character_id}/play")
    assert response.status_code == 200, response.text
    return response.json()["flaws"]


def costs(found: dict[str, Any], discipline: str) -> dict[str, Any]:
    powers = next(d for d in found["disciplines"] if d["name"] == discipline)["powers"]
    return {p["name"]: p["cost"] for p in powers}


def test_every_flaw_in_play_reads() -> None:
    """Each `in_play` has only what the Play View knows, so a slip in the data fails here."""
    seen: set[str] = set()
    for path in all_rule_set_files():
        rules = load_rule_set(path)
        for (category, name), trait in rules.traits.items():
            spec = trait.properties.get("in_play")
            if spec is None:
                continue
            seen.add(name)
            assert category == "flaws", name
            keys = {"beast", "cost", "healing", "hurts", "retest", "reminders"}
            assert set(spec) <= keys, name
            about = {"name": name, "page": trait.page_reference}
            if "hurts" in spec:
                assert FlawHurt(**about, **spec["hurts"]).note
            if "beast" in spec:
                assert FlawBeast(**about, **spec["beast"]).note
            if "retest" in spec:
                retest = {k: v for k, v in spec["retest"].items() if k != "unless_vinculum"}
                assert FlawRetest(**about, **retest).note
            for reminder in spec.get("reminders", []):
                assert FlawReminder(**about, **reminder).note
    assert {"Blood Rot", "Conspicuous Consumption", "Slow Healing", "Tenuous Loyalty"} <= seen


def test_diluted_blood_makes_each_quietus_power_dearer(troupe: Troupe) -> None:
    traits = [
        ("disciplines", "Quietus", 2),
        ("disciplines", "Celerity", 1),
        ("elder_disciplines", "Quietus: Blood Sweat", 1),
    ]
    plain = reference(troupe, created(troupe, "Plain", *traits))
    assert {c["amount"] for c in costs(plain, "Quietus").values()} == {1}
    found = reference(
        troupe, created(troupe, "Diluted", *traits, ("flaws", "Assamite: Diluted Blood", 2))
    )
    assert costs(found, "Quietus") == {
        name: {"tracker": "blood", "amount": 2, "most": None, "why": "1 more with Diluted Blood"}
        for name in ("Silence of Death", "Scorpion's Touch")
    }
    sweat = next(o for o in found["other_powers"] if o["name"] == "Quietus: Blood Sweat")
    assert sweat["cost"]["amount"] == 2
    # Nothing but Quietus.
    assert costs(found, "Celerity") == costs(plain, "Celerity")


def test_a_choice_of_how_much_blood_is_dearer_at_both_ends() -> None:
    sheet = Sheet(
        traits=[
            ("flaws", "Thin", {"in_play": {"cost": {"discipline": "Quietus", "more": 1}}}),
        ]
    )
    asked = Cost(tracker="blood", amount=1, most=3)
    found = dearer(asked, sheet, "Quietus")
    assert found is not None and (found.amount, found.most) == (2, 4)
    # Willpower is no Blood cost.
    assert dearer(Cost(tracker="willpower", amount=1), sheet, "Quietus") == Cost(
        tracker="willpower", amount=1
    )


def test_cowardly_blood_charges_dominate_powers_that_cost_no_blood(troupe: Troupe) -> None:
    traits = [
        ("disciplines", "Dominate", 2),
        ("elder_disciplines", "Dominate: Tyrant's Gaze", 1),
        ("elder_disciplines", "Dominate: Mass Manipulation", 1),
    ]
    plain = reference(troupe, created(troupe, "Bold", *traits))
    assert costs(plain, "Dominate") == {"Command": None, "Mesmerism": None}
    found = reference(
        troupe, created(troupe, "Cowardly", *traits, ("flaws", "Ventrue: Cowardly Blood", 3))
    )
    due = {"tracker": "blood", "amount": 1, "most": None, "why": "With Cowardly Blood"}
    assert costs(found, "Dominate") == {"Command": due, "Mesmerism": due}
    others = {o["name"]: o["cost"] for o in found["other_powers"]}
    # One that costs Blood already is as it was, and one always on is never activated.
    assert others["Dominate: Tyrant's Gaze"]["amount"] == 1
    assert others["Dominate: Tyrant's Gaze"]["why"] is None
    assert others["Dominate: Mass Manipulation"] is None


def test_damage_to_itself_and_dearer_healing_are_said_with_their_page(troupe: Troupe) -> None:
    character_id = created(
        troupe,
        "Rotten",
        ("flaws", "Blood Rot", 5),
        ("flaws", "Bestial Instinct", 2),
        ("flaws", "Slow Healing", 3),
    )
    found = flaws(troupe, character_id)
    hurts = {h["name"]: (h["on"], h["damage"], h["each"], h["page"]) for h in found["hurts"]}
    assert hurts == {
        "Blood Rot": ("blood", "normal", True, "260"),
        "Bestial Instinct": ("beast", "aggravated", False, "260"),
    }
    assert found["healing"] == [{"name": "Slow Healing", "page": "265", "blood": 1}]
    assert [(r["name"], r["at"]) for r in found["reminders"]] == [("Slow Healing", "health")]


def test_a_flaws_damage_is_a_tap_and_is_undone_with_its_cause(troupe: Troupe) -> None:
    """The Play View sends the damage as a tap of its own, whose id is its cause's with
    another version, and undoes the two together: the server keeps both."""
    character_id = created(troupe, "Rotting", ("flaws", "Blood Rot", 5))
    cause = "6f1a4c1e-2b3d-4e5f-8a9b-0c1d2e3f4a5b"
    result = "6f1a4c1e-2b3d-8e5f-8a9b-0c1d2e3f4a5b"
    state = send(
        troupe.player,
        character_id,
        tap("blood", -1, id=cause),
        tap("health", 1, at=1, id=result, damage="normal", note="Blood Rot"),
    )
    full = state["blood"]["most"]
    assert (state["blood"]["value"], state["health"]["marks"]) == (full - 1, ["normal"])
    assert (state["log"][0]["id"], state["log"][0]["note"]) == (result, "Blood Rot")
    state = send(
        troupe.player,
        character_id,
        tap("", 0, at=2, kind="undo", undoes=result),
        tap("", 0, at=2, kind="undo", undoes=cause),
    )
    assert (state["blood"]["value"], state["health"]["marks"]) == (full, [])


def test_the_retests_a_character_cant_take(troupe: Troupe) -> None:
    held = [
        "Dull",
        "Ravnos: Lost Svadharma",
        "Weak-Willed",
        "Magic Susceptibility",
        "Nagaraja: Snake Charmed",
    ]
    character_id = created(troupe, "Beaten", *(("flaws", name, 1) for name in held))
    found = {r["name"]: (r["by"], r["defending"]) for r in flaws(troupe, character_id)["retests"]}
    assert found == {
        "Dull": ("archetype", False),
        "Ravnos: Lost Svadharma": ("archetype", False),
        "Weak-Willed": ("willpower", True),
        "Magic Susceptibility": ("willpower", True),
        "Nagaraja: Snake Charmed": ("any", True),
    }


def test_reminders_say_when_they_matter(troupe: Troupe) -> None:
    character_id = created(
        troupe,
        "Shard",
        ("flaws", "Soul Shard", 3),
        ("flaws", "Vulnerable to Silver", 2),
        ("flaws", "Lhiannan: Essence of Connaught", 1),
    )
    found = {r["name"]: (r["at"], r["when"]) for r in flaws(troupe, character_id)["reminders"]}
    assert found == {
        "Soul Shard": ("willpower", "incapacitated"),
        "Vulnerable to Silver": ("health", None),
        "Lhiannan: Essence of Connaught": ("blood", None),
    }


def test_a_bite_and_slow_steps_are_said_in_the_combat_pools(troupe: Troupe) -> None:
    character_id = created(
        troupe,
        "Slow",
        ("flaws", "Blunted Fangs", 2),
        ("flaws", "Awkward Mobility", 2),
        ("flaws", "Giovanni: Shadow Walker", 3),
    )
    found = reference(troupe, character_id)
    assert any("(Blunted Fangs)" in n for n in pool(found, "attack:Brawl")["notes"])
    steps = pool(found, "initiative")["notes"]
    assert any("(Awkward Mobility)" in n for n in steps)
    assert any("(Giovanni: Shadow Walker)" in n for n in steps)


def test_a_lower_maximum_blood_hurts_nobody_and_blood_rot_counts_from_it(troupe: Troupe) -> None:
    """With what #1616 counts: Weak Stomach's 8 Blood, or 5 with Parasitic Infestation."""
    rotten = [("flaws", "Blood Rot", 5), ("flaws", "Slow Healing", 3)]
    character_id = created(troupe, "Queasy", *rotten)
    assert view(troupe.player, character_id)["blood"]["value"] == 10
    more = [("flaws", "Weak Stomach", 3), ("flaws", "Nosferatu: Parasitic Infestation", 3)]
    for flaw, most in zip(more, (8, 5), strict=True):
        add_traits(troupe, character_id, flaw)
        state = view(troupe.player, character_id)
        # Blood lost to the lower maximum is not spent, so nothing is marked.
        assert (state["blood"]["value"], state["blood"]["most"]) == (most, most)
        assert (state["health"]["marks"], state["log"]) == ([], [])
        assert [h["name"] for h in state["flaws"]["hurts"]] == ["Blood Rot"]
        assert [h["blood"] for h in state["flaws"]["healing"]] == [1]


def test_lifting_the_clan_weakness_lifts_no_flaw(troupe: Troupe) -> None:
    """The Atra Sacramentum's pools (#1218) keep what the flaws do and say."""
    character_id = at_home(troupe, "Gutter", "Brujah", sect="Sabbat")
    more = [("Blunted Fangs", 2), ("Awkward Mobility", 2), ("Untrained Combatant", 3)]
    add_traits(troupe, character_id, *(("flaws", name, rating) for name, rating in more))
    lifted = reference(troupe, character_id)["without_weakness"]
    assert lifted["frenzy"]["against"] == []
    assert any("(Blunted Fangs)" in n for n in pool(lifted, "attack:Brawl")["notes"])
    assert any("(Awkward Mobility)" in n for n in pool(lifted, "initiative")["notes"])
    assert [r["source"] for r in lifted["maneuvers"]] == ["Untrained Combatant"]


def tenuous(scene: Scene) -> dict[str, Any] | None:
    found = flaws(scene.troupe, scene.agnes)["retests"]
    return next((r for r in found if r["name"] == "Tenuous Loyalty"), None)


def test_tenuous_loyalty_holds_until_three_strong_vinculums(
    client_for: Callable[[], TestClient], session: Session
) -> None:
    scene = Scene(Troupe(client_for, session))
    hold(session, scene.agnes, "Tenuous Loyalty", 3)
    due = tenuous(scene)
    assert due is not None and (due["first_willpower"], due["unsure"]) == (2, False)
    for name, rating in (("Ezra", 3), ("Mina", 4), ("Weak", 2)):
        tie(scene, name, rating)
    assert tenuous(scene) is not None
    tie(scene, "Osric", 3)
    assert tenuous(scene) is None


def test_tenuous_loyalty_is_the_players_to_say_where_nobody_keeps_count(
    client_for: Callable[[], TestClient], session: Session
) -> None:
    scene = Scene(Troupe(client_for, session))
    hold(session, scene.agnes, "Tenuous Loyalty", 3)
    assert scene.set("off").status_code == 200
    due = tenuous(scene)
    assert due is not None and due["unsure"]


def hold(session: Session, character_id: str, flaw: str, rating: int) -> None:
    definition = session.scalars(
        select(TraitDefinition)
        .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
        .where(TraitCategory.key == "flaws", TraitDefinition.name == flaw)
    ).one()
    session.add(
        CharacterTrait(
            character_id=uuid.UUID(character_id), trait_definition_id=definition.id, rating=rating
        )
    )
    session.flush()


def tie(scene: Scene, name: str, rating: int) -> None:
    made = scene.troupe.storyteller.client.post(
        f"/troupes/{scene.troupe.id}/vinculum/ties",
        json={
            "one": {"character_id": scene.agnes},
            "other": {"name": name},
            "rating": rating,
            "night": date.today().isoformat(),
            "reason": "Old packmates",
        },
    )
    assert made.status_code == 201, made.text
