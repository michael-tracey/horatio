"""NPC kinds as rules data, and the Stock NPC rules (MET: VTM pp. 489–505)."""

import pytest

from horatio.rules.files import DATA_DIR, all_rule_set_files, load_rule_set
from horatio.rules.npc_kinds import (
    VOL2,
    NpcKind,
    Resource,
    custom_kind,
    kinds_for,
    npc_kinds,
    stock_blood,
    vol2_variants,
)
from horatio.rules.stock import (
    ELDER,
    EPIC_RULE,
    STOCK_RULES,
    Specialization,
    StockError,
    check,
    rating_max,
    stat_block,
)

VAMPIRE = load_rule_set(DATA_DIR / "bns_met_vampire.toml")
SKILLS = {name for (category, name) in VAMPIRE.traits if category == "skills"}
DISCIPLINES = {name for (category, name) in VAMPIRE.traits if category == "disciplines"}
KINDS = npc_kinds()


def skill(name: str) -> Specialization:
    return Specialization("skill", name)


def power(name: str) -> Specialization:
    return Specialization("power", name)


def allowed(
    kind: str | NpcKind, rating: int, *specializations: Specialization, epic: bool = False
) -> str | None:
    """None if the rules allow it, else the reason they do not."""
    found = KINDS[kind] if isinstance(kind, str) else kind
    try:
        check(found, rating, specializations, SKILLS, DISCIPLINES, epic)
    except StockError as error:
        return str(error)
    return None


VOL2_KINDS = kinds_for(list(vol2_variants()))


# --- the rules data --------------------------------------------------------------------


def test_every_kind_has_a_page_a_resource_and_a_nature() -> None:
    assert len(KINDS) >= 14
    for kind in [*KINDS.values(), *vol2_variants().values()]:
        # The core book's chapter 12, or Volume 2's Hunters Expanded (pp. 314-325).
        first, last = (314, 325) if kind.book == VOL2 else (489, 505)
        assert first <= kind.page <= last, kind.key
        assert kind.to_page is None or kind.page < kind.to_page <= last, kind.key
        # A drone and a simulacrum have nothing to spend.
        assert (
            (kind.resource.name and kind.resource.size >= 1)
            or kind.resource.sized
            or (kind.key in ("twilight_drone", "arcanum_simulacrum") and kind.resource.size == 0)
        ), kind.key
        assert kind.nature in ("mortal", "partly_mortal", "supernatural"), kind.key


def test_the_book_kinds_are_all_there() -> None:
    assert {
        "vampire",
        "ghoul",
        "mortal",
        "hunter_inquisition",
        "hunter_arcanum",
        "hunter_twilight",
        "werewolf",
        "mage",
        "fae",
        "wraith",
        "demon",
        "blood_brother",
        "lhiannan",
        "custom",
    } <= set(KINDS)
    assert [k.key for k in KINDS.values() if k.custom] == ["custom"]


def test_the_kinds_file_is_not_a_rule_set() -> None:
    assert "bns_met_npc_kinds.toml" not in [p.name for p in all_rule_set_files()]


def test_every_name_in_volume_2s_kinds_is_a_discipline_or_its_own_numina() -> None:
    for kind in vol2_variants().values():
        own = {n.name for n in kind.numina}
        names = [] if kind.specializations == "any" else list(kind.specializations)
        for pool in kind.pools:
            names += [n for n in pool.needs if n not in own]
        for name in names:
            assert name in DISCIPLINES, (kind.key, name)


def test_every_name_in_the_kinds_is_a_discipline_or_its_own_numina() -> None:
    for kind in KINDS.values():
        if kind.specializations != "any":
            for pattern in kind.specializations:
                found = (
                    any(d.startswith(pattern[:-1]) for d in DISCIPLINES)
                    if pattern.endswith(": *")
                    else pattern in DISCIPLINES
                )
                assert found, (kind.key, pattern)
        for p in kind.powers:
            if p.dots is not None:
                assert p.name in DISCIPLINES, (kind.key, p.name)
            if p.discipline is not None:
                assert p.discipline in DISCIPLINES, (kind.key, p.discipline)
        for n in kind.numina:
            assert n.name not in DISCIPLINES and len(n.levels) == 5, (kind.key, n.name)


@pytest.mark.parametrize(
    ("kind", "name", "size", "per_turn"),
    [
        ("werewolf", "Rage", 10, 3),
        ("mage", "Essence", 10, 3),
        ("fae", "Glamour", 10, 1),
        ("wraith", "Pathos", 10, 3),
        ("demon", "Faith", 10, 3),
        ("hunter_arcanum", "Mana", 5, 1),
        ("hunter_twilight", "Focus", 5, 1),
    ],
)
def test_each_kind_has_its_own_resource(kind: str, name: str, size: int, per_turn: int) -> None:
    resource = KINDS[kind].resource
    assert (resource.name, resource.size, resource.per_turn) == (name, size, per_turn)
    assert resource.regains


# --- Stock NPC rules (pp. 489–490) -----------------------------------------------------


def test_blood_is_5_for_mortals_and_ghouls_and_10_for_supernaturals() -> None:
    assert stock_blood("supernatural") == Resource("Blood", 10, 1)
    assert stock_blood("partly_mortal") == Resource("Blood", 5, 1)
    # Only ghouls can spend a mortal's Blood (p. 490).
    assert stock_blood("mortal") == Resource("Blood", 5, 0)
    assert KINDS["vampire"].resource == Resource("Blood", 10, 1)
    assert KINDS["ghoul"].resource == Resource("Blood", 5, 1)
    assert KINDS["mortal"].resource.size == 5
    assert KINDS["blood_brother"].resource.size == 10


def test_the_pool_is_twice_the_rating_and_5_more_with_a_skill() -> None:
    # The book's bartender, rating 3, Brawl (p. 489).
    stats = stat_block(KINDS["mortal"], 3, [skill("Brawl")])

    assert stats.pool == 6
    assert stats.skill_pools == (("Brawl", 11),)


def test_nemian_the_nosferatu() -> None:
    # The sample on p. 490.
    stats = stat_block(
        KINDS["vampire"],
        4,
        [skill("Brawl"), skill("Stealth"), power("Potence"), power("Obfuscate")],
    )

    assert stats.pool == 8
    assert dict(stats.skill_pools) == {"Brawl": 13, "Stealth": 13}
    assert dict(stats.powers) == {"Potence": 4, "Obfuscate": 4}
    assert stats.health == 4
    assert stats.resource == Resource("Blood", 10, 1)
    assert (stats.willpower, stats.retests) == (0, False)


def test_health_is_the_rating_or_twice_it_for_some_kinds() -> None:
    assert stat_block(KINDS["mortal"], 2, []).health == 2
    # A werewolf rated 3 has 6 health levels (p. 494).
    assert stat_block(KINDS["werewolf"], 3, []).health == 6
    # The Fearsome Courage gestalt, rating 8, has 16 (p. 504).
    assert stat_block(KINDS["blood_brother"], 8, []).health == 16


def test_discipline_dots_reach_the_rating_and_no_further_than_5() -> None:
    assert dict(stat_block(KINDS["ghoul"], 3, [power("Potence")]).powers) == {"Potence": 3}
    gestalt = stat_block(KINDS["blood_brother"], 8, [skill("Brawl"), skill("Melee")])
    assert gestalt.pool == 16
    assert dict(gestalt.skill_pools) == {"Brawl": 21, "Melee": 21}
    assert dict(gestalt.powers) == {"Celerity": 5, "Fortitude": 5, "Potence": 5}


def test_a_kinds_own_powers_come_with_it() -> None:
    # Wormwood, rating 2 (p. 503): 5 Daimoinon, Fortitude and Potence at 2.
    demon = stat_block(KINDS["demon"], 2, [skill("Subterfuge"), power("Chimerstry")])
    assert dict(demon.powers) == {"Daimoinon": 5, "Fortitude": 2, "Potence": 2, "Chimerstry": 2}
    assert demon.built_in == ()
    # Rated 4, it also has one Daimoinon elder power.
    assert [p.name for p in stat_block(KINDS["demon"], 4, []).built_in] == ["Daimoinon elder power"]
    # Every wraith has 2 Dementation; a specialization takes it higher (p. 500).
    assert dict(stat_block(KINDS["wraith"], 1, []).powers) == {"Dementation": 2}
    assert dict(stat_block(KINDS["wraith"], 3, [power("Dementation")]).powers) == {"Dementation": 3}
    werewolf = stat_block(KINDS["werewolf"], 2, [])
    assert [p.name for p in werewolf.built_in] == [
        "Feral Claws",
        "Shape of the Beast: fight form",
        "Shape of the Beast's Wrath",
    ]


def test_the_specializations_are_capped_at_the_rating() -> None:
    assert allowed("mortal", 2, skill("Brawl"), skill("Dodge")) is None
    assert "2 at most" in str(allowed("mortal", 2, skill("Brawl"), skill("Dodge"), skill("Melee")))
    assert "already" in str(allowed("mortal", 2, skill("Brawl"), skill("Brawl")))


def test_the_rating_is_1_to_5_or_higher_where_the_kind_allows() -> None:
    assert "rated 1 to 5" in str(allowed("vampire", 6))
    assert "rated 1 to 5" in str(allowed("vampire", 0))
    assert allowed("blood_brother", 8) is None
    assert allowed("blood_brother", 21) is not None


def test_mortals_cannot_take_discipline_specializations() -> None:
    assert allowed("mortal", 3, power("Potence")) == (
        "A mortal Stock NPC takes skill specialisations only (p. 489)."
    )
    assert allowed("ghoul", 3, power("Potence")) is None
    assert allowed("vampire", 3, power("Thaumaturgy: Path of Blood")) is None


def test_hunters_take_only_their_own_numina_and_powers() -> None:
    assert allowed("hunter_inquisition", 3, skill("Melee"), power("True Faith")) is None
    assert allowed("hunter_inquisition", 3, power("Potence")) is not None
    assert allowed("hunter_arcanum", 4, power("Thaumaturgy: Lure of Flames")) is None
    assert allowed("hunter_arcanum", 4, power("Thaumaturgy: Path of Blood")) is not None
    assert allowed("hunter_twilight", 3, power("Auspex")) is None
    # True Faith gives a dot a rating (p. 491).
    faith = stat_block(KINDS["hunter_inquisition"], 3, [power("True Faith")])
    assert dict(faith.powers) == {"True Faith": 3}


def test_supernaturals_take_the_disciplines_their_kind_lists() -> None:
    assert allowed("werewolf", 3, power("Obeah")) is None
    assert "cannot specialise in Dominate" in str(allowed("werewolf", 3, power("Dominate")))
    # A mage may take any path of Necromancy or Thaumaturgy (p. 496).
    assert allowed("mage", 2, power("Necromancy: Mortis Path")) is None
    assert allowed("mage", 2, power("Thaumaturgy: Path of Blood")) is None
    assert allowed("mage", 2, power("Potence")) is not None
    assert "not a skill" in str(allowed("vampire", 1, skill("Potence")))
    assert allowed("vampire", 1, power("Brawl")) is not None


def test_any_kind_may_take_infernal_investment_for_dark_thaumaturgy() -> None:
    """The V20 LARP SRD's Infernal Investment (issue #414): open to every kind, a
    mortal's too, giving every Dark Thaumaturgy ritual and no dots."""
    assert allowed("mortal", 2, skill("Occult"), power("Infernal Investment")) is None
    assert allowed("werewolf", 1, power("Infernal Investment")) is None
    cultist = stat_block(KINDS["mortal"], 2, [power("Infernal Investment")])
    assert dict(cultist.powers) == {}
    assert [p.name for p in cultist.built_in] == ["Infernal Investment"]
    assert "Dark Thaumaturgy" in cultist.built_in[0].note
    assert stat_block(KINDS["mortal"], 2, []).built_in == ()


def test_a_custom_kind_is_set_up_by_the_storyteller() -> None:
    base: NpcKind = KINDS["custom"]
    angel = custom_kind(base, "Angel", "supernatural", Resource("Grace", 7, 2, "at dawn"))
    hermit = custom_kind(base, "Hermit", "mortal", Resource("Blood", 5, 0))

    assert (angel.label, angel.resource.name) == ("Angel", "Grace")
    assert stat_block(angel, 3, []).resource == Resource("Grace", 7, 2, "at dawn")
    check(angel, 3, [power("Presence")], SKILLS, DISCIPLINES)
    with pytest.raises(StockError, match="skill specialisations only"):
        check(hermit, 3, [power("Presence")], SKILLS, DISCIPLINES)


def test_only_vampiric_kinds_have_the_beast_humanity_and_generation_panels() -> None:
    kinds = npc_kinds()

    for key in ("vampire", "ghoul", "blood_brother"):
        assert all(vars(kinds[key].panels).values()), key
    for key in ("mortal", "werewolf", "mage", "fae", "wraith", "demon", "hunter_arcanum", "custom"):
        assert not any(vars(kinds[key].panels).values()), key


# --- Epic Stock NPCs, elders and giant monsters (Vol. 2 p. 315; Issue 1 p. 113) ---------


def test_epic_stock_npcs_go_to_10_only_where_the_troupe_plays_them() -> None:
    assert "Epic Stock NPCs" in (allowed("vampire", 8) or "")
    assert allowed("vampire", 8, epic=True) is None
    assert allowed("vampire", 10, epic=True) is None
    assert "rated 1 to 10" in (allowed("vampire", 11, epic=True) or "")
    # A Blood Brothers' gestalt goes higher already, and a drone is always 5.
    assert rating_max(KINDS["blood_brother"], True) == 20
    assert "always rated 5" in (allowed("twilight_drone", 4, epic=True) or "")
    assert allowed("twilight_drone", 5) is None


def test_an_epic_stock_npc_has_willpower_equal_to_its_rating() -> None:
    block = stat_block(KINDS["vampire"], 8, [])
    assert (block.pool, block.health, block.willpower, block.retests) == (16, 8, 8, True)
    assert block.rules[0] == EPIC_RULE
    # Not rated past its kind's top: no Willpower, as the core book has it; nor a
    # Blood Brothers' gestalt, which isn't Epic.
    assert stat_block(KINDS["vampire"], 5, []).willpower == 0
    assert stat_block(KINDS["vampire"], 5, []).rules == STOCK_RULES
    assert stat_block(KINDS["blood_brother"], 8, []).willpower == 0


def test_the_elder_specialisation_gives_its_disciplines_elder_powers() -> None:
    elder = [power(ELDER), power("Potence")]
    assert "doesn't play" in (allowed("vampire", 5, *elder) or "")
    assert allowed("vampire", 8, *elder, epic=True) is None
    assert "rate it 4 or more" in (allowed("vampire", 3, *elder, epic=True) or "")
    assert "supernatural" in (allowed("ghoul", 8, power(ELDER), epic=True) or "")
    block = stat_block(
        KINDS["vampire"], 8, elder, {"Potence": ["Potence: Force", "Potence: Flick"]}
    )
    assert [p.name for p in block.built_in] == ["Potence: Force", "Potence: Flick"]
    assert ("Potence", 5) in block.powers
    assert "Elder powers" in block.rules[1]


def test_a_giant_monsters_size_sets_the_physical_attacks_it_takes() -> None:
    assert stat_block(KINDS["werewolf"], 5, []).attacks == 2
    assert stat_block(KINDS["werewolf"], 5, [], size="alpha").attacks == 3
    assert stat_block(KINDS["werewolf"], 5, [], size="beta").attacks == 5
    assert stat_block(KINDS["werewolf"], 5, [], size="delta").attacks == 10
    assert stat_block(KINDS["werewolf"], 5, [], size="omega").attacks is None
    with pytest.raises(StockError):
        check(KINDS["werewolf"], 5, [], SKILLS, DISCIPLINES, size="gamma")


# --- Volume 2's hunters (Vol. 2 pp. 316-325) ---------------------------------------------


def test_volume_2_rewrites_the_three_hunters_and_a_troupe_chooses_which() -> None:
    assert set(vol2_variants()) == {"hunter_inquisition", "hunter_arcanum", "hunter_twilight"}
    assert kinds_for()["hunter_arcanum"] is KINDS["hunter_arcanum"]
    assert kinds_for(["hunter_arcanum"])["hunter_arcanum"].book == VOL2
    assert kinds_for(["hunter_arcanum"])["hunter_twilight"] is KINDS["hunter_twilight"]


def test_father_nathanial_ober_a_hunter_of_faith() -> None:
    """Vol. 2 p. 319's Epic sample: rating 8, two paths of Theurgy."""
    faith = VOL2_KINDS["hunter_inquisition"]
    specs = [power("True Faith"), power("Valeren"), power("Thaumaturgy: Lure of Flames")]
    assert allowed(faith, 8, *specs, epic=True) is None
    block = stat_block(faith, 8, specs)
    assert block.resource == Resource("Mana", 16, 2, "every morning")
    assert block.willpower == 8
    assert block.health == 8
    assert ("True Faith", 4) in block.powers
    pools = {p.name: p.most for p in block.pools}
    assert pools == {"True Faith traits": 4, "Minor Miracles": 4, "Major Miracle": 1}
    # Up to two paths of Theurgy (p. 316).
    three = [*specs, power("Auspex")]
    assert "2 Theurgy specialisations at most" in (allowed(faith, 8, *three, epic=True) or "")


def test_shamus_glass_has_no_major_miracle_below_6() -> None:
    """Vol. 2 p. 319: rating 4, True Faith 2, Mana 8."""
    faith = VOL2_KINDS["hunter_inquisition"]
    block = stat_block(faith, 4, [power("True Faith"), power("Auspex")])
    assert block.resource.size == 8
    assert ("True Faith", 2) in block.powers
    assert {p.name: p.most for p in block.pools} == {"True Faith traits": 2, "Minor Miracles": 2}
    # No True Faith, no miracles.
    assert stat_block(faith, 4, [power("Auspex")]).pools == ()


def test_the_arcanum_has_focus_for_psychic_numina_and_mana_for_hedge_magic() -> None:
    arcanum = VOL2_KINDS["hunter_arcanum"]
    hedge = stat_block(arcanum, 3, [power("Necromancy: Sepulchre Path")])
    assert hedge.resource.size == 6 and hedge.pools == ()
    psychic = stat_block(arcanum, 3, [power("Obfuscate")])
    assert [(p.name, p.most, p.per_turn) for p in psychic.pools] == [("Focus", 6, 2)]
    # Volume 2 moves Psychic Numina from Project Twilight to the Arcanum (p. 320).
    assert allowed(VOL2_KINDS["hunter_twilight"], 3, power("Auspex")) is not None
    assert allowed("hunter_twilight", 3, power("Auspex")) is None


def test_an_epic_project_twilight_agent_has_serums() -> None:
    twilight = VOL2_KINDS["hunter_twilight"]
    assert stat_block(twilight, 5, []).pools == ()
    assert [(p.name, p.most) for p in stat_block(twilight, 7, []).pools] == [("Serum doses", 7)]
