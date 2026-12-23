"""Every flaw in the catalogue is counted by Horatio, or listed here with why Play has
nothing to count (issue #1616), so one added or missed fails instead of leaving a wrong
number at a game. And what the flaws of #1616 change."""

import uuid
from collections.abc import Callable
from functools import cache
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio.models import Character
from horatio.play import blood_pool
from horatio.reference import Sheet, catalogue, pools_tab, technique_bases, work_out
from horatio.rules.files import DATA_DIR, load_rule_set
from horatio.rules.model import RuleSetData, SheetTrait
from tests.api_helpers import Troupe
from tests.test_api_play import send, tap, view
from tests.test_play_reference import add_traits, created, pool, reference, variants

# What in a flaw's own properties Horatio counts.
COUNTS = {
    "active",
    "adds_weakness",
    "blood_pool",
    "detail_weaknesses",
    "maneuvers",
    "pools",
    "upkeep",
    "uses_per_game",
}

STORY = "roleplay, or for the Storyteller to bring in: no number of the character's"
SCENE = "holds when something happens in the scene: its player taps what it costs or brings"
BOUGHT = "limits what the sheet can hold, which the checks keep"
BETWEEN = "holds between games, or in learning, not at one"
# TODO of #1617, whose agent moves each out of here as it is counted.
ISSUE_1617 = "to be counted by issue #1617: costs, damage a character does itself, retests"

NOTHING_TO_COUNT: dict[str, str] = {
    **dict.fromkeys(
        (
            "Amnesia",
            "Baali: Devil's Mark",
            "Bastard Childe",
            "Beacon of the Unholy",
            "Caitiff: Bad Luck",
            "Caitiff: Blackened Aura",
            "Crisis of Faith",
            "Dark Secret",
            "Eerie Presence",
            "Followers of Set: Serpentine Physiology",
            "Forgiven Diablerie",
            "Gangrel: Roadkill",
            "Gangrel: Species Speech",
            "Haunted",
            "Infamous Brood",
            "Known to be Dead",
            "Lasombra: Death's Reflection",
            "Malkavian: Number One Fan",
            "Nagaraja: Offal Appetite",
            "Once Enslaved",
            "Pied Piper",
            "Prey Exclusion",
            "Salubri: Unblinking Eyes",
            "Thirst for Innocence",
            "Tremere: Twice Bound to the Council",
            "Trouble Magnet",
            "Ventrue: Stuffed Shirt",
        ),
        STORY,
    ),
    **dict.fromkeys(
        (
            "Addiction (Hallucinogen)",
            "Assamite: Unbroken",
            "Baali: Infernal Thrall",
            "Beast in the Mirror",
            "Brujah: Cowardly Beast",
            "Cannot Cross Running Water",
            "Cappadocian: Falling Apart",
            "Careless",
            "Conspicuous Consumption",
            "Curiosity",
            "Dark Fate",
            "Daughters of Cacophony: No Encore",
            "Daughters of Cacophony: Stage Fright",
            "Deep Sleeper",
            "Gangrel: Rat in a Cage",
            "Gehenna Prophet",
            "Giovanni: Shroud Inept",
            "Grip of the Damned",
            "Impatient",
            "Lasombra: Insubordinate",
            "Lasombra: Mångha's Disdain",
            "Nosferatu: Anosmia",
            "Nosferatu: Foul Blood",
            "Poseidon's Call",
            "Ravnos: Dead Giveaway",
            "Repelled by Religion",
            "Salubri: Fusion",
            "Salubri: Vow of Peace",
            "Toreador: Obsession",
            "Tremere: Pedantic",
        ),
        SCENE,
    ),
    **dict.fromkeys(
        (
            "Archaic",
            "Childlike",
            "Daughters of Cacophony: Tone Deaf",
            "Followers of Set: Low Down and Dirty",
            "Gargoyle: Clay Pigeon",
            "Gargoyle: Stone Scarecrow",
            "Giovanni: All My Friends Are Dead",
            "Illiterate",
            "Lhiannan: Technophobe",
            "Nagaraja: Ritually Inept",
            "Sectarian",
            "Toreador: Artless",
        ),
        BOUGHT,
    ),
    **dict.fromkeys(("Caitiff: Discipline Illiterate", "Nightmares"), BETWEEN),
    "Derangement": "named with the Derangement traits (horatio.play.derangement_flaws)",
    "Lesser Generation 1": "changes the generation's number (horatio.embrace), not its Blood",
    "Lesser Generation 2": "changes the generation's number (horatio.embrace), not its Blood",
    "Notoriety": "loses the passive bonuses of fleeting status, which are words, not numbers",
    "Tzimisce: Scar Tissue": "rules out powers' alterations, by name in the powers file",
    **dict.fromkeys(
        (
            "Assamite: Diluted Blood",
            "Awkward Mobility",
            "Bestial Instinct",
            "Blood Rot",
            "Blunted Fangs",
            "Dull",
            "Giovanni: Shadow Walker",
            "Lhiannan: Essence of Connaught",
            "Magic Susceptibility",
            "Nagaraja: Snake Charmed",
            "Ravnos: Lost Svadharma",
            "Slow Healing",
            "Soul Shard",
            "Tenuous Loyalty",
            "Ventrue: Cowardly Blood",
            "Vulnerable to Silver",
            "Weak-Willed",
        ),
        ISSUE_1617,
    ),
}


@cache
def rules() -> RuleSetData:
    return load_rule_set(DATA_DIR / "bns_met_vampire.toml")


def counted(name: str) -> bool:
    """Whether the rules data has Horatio count a flaw: in its own properties, as a
    switch in the powers file, or in what it gives, feeding, downtime actions or status."""
    rule_set = rules()
    named = (
        *rule_set.grants,
        *rule_set.feeding_modifiers,
        *rule_set.allowance_rules,
        rule_set.status_rules,
    )
    return (
        bool(COUNTS & rule_set.trait_properties("flaws", name).keys())
        or ("flaws", name) in catalogue().others
        or any(repr(name) in repr(found) for found in named)
    )


def flaws() -> list[str]:
    return sorted(name for category, name in rules().traits if category == "flaws")


def test_every_flaw_is_counted_or_says_why_not() -> None:
    missed = [n for n in flaws() if not counted(n) and n not in NOTHING_TO_COUNT]
    assert missed == [], "count each in Play, or list it above with why there is nothing to"
    stale = [n for n in NOTHING_TO_COUNT if n not in flaws() or counted(n)]
    assert stale == [], "counted now, or gone from the catalogue: take each off the list"


# --- what the flaws of #1616 change ---------------------------------------------------


def shown(clan: str, *more: tuple[str, str, int | None]) -> Any:
    traits = [SheetTrait("clan", clan), *(SheetTrait(*t) for t in more)]
    return pools_tab(Sheet.of(traits, rules()), technique_bases(rules()))


def parts(found: list[Any]) -> list[tuple[str, int]]:
    return [(p.label, p.value) for p in found]


@pytest.mark.parametrize(
    ("dots", "usual", "weak", "infested", "both"),
    [
        # A Neonate's is 2 lower with Weak Stomach, with or without a dot on the sheet.
        (0, 10, 8, 7, 5),
        (1, 10, 8, 7, 5),
        (2, 12, 10, 9, 7),
        (3, 15, 12, 12, 9),
        (4, 20, 15, 14, 9),
        (5, 30, 20, 24, 14),
    ],
)
def test_maximum_blood(dots: int, usual: int, weak: int, infested: int, both: int) -> None:
    stomach = rules().trait_properties("flaws", "Weak Stomach")["blood_pool"]
    parasites = rules().trait_properties("flaws", "Nosferatu: Parasitic Infestation")["blood_pool"]
    assert [
        blood_pool(dots, changes) for changes in ([], stomach, parasites, [*stomach, *parasites])
    ] == [usual, weak, infested, both]


def test_uncontrollable_counts_at_least_two_beast_traits_and_the_weakness_besides() -> None:
    frenzy = shown("Brujah", ("flaws", "Brujah: Uncontrollable", 3)).frenzy
    assert parts(frenzy.beast_least) == [("Brujah: Uncontrollable", 2)]
    # The weakness is counted apart, by whichever book the troupe plays.
    assert parts(frenzy.beast) == []
    assert parts(frenzy.against) == [("Brujah weakness", 2)]


def test_thin_blooded_counts_one_fewer_beast_trait() -> None:
    assert parts(shown("Caitiff", ("flaws", "Thin Blooded", 3)).frenzy.beast) == [
        ("Thin Blooded", -1)
    ]


def test_parasites_make_every_frenzy_harder() -> None:
    found = shown("Nosferatu", ("flaws", "Nosferatu: Parasitic Infestation", 3))
    assert [(p.value, p.unless) for p in found.frenzy.against] == [(2, None)]
    assert any("maximum Blood is 3 lower" in n for n in found.notes)


def test_temperament_of_storms_holds_until_its_switch_is_on() -> None:
    flaw = "Followers of Set: Temperament of Storms"
    found = shown("Followers of Set", ("flaws", flaw, 2))
    assert [(p.label, p.value, p.unless) for p in found.frenzy.against] == [
        (flaw, 2, "Storm or near dark")
    ]
    traits = [SheetTrait("clan", "Followers of Set"), SheetTrait("flaws", flaw, 2)]
    worked = work_out(Sheet.of(traits, rules()), technique_bases(rules()))
    storm = next(s for s in worked.switches if s.key == "Storm or near dark")
    assert storm.page == "Vol. 2, p. 271"
    assert storm.changes == [f"Frenzy no harder to resist ({flaw})"]


def test_maneuver_rules() -> None:
    untrained = shown("Brujah", ("flaws", "Untrained Combatant", 3))
    [rule] = untrained.maneuvers
    assert (rule.source, rule.bars_all, rule.bars, rule.on_help) == (
        "Untrained Combatant",
        True,
        [],
        False,
    )
    # Said on the Pools tab too, and no pool changes.
    assert f"Untrained Combatant: {rule.note}" in untrained.notes
    assert untrained.pools == shown("Brujah").pools

    slow = shown("Gargoyles", ("flaws", "Gargoyle: Lead Foot", 2))
    assert [(r.bars_all, r.bars) for r in slow.maneuvers] == [(False, ["Burst of Speed"])]
    initiative = next(p for p in slow.pools if p.key == "initiative")
    assert parts(initiative.parts)[-1] == ("Gargoyle: Lead Foot", -2)

    proud = shown("Brujah", ("flaws", "Overconfident", 2))
    assert [(r.source, r.on_help) for r in proud.maneuvers] == [("Overconfident", True)]


def test_the_corsairs_weakness_is_overconfident_too() -> None:
    corsair = shown("Lasombra: Corsairs")
    [rule] = corsair.maneuvers
    assert rule.on_help
    assert rule.note == shown("Brujah", ("flaws", "Overconfident", 2)).maneuvers[0].note
    # Its weakness's card says it, so Also doesn't.
    assert not any(rule.note in n for n in corsair.notes)


def test_maneuvers_barred_are_named_as_throws_names_them() -> None:
    source = Path(__file__).parents[2] / "frontend/src/pages/play/maneuvers.ts"
    if not source.exists():
        pytest.skip("the frontend isn't here")
    names = source.read_text()
    for name in flaws():
        bars = rules().trait_properties("flaws", name).get("maneuvers", {}).get("bars", [])
        for barred in [] if bars == "all" else bars:
            assert f'name: "{barred}"' in names, (name, barred)


# --- through the API ------------------------------------------------------------------


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def test_escaped_shovelhead_takes_two_off_every_mental_test(troupe: Troupe) -> None:
    found = reference(
        troupe,
        created(
            troupe,
            "Defector",
            ("attributes", "Physical", 3),
            ("attributes", "Mental", 5),
            ("skills", "Brawl", 2),
            ("skills", "Investigation", 2),
            ("disciplines", "Auspex", 2),
            ("flaws", "Escaped Shovelhead", 2),
        ),
    )
    when = "Against a known Sabbat member"
    mental = {
        p["key"]
        for p in found["pools"]
        if p["parts"][0]["label"] == "Mental" and p["key"] != "initiative"
    }
    assert {"defense:Mental", "skill:Investigation"} <= mental
    assert {p["key"] for p in found["pools"] if when in variants(p)} == mental
    assert variants(pool(found, "defense:Mental"))[when] == 3
    assert variants(pool(found, "skill:Investigation"))[when] == 5


def test_a_lower_maximum_holds_in_a_game_under_way(troupe: Troupe) -> None:
    character = created(troupe, "Queasy")
    assert send(troupe.player, character, tap("blood", -3))["blood"]["value"] == 7

    add_traits(troupe, character, ("flaws", "Weak Stomach", 3))
    # As if the game had begun with the 8 it can hold: 3 spent leaves 5.
    state = view(troupe.player, character)
    assert (state["blood"], state["blood_usual"]) == ({"value": 5, "most": 8, "start": 8}, 8)
    assert state["blood_per_turn"] == 1
    # Fed, it stops at 8.
    assert send(troupe.player, character, tap("blood", 9, at=1))["blood"]["value"] == 8


def test_starting_blood_follows_the_lower_maximum(troupe: Troupe) -> None:
    character = created(troupe, "Queasier")
    home = troupe.session.get_one(Character, uuid.UUID(character))
    home.home_troupe_id = uuid.UUID(troupe.id)
    troupe.session.flush()
    add_traits(troupe, character, ("flaws", "Weak Stomach", 3))

    def house(blood: int) -> dict[str, Any]:
        response = troupe.storyteller.client.put(
            f"/troupes/{troupe.id}/starting-blood", json={"blood": blood}
        )
        assert response.status_code == 200, response.text
        return view(troupe.player, character)["blood"]

    # A troupe's starting Blood under the maximum stands; over it, the maximum does.
    assert house(6) == {"value": 6, "most": 8, "start": 6}
    assert house(9) == {"value": 8, "most": 8, "start": 8}
