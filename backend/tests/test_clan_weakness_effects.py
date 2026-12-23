"""What clan weaknesses do (issue #1197): which a sheet carries, worked out in one place
(horatio.clan_weaknesses.carried), and what each changes and says on the Play View, in
feeding, checks and prices, labelled with the weakness it comes from."""

from collections.abc import Callable
from dataclasses import replace
from functools import cache
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import clan_weaknesses
from horatio.reference import (
    Sheet,
    feeding_notes,
    frenzy,
    pools,
    pools_tab,
    technique_bases,
    weakness_lines,
    work_out,
)
from horatio.rules import feeding
from horatio.rules.checks import Context, violations
from horatio.rules.files import DATA_DIR, load_rule_set
from horatio.rules.model import RuleSetData, SheetTrait, TroupeRules
from horatio.rules.pricing import choose_rule
from tests.api_helpers import Troupe
from tests.conftest import ghoul_rule_set
from tests.test_api_troupe_settings_share import ok
from tests.test_clan_names import at_home

FREE = ("merits", "Golconda Seeker", 5, "No clan weakness")


@cache
def vampire() -> RuleSetData:
    return load_rule_set(DATA_DIR / "bns_met_vampire.toml")


def sheet(
    clan: str, *more: tuple[str, str, int | None, str] | tuple[str, str, int | None]
) -> list[SheetTrait]:
    """A sheet of the clan, at Humanity 5, with `more` (category, name, rating, detail?)."""
    traits = [SheetTrait("clan", clan), SheetTrait("paths", "Humanity", 5)]
    for t in more:
        traits.append(SheetTrait(t[0], t[1], t[2], detail=t[3] if len(t) > 3 else ""))  # type: ignore[misc]
    return traits


def carried(
    clan: str, *more: Any, rule_set: RuleSetData | None = None
) -> list[tuple[str, str | None]]:
    return [
        (c.clan, c.via) for c in clan_weaknesses.carried(rule_set or vampire(), sheet(clan, *more))
    ]


# --- which weaknesses a sheet carries ------------------------------------------------


def test_a_bloodline_has_its_own_its_clans_or_both() -> None:
    # Its own instead of its clan's (p. 61), and its clan's where it has none (Telyav).
    assert carried("Toreador: Ishtarri") == [("Toreador: Ishtarri", None)]
    assert carried("Tremere: Telyav") == [("Tremere", None)]
    assert carried("Tzimisce: Bratovitch") == [("Tzimisce: Bratovitch", None)]
    # Its own as well as its clan's (Vol. 2, p. 33; Vol. 2, p. 48).
    assert carried("Gangrel: Anda") == [("Gangrel: Anda", None), ("Gangrel", None)]
    assert carried("Nosferatu: Creeps") == [("Nosferatu: Creeps", None), ("Nosferatu", None)]
    # Both the Baali's and the Lasombra's (p. 72).
    assert carried("Baali: Angelis Ater") == [
        ("Baali: Angelis Ater", None),
        ("Baali", None),
        ("Lasombra", None),
    ]


def test_coldly_logical_adds_the_true_brujah_weakness() -> None:
    assert carried("Brujah", ("flaws", "Brujah: Coldly Logical", 1)) == [
        ("Brujah", None),
        ("Brujah: True Brujah", "Brujah: Coldly Logical"),
    ]


DUAL_CASTE = ("flaws", "Assamite: Dual Caste", 1)
REVENANT = "Tzimisce: Revenant Family Weakness"


def test_dual_caste_adds_the_other_castes_weakness() -> None:
    # A Warrior the Sorcerer's, a Sorcerer the Vizier's, a Vizier the Warrior's (Vol. 2,
    # p. 269): the flaw needs no detail.
    assert carried("Assamite", DUAL_CASTE) == [
        ("Assamite", None),
        ("Assamite: Sorcerer", "Assamite: Dual Caste"),
    ]
    assert carried("Assamite: Sorcerer", DUAL_CASTE) == [
        ("Assamite: Sorcerer", None),
        ("Assamite: Vizier", "Assamite: Dual Caste"),
    ]
    assert carried("Assamite: Vizier", DUAL_CASTE) == [
        ("Assamite: Vizier", None),
        ("Assamite", "Assamite: Dual Caste"),
    ]


def test_an_added_caste_weakness_does_what_it_does() -> None:
    # A Vizier with the Warrior's gets its switch.
    vizier, done = worked(sheet("Assamite: Vizier", DUAL_CASTE))
    assert any(s.key == "Tasted vampire blood" for s in done.switches)
    # A Warrior with the Sorcerer's: a line under Obfuscate (core p. 45).
    traits = sheet(
        "Assamite",
        DUAL_CASTE,
        ("attributes", "Mental", 3),
        ("skills", "Stealth", 2),
        ("disciplines", "Obfuscate", 1),
    )
    warrior, done = worked(traits)
    obfuscate = pool_of(pools(warrior, done.effects), "discipline:Obfuscate")
    assert "Auspex gets a +1 wild card against your Obfuscate (Sorcerer weakness)" in (
        obfuscate.notes
    )
    # The card gives both, the added one without "Instead of the Assamite weakness".
    lines = weakness_lines(warrior)
    assert [(w.name, w.via) for w in lines] == [
        ("Assamite weakness", None),
        ("Sorcerer weakness", "Assamite: Dual Caste"),
    ]
    assert lines[1].text.startswith("Their magic shows through Obfuscate")
    assert lines[1].page == "45"
    # A Sorcerer's own keeps its words.
    sorcerer, _ = worked(sheet("Assamite: Sorcerer"))
    assert weakness_lines(sorcerer)[0].text.startswith("Instead of the Assamite weakness")


def test_revenant_family_weakness_adds_the_familys() -> None:
    assert vampire().trait_properties("flaws", REVENANT)["choices"] == [
        "Bratovitch",
        "Grimaldi",
        "Obertus",
        "Zantosa",
    ]
    # The Bratovitch family's is the bloodline's (Vol. 2, p. 37): a Beast trait more.
    assert carried("Tzimisce", ("flaws", REVENANT, 2, "Bratovitch")) == [
        ("Tzimisce", None),
        ("Tzimisce: Bratovitch", REVENANT),
    ]
    bratovitch, done = worked(sheet("Tzimisce", ("flaws", REVENANT, 2, "Bratovitch")))
    resist = frenzy(bratovitch, done.effects)
    assert [(p.label, p.value) for p in resist.beast] == [("Bratovitch weakness", 1)]
    # The others' are the flaw's own, with reminders only (Vol. 2, p. 278).
    for family, said in (
        ("Grimaldi", "Vinculum 5"),
        ("Obertus", "Obsessed with knowledge"),
        ("Zantosa", "1 maximum Willpower"),
    ):
        found, _ = worked(sheet("Tzimisce", ("flaws", REVENANT, 2, family)))
        tzimisce, line = weakness_lines(found)
        assert tzimisce.name == "Tzimisce weakness"
        assert (line.name, line.via, line.page) == (
            f"{family} weakness",
            REVENANT,
            "Vol. 2, p. 278",
        )
        assert said in line.text
    obertus, _ = worked(sheet("Tzimisce", ("flaws", REVENANT, 2, "Obertus")))
    assert [n.split(" ", 1)[0] for n in weakness_lines(obertus)[1].notes] == [
        "Impatient",
        "Intolerant",
    ]


def test_an_unnamed_revenant_family_is_asked_for() -> None:
    found, _ = worked(sheet("Tzimisce", ("flaws", REVENANT, 2)))
    (_, line) = weakness_lines(found)
    assert (line.name, line.via) == ("Revenant family weakness", REVENANT)
    assert line.text.startswith("Which family?")
    # It's no weakness that checks or prices ask about.
    assert clan_weaknesses.carries(vampire(), sheet("Tzimisce", ("flaws", REVENANT, 2))) == {
        "Tzimisce"
    }


def test_an_infernal_acolyte_carries_the_baali_weakness_alone() -> None:
    # Reborn a Baali in every way, with none of the old clan's weakness (Vol. 2 Issue 1,
    # p. 46): the sheet's clan is Baali.
    acolyte = ("merits", "Infernal Acolyte", 1)
    assert carried("Baali", acolyte) == [("Baali", None)]
    assert "Infernal Acolyte is only for Baali. (Vol. 2 Issue 1, p. 46)" in broken(
        "Toreador", acolyte
    )
    assert not any("only for Baali" in m for m in broken("Baali", acolyte))
    assert {"category": "merits", "name": "Infernal Acolyte"} in vampire().creation_only


def test_a_golconda_seeker_who_took_freedom_carries_none_while_humane() -> None:
    assert carried("Salubri", FREE) == []
    assert clan_weaknesses.lifted(vampire(), sheet("Salubri", FREE))
    # Another benefit leaves it, and so does Humanity below 5 (pp. 249-250).
    assert carried("Salubri", ("merits", "Golconda Seeker", 5, "2 more Blood a turn")) == [
        ("Salubri", None)
    ]
    low = [t if t.category != "paths" else replace(t, rating=4) for t in sheet("Salubri", FREE)]
    assert [c.clan for c in clan_weaknesses.carried(vampire(), low)] == ["Salubri"]
    assert not clan_weaknesses.lifted(vampire(), low)
    # The merit offers the benefit as its detail.
    assert "No clan weakness" in vampire().trait_properties("merits", "Golconda Seeker")["choices"]


def test_a_ghoul_carries_none() -> None:
    assert carried("Salubri", rule_set=ghoul_rule_set()) == []


def test_the_brujah_play_the_troupes_book() -> None:
    (core,) = clan_weaknesses.carried(vampire(), sheet("Brujah"))
    assert (core.weakness.book, core.weakness.page, core.chosen) == ("core", "45", False)
    assert core.effects["pools"] == [{"pool": "frenzy", "difficulty": 2}]
    lash_out = replace(vampire(), weakness_books={"Brujah": "vol2", "Tremere": "vol2"})
    (vol2,) = clan_weaknesses.carried(lash_out, sheet("Brujah"))
    assert (vol2.weakness.book, vol2.weakness.page, vol2.chosen) == ("vol2", "Vol. 2, p. 121", True)
    assert vol2.effects["pools"][0]["beast"] == 2


# --- the Play View -------------------------------------------------------------------


def worked(traits: list[SheetTrait], rule_set: RuleSetData | None = None) -> tuple[Sheet, Any]:
    rule_set = rule_set or vampire()
    found = Sheet.of(traits, rule_set)
    return found, work_out(found, technique_bases(rule_set))


def test_brujah_frenzy_is_harder_or_counts_beast_traits_as_the_troupe_plays_it() -> None:
    brujah, done = worked(sheet("Brujah", ("attributes", "Mental", 3)))
    resist = frenzy(brujah, done.effects)
    assert [(p.label, p.value) for p in resist.against] == [("Brujah weakness", 2)]
    assert resist.beast == [] and resist.notes == []

    lash_out = replace(vampire(), weakness_books={"Brujah": "vol2"})
    brujah, done = worked(sheet("Brujah"), lash_out)
    resist = frenzy(brujah, done.effects)
    assert resist.against == []
    assert [(p.label, p.value) for p in resist.beast] == [("Brujah weakness", 2)]
    assert resist.notes[0].startswith("Brujah weakness: 2 more Beast traits for frenzy only")


def test_bratovitch_count_a_beast_trait_more_and_gangrel_grow_features() -> None:
    bratovitch, done = worked(sheet("Tzimisce: Bratovitch"))
    resist = frenzy(bratovitch, done.effects)
    assert [(p.label, p.value) for p in resist.beast] == [("Bratovitch weakness", 1)]
    # Said in the Frenzy panel, not under Also.
    assert "never for losing Morality" in resist.notes[0]

    anda, done = worked(sheet("Gangrel: Anda"))
    assert frenzy(anda, done.effects).notes == [
        "Gangrel weakness: each frenzy gives you another animal feature, until you next"
        " sleep for a day."
    ]


def test_an_assamite_switches_on_tasted_vampire_blood() -> None:
    assamite, done = worked(sheet("Assamite"))
    (tasted,) = [s for s in done.switches if s.key == "Tasted vampire blood"]
    assert (tasted.origin, tasted.page) == ("Assamite weakness", "p. 44")
    assert "Frenzy resisted as if with 2 Beast traits more" in tasted.changes
    assert any("diablerize" in n for n in tasted.notes)
    resist = frenzy(assamite, done.effects)
    assert resist.beast == []
    assert [(p.switch, p.label, p.value) for p in resist.switched_beast] == [
        ("Tasted vampire blood", "Assamite weakness", 2)
    ]
    # A Sorcerer has its own weakness instead (p. 45), so no switch.
    _, done = worked(sheet("Assamite: Sorcerer"))
    assert not any(s.key == "Tasted vampire blood" for s in done.switches)


def pool_of(found: list[Any], key: str) -> Any:
    return next(p for p in found if p.key == key)


def test_followers_of_set_lose_2_in_bright_light() -> None:
    # Every test pool but the defences (core p. 48): not Dodge, which is Physical
    # defence, nor initiative, which is no test, but frenzy too (#1218).
    traits = sheet(
        "Followers of Set",
        ("attributes", "Physical", 3),
        ("attributes", "Social", 3),
        ("attributes", "Mental", 2),
        ("skills", "Brawl", 1),
        ("skills", "Dodge", 2),
        ("skills", "Investigation", 1),
        ("disciplines", "Presence", 1),
    )
    setite, done = worked(traits)
    (light,) = [s for s in done.switches if s.key == "In bright light"]
    assert (light.name, light.origin, light.page, light.weakness) == (
        "Followers of Set weakness: in bright light",
        "Followers of Set weakness",
        "p. 48",
        True,
    )
    assert light.changes == ["-2 every pool but Dodge, initiative and the defences"]
    made = pools(setite, done.effects)
    for key in ("attack:Brawl", "discipline:Presence", "skill:Investigation"):
        assert [(s.switch, s.label, s.value) for s in pool_of(made, key).switched] == [
            ("In bright light", "Followers of Set weakness", -2)
        ], key
    for key in ("initiative", "dodge", "defense:Mental", "defense:Social", "defense:Physical"):
        assert pool_of(made, key).switched == [], key
    # Only while the switch is on: the Play View adds it then.
    assert pool_of(made, "attack:Brawl").total == 4
    resist = frenzy(setite, done.effects)
    assert [(p.switch, p.label, p.value) for p in resist.switched] == [
        ("In bright light", "Followers of Set weakness", -2)
    ]
    assert [p.value for p in resist.parts] == [2]
    # Sunlight is a reminder on the card.
    (line,) = weakness_lines(setite)
    assert line.notes == ["Sunlight does 1 more damage to you."]
    # The Tlacique and the Vipers have no weakness of their own, so carry it.
    for bloodline in ("Followers of Set: Tlacique", "Followers of Set: Vipers"):
        _, done = worked(sheet(bloodline))
        assert any(s.key == "In bright light" for s in done.switches), bloodline


SABBAT = ("sect", "Sabbat", None)
ATRA = ("sabbat_rituals", "Atra Sacramentum", None)


def lifts(traits: list[SheetTrait]) -> list[Any]:
    _, done = worked(traits)
    return [s for s in done.switches if s.lifts_weakness]


def test_every_sabbat_vampire_may_lift_their_weakness_for_the_night() -> None:
    # Everyone who takes part in the Atra Sacramentum gets its benefit (core
    # pp. 438-439), so knowing the ritus doesn't matter.
    (atra,) = lifts(sheet("Brujah", SABBAT))
    assert (atra.key, atra.name, atra.origin, atra.page, atra.weakness) == (
        "Atra Sacramentum",
        "Atra Sacramentum",
        "Sabbat ritus",
        "pp. 438-439",
        False,
    )
    assert atra.notes[0].startswith("It cost you 2 aggravated damage")
    assert [s.key for s in lifts(sheet("Brujah", SABBAT, ATRA))] == ["Atra Sacramentum"]
    # None for another sect, nor for a Golconda Seeker already freed of theirs.
    assert lifts(sheet("Brujah")) == []
    assert lifts(sheet("Brujah", ("sect", "Camarilla", None))) == []
    assert lifts(sheet("Brujah", SABBAT, FREE)) == []


def test_lifted_the_play_view_shows_no_weakness() -> None:
    traits = sheet(
        "Followers of Set",
        SABBAT,
        ("attributes", "Physical", 3),
        ("skills", "Brawl", 1),
    )
    setite, _ = worked(traits)
    bare = pools_tab(replace(setite, weaknesses=[]), technique_bases(vampire()))
    assert pool_of(bare.pools, "attack:Brawl").switched == []
    assert bare.frenzy.switched == []
    # The weakness's own switch is marked, for the Play View to leave out meanwhile.
    _, done = worked(sheet("Assamite", SABBAT))
    (tasted,) = [s for s in done.switches if s.key == "Tasted vampire blood"]
    assert tasted.weakness


def test_pool_penalties_name_the_weakness() -> None:
    traits = sheet(
        "Daughters of Cacophony",
        ("attributes", "Mental", 4),
        ("skills", "Investigation", 2),
    )
    daughter, done = worked(traits)
    investigation = pool_of(pools(daughter, done.effects), "skill:Investigation")
    assert [(p.label, p.value) for p in investigation.parts][-1] == (
        "Daughters of Cacophony weakness",
        -2,
    )
    assert investigation.total == 4 + 2 - 2

    gargoyle, done = worked(sheet("Gargoyles", ("attributes", "Mental", 3)))
    mental = pool_of(pools(gargoyle, done.effects), "defense:Mental")
    assert mental.total == 3
    assert [(v.when, v.total) for v in mental.variants] == [("Against Dominate", 1)]

    ishtarri, done = worked(sheet("Toreador: Ishtarri", ("attributes", "Social", 3)))
    social = pool_of(pools(ishtarri, done.effects), "defense:Social")
    assert [(v.when, v.total) for v in social.variants] == [
        ("Against Presence and other powers over emotion", 1)
    ]

    tzimisce, done = worked(sheet("Tzimisce", ("attributes", "Physical", 4)))
    brawl = pool_of(pools(tzimisce, done.effects), "attack:Brawl")
    assert [(v.when, v.total) for v in brawl.variants] == [
        ("For each day without your native soil (to -5)", 3)
    ]


def test_every_pool_reminders_and_notes() -> None:
    from horatio.reference import other_notes

    lhiannan, done = worked(sheet("Lhiannan"))
    assert (
        "Lhiannan weakness: -1 to every pool for each night in a city, until a night in the wild"
        in (other_notes(done.effects))
    )
    (line,) = weakness_lines(lhiannan)
    assert (line.name, line.page, line.book) == ("Lhiannan weakness", "Vol. 2, p. 53", None)
    assert "difficulties against you are 2 lower" in line.notes[0]

    _, done = worked(sheet("Nagaraja"))
    assert "Nagaraja weakness: -1 to every pool for each night without human flesh" in (
        other_notes(done.effects)
    )


def test_a_toreador_spends_willpower_to_look_away() -> None:
    toreador, _ = worked(sheet("Toreador"))
    (line,) = weakness_lines(toreador)
    (use,) = line.uses
    assert (use.label, use.spends, use.page) == ("Resist beauty", True, "p. 61")
    assert use.cost is not None and (use.cost.tracker, use.cost.amount) == ("willpower", 1)


def test_the_weakness_lines_say_which_book_and_what_brought_it() -> None:
    troupe = replace(vampire(), weakness_books={"Brujah": "core", "Tremere": "vol2"})
    brujah, _ = worked(sheet("Brujah", ("flaws", "Brujah: Coldly Logical", 1)), troupe)
    lines = weakness_lines(brujah)
    assert [(w.name, w.book, w.via) for w in lines] == [
        ("Brujah weakness", "Core book", None),
        ("True Brujah weakness", None, "Brujah: Coldly Logical"),
    ]
    # With no troupe there's no choice to name: it plays its default.
    brujah, _ = worked(sheet("Brujah"))
    assert [w.book for w in weakness_lines(brujah)] == [None]
    seeker, _ = worked(sheet("Toreador", FREE))
    assert weakness_lines(seeker) == [] and seeker.freed


def test_feeding_reminders_for_the_feed_sheet() -> None:
    giovanni, _ = worked(sheet("Giovanni: Premascine"))
    assert feeding_notes(giovanni) == [
        "Giovanni weakness: your bite does 3 damage to a mortal for each Blood you take, not 2."
    ]
    creeps, _ = worked(sheet("Nosferatu: Creeps"))
    assert [n.split(":")[0] for n in feeding_notes(creeps)] == ["Creeps weakness"]


# --- feeding between games -----------------------------------------------------------


def rules() -> TroupeRules:
    return TroupeRules(rule_set=vampire())


def need(clan: str, *more: Any) -> feeding.Need:
    return feeding.need(1, "", feeding.basis(rules(), sheet(clan, *more)))


def test_herd_counts_for_nothing_where_the_weakness_says() -> None:
    for clan, source in (
        ("Nagaraja", "Nagaraja weakness"),
        ("Nosferatu: Creeps", "Creeps weakness"),
        ("Salubri", "Salubri weakness"),
    ):
        found = need(clan)
        assert found.herd_factor == 0, clan
        assert [line.text for line in found.lines][1] == f"{source} (no Herd)"
    # Healers feed from Herd, but any other way takes an action more (p. 80).
    healer = need("Salubri: Healer")
    assert healer.herd_factor == 1 and healer.needed == 2
    assert healer.lines[1].text == "Healer weakness +1 (unless fed from Herd)"
    assert healer.notes == ("Healer weakness: you can feed only on the willing.",)
    # Freed of it, Herd counts again.
    assert need("Nagaraja", FREE).herd_factor == 1


def test_feeding_notes_go_with_the_need() -> None:
    assert need("Ventrue: Crusader").notes == (
        "Ventrue weakness: you feed only on your chosen kind of mortal; other mortal or animal"
        " blood gives you nothing, but vampire and other supernatural blood still feeds you."
        " Feeding in unfamiliar territory takes 1 more downtime action to come to the game at"
        " full Blood.",
    )
    assert need("Gangrel").notes == ()


# --- checks and prices ---------------------------------------------------------------


def broken(clan: str, *more: Any) -> list[str]:
    traits = sheet(clan, *more)
    context = Context(weaknesses=clan_weaknesses.carries(vampire(), traits))
    return [v.message for v in violations(vampire().checks, traits, context)]


def test_herd_is_barred_by_the_weakness_not_the_clan() -> None:
    herd = ("backgrounds", "Herd", 1)
    assert "Nagaraja cannot take Herd" in " ".join(broken("Nagaraja", herd))
    assert "Creeps cannot take Herd" in " ".join(broken("Nosferatu: Creeps", herd))
    assert "Salubri cannot take Herd. (p. 77)" in broken("Salubri", herd)
    # A Healer's weakness is its own, and it feeds from Herd (p. 80).
    assert not any("Herd" in m for m in broken("Salubri: Healer", herd))
    assert not any("Herd" in m for m in broken("Salubri", herd, FREE))


def test_coldly_logical_bars_empathy_and_doubles_morality() -> None:
    empathy = ("skills", "Empathy", 1)
    assert any(
        "rules out Empathy" in m
        for m in broken("Brujah", empathy, ("flaws", "Brujah: Coldly Logical", 1))
    )
    assert not any("Empathy" in m for m in broken("Brujah", empathy))

    humanity = SheetTrait("paths", "Humanity", 5)
    for clan, more, rate in (
        ("Brujah", (), 10),
        ("Brujah", (("flaws", "Brujah: Coldly Logical", 1),), 20),
        ("Brujah: True Brujah", (), 20),
        ("Brujah: True Brujah", (FREE,), 10),
    ):
        rule = choose_rule(rules(), sheet(clan, *more), humanity)
        assert rule.rate == rate, (clan, more)


# --- through the API ------------------------------------------------------------------


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def test_the_play_view_follows_the_troupes_brujah_choice(troupe: Troupe) -> None:
    character_id = at_home(troupe, "Tyler", "Brujah")

    def found() -> dict[str, Any]:
        return ok(troupe.player.client.get(f"/characters/{character_id}/play/reference"))

    shown = found()
    assert shown["frenzy"]["against"] == [{"label": "Brujah weakness", "value": 2, "unless": None}]
    assert [(w["name"], w["book"], w["page"]) for w in shown["weaknesses"]] == [
        ("Brujah weakness", "Core book", "45")
    ]
    ok(
        troupe.storyteller.client.put(
            f"/troupes/{troupe.id}/clan-weaknesses", json={"core": ["Tremere"]}
        )
    )
    shown = found()
    assert shown["frenzy"]["against"] == []
    assert shown["frenzy"]["beast"] == [{"label": "Brujah weakness", "value": 2}]
    assert shown["weaknesses"][0]["page"] == "Vol. 2, p. 121"


def test_the_play_view_has_the_pools_without_weakness_for_the_sabbat(troupe: Troupe) -> None:
    def shown(character_id: str) -> dict[str, Any]:
        return ok(troupe.player.client.get(f"/characters/{character_id}/play/reference"))

    # The Atra Sacramentum lifts the Brujah's harder frenzy for the night (core
    # pp. 438-439): the Play View shows this while its switch is on.
    sabbat = shown(at_home(troupe, "Gutter", "Brujah", sect="Sabbat"))
    assert sabbat["frenzy"]["against"] == [{"label": "Brujah weakness", "value": 2, "unless": None}]
    lifted = sabbat["without_weakness"]
    assert lifted["frenzy"]["against"] == []
    assert [p["key"] for p in lifted["pools"]] == [p["key"] for p in sabbat["pools"]]
    assert shown(at_home(troupe, "Mallory", "Brujah"))["without_weakness"] is None
