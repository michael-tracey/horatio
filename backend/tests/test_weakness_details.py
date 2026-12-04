"""What a player names with the clan for its weakness (issue #1218): the Malkavian's
derangement, the Ravnos's Compulsion and the Ventrue's prey, kept as the clan's detail
(horatio.weakness_details); the Vizier's Obsession, which the book names; and where
each is said: the Play View, feeding, the sheet, the staff's list of Derangement flaws
to check, and the Rack's feeding numbers."""

import uuid
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import clan_weaknesses
from horatio.models import AuditEvent, CharacterTrait, RuleSet, TraitCategory, TraitDefinition
from horatio.rules.checks import Context, violations
from horatio.rules.model import SheetTrait
from tests.api_helpers import Person, Troupe, new_character
from tests.test_api_creation import creation
from tests.test_api_finish_blockers import build_but_disciplines, finish, place_disciplines
from tests.test_api_troupe_settings_share import ok
from tests.test_clan_names import at_home
from tests.test_clan_weakness_effects import need, sheet, vampire, worked

pytestmark = pytest.mark.usefixtures("without_bank")


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def asked(clan: str, *more: Any, detail: str = "") -> list[tuple[str, str, str, bool, bool]]:
    traits = [SheetTrait("clan", clan, detail=detail), *sheet(clan, *more)[1:]]
    return [
        (w.name, w.asked.label, w.asked.answer, w.asked.fixed, w.asked.kept)
        for w in clan_weaknesses.carried(vampire(), traits)
        if w.asked is not None
    ]


# --- what is asked, and of whom ---------------------------------------------------------


def test_the_derangement_or_prey_goes_with_the_weakness() -> None:
    malkavian = ("Malkavian weakness", "Derangement", "Phobia: water", False, True)
    assert asked("Malkavian", detail="Phobia: water") == [malkavian]
    # Bloodlines carrying the Malkavian weakness name it too (p. 57).
    assert asked("Malkavian: Knights of the Moon", detail="Phobia: water") == [malkavian]
    assert asked("Malkavian: Ananke", detail="Phobia: water") == [malkavian]
    assert asked("Ravnos: Brahman") == [("Ravnos weakness", "Compulsion", "", False, True)]
    assert asked("Ventrue: Crusader", detail="redheads") == [
        ("Ventrue weakness", "Prey", "redheads", False, True)
    ]
    # The Vizier's is the book's (p. 44), so a Sorcerer with Dual Caste carries it too,
    # with nothing to name.
    obsession = ("Vizier weakness", "Derangement", "Obsession: unknown knowledge", True, False)
    assert asked("Assamite: Vizier") == [obsession]
    assert asked("Assamite: Sorcerer", ("flaws", "Assamite: Dual Caste", 2)) == [obsession]
    # None for a clan without one, a Golconda Seeker freed of it, or an Angelis Ater,
    # whose detail is its in-clan choice.
    assert asked("Brujah") == []
    assert asked("Malkavian", ("merits", "Golconda Seeker", 5, "No clan weakness")) == []
    assert asked("Baali: Angelis Ater", detail="Potence") == []


def test_the_ventrue_feeding_note_names_the_prey() -> None:
    named = SheetTrait("clan", "Ventrue", detail="distance runners")
    found, _ = worked([named, *sheet("Ventrue")[1:]])
    note = (
        "you feed only on {}; other mortal or animal blood gives you nothing, but vampire"
        " and other supernatural blood still feeds you. Feeding in unfamiliar territory"
        " takes 1 more downtime action to come to the game at full Blood."
    )
    assert [n for w in found.weaknesses if (n := w.effects.get("feeding_note"))] == [
        note.format("distance runners")
    ]
    # Until it is named, and between games.
    assert need("Ventrue").notes == (
        f"Ventrue weakness: {note.format('your chosen kind of mortal')}",
    )


def test_creation_asks_for_it_and_no_one_else() -> None:
    def broken(clan: str, detail: str = "", **context: Any) -> list[str]:
        traits = [SheetTrait("clan", clan, detail=detail), *sheet(clan)[1:]]
        weaknesses = clan_weaknesses.carries(vampire(), traits)
        found = violations(vampire().checks, traits, Context(weaknesses=weaknesses, **context))
        return [v.message for v in found if v.check.category == "clan"]

    for clan, wanted in (
        ("Malkavian", "Name your derangement"),
        ("Malkavian: Knights of the Moon", "Name your derangement"),
        ("Ravnos", "Name your Compulsion"),
        ("Ventrue: Crusader", "Name your prey"),
    ):
        messages = broken(clan)
        assert any(m.startswith(wanted) for m in messages), clan
        assert not any(m.startswith(wanted) for m in broken(clan, "named")), clan
        # A character finished before it was asked, or an NPC, isn't held to it.
        assert not any(m.startswith(wanted) for m in broken(clan, finished=True)), clan
        assert not any(m.startswith(wanted) for m in broken(clan, npc=True)), clan
    assert not any(m.startswith("Name your") for m in broken("Assamite: Vizier"))


def test_a_corsair_cannot_take_overconfident() -> None:
    corsair = [*sheet("Lasombra: Corsairs"), SheetTrait("flaws", "Overconfident", 2)]
    context = Context(weaknesses=clan_weaknesses.carries(vampire(), corsair))
    assert any(
        "Overconfident repeats the Corsairs weakness" in v.message
        for v in violations(vampire().checks, corsair, context)
    )
    found, _ = worked(sheet("Lasombra: Corsairs"))
    assert any("Overconfident" in n for w in found.weaknesses for n in w.effects["notes"])


# --- naming it --------------------------------------------------------------------------


def name_it(person: Person, character_id: str, detail: str) -> Any:
    return person.client.put(f"/characters/{character_id}/weakness-detail", json={"detail": detail})


def details(person: Person, character_id: str) -> list[dict[str, Any]]:
    return ok(person.client.get(f"/characters/{character_id}/sheet"))["weakness_details"]


def test_creation_is_not_finished_without_the_prey(troupe: Troupe) -> None:
    player = troupe.player
    character_id = new_character(troupe, player, "Octavia", finished=False, clan="Ventrue")
    build_but_disciplines(player, character_id)
    place_disciplines(player, character_id, ["Dominate", "Fortitude", "Presence"])
    refused = finish(player, character_id)
    assert refused.status_code == 409 and "Name your prey" in refused.text
    assert [d["asked"]["label"] for d in details(player, character_id)] == ["Prey"]

    # While she is built it can change.
    ok(name_it(player, character_id, "night-shift nurses"))
    ok(name_it(player, character_id, "  distance runners "))
    shown = details(player, character_id)
    assert shown == [
        {
            "weakness": "Ventrue weakness",
            "page": "68",
            "asked": shown[0]["asked"] | {"answer": "distance runners", "fixed": False},
            "open": True,
        }
    ]
    assert finish(player, character_id).status_code == 200, creation(player, character_id)
    # Finished, it is hers for good.
    assert details(player, character_id)[0]["open"] is False
    again = name_it(player, character_id, "redheads")
    assert again.status_code == 409 and "named already" in again.text


def test_a_character_finished_before_names_it_once(troupe: Troupe, session: Session) -> None:
    character_id = at_home(troupe, "Mirela", "Malkavian")
    player = troupe.player
    assert details(player, character_id)[0]["open"] is True
    # The sheet holds nothing against it: it was finished before it was asked.
    problems = ok(player.client.get(f"/characters/{character_id}/sheet"))["problems"]
    assert not any("Name your" in p["message"] for p in problems)
    # Staff approve; they don't edit a player's character.
    assert name_it(troupe.storyteller, character_id, "Phobia: water").status_code == 403
    assert name_it(player, character_id, " ").status_code == 422
    ok(name_it(player, character_id, "Phobia: water"))
    assert details(player, character_id)[0]["asked"]["answer"] == "Phobia: water"
    assert name_it(player, character_id, "Phobia: fire").status_code == 409
    logged = session.scalars(
        select(AuditEvent).where(
            AuditEvent.action == "sheet.weakness_detail",
            AuditEvent.character_id == uuid.UUID(character_id),
        )
    ).all()
    assert [e.data["detail"] for e in logged] == ["Phobia: water"]

    # Nothing to name for a clan without one.
    brujah = at_home(troupe, "Rowan", "Brujah")
    assert name_it(player, brujah, "anything").status_code == 422


# --- where it shows -----------------------------------------------------------------


def test_the_play_view_lists_the_derangement_and_the_card_names_it(troupe: Troupe) -> None:
    player = troupe.player
    character_id = at_home(troupe, "Ilse", "Malkavian", sect="Sabbat")
    ok(name_it(player, character_id, "Phobia: water"))
    view = ok(player.client.get(f"/characters/{character_id}/play"))
    assert view["derangements"]["weakness"] == [
        {"name": "Phobia: water", "source": "Malkavian weakness"}
    ]
    reference = ok(player.client.get(f"/characters/{character_id}/play/reference"))
    assert [w["asked"]["answer"] for w in reference["weaknesses"]] == ["Phobia: water"]
    # The Atra Sacramentum leaves it out for the night (core pp. 438-439): it is part of
    # the weakness, not of the pools, which the switch's view carries without it.
    assert "Phobia" not in str(reference["without_weakness"])
    assert any(s["lifts_weakness"] for s in view["powers"])

    ravnos = at_home(troupe, "Anca", "Ravnos")
    view = ok(player.client.get(f"/characters/{ravnos}/play"))
    assert view["derangements"]["weakness"] == [{"name": "", "source": "Ravnos weakness"}]


def test_staff_see_derangement_flaws_that_may_be_the_clans(
    troupe: Troupe, session: Session
) -> None:
    player = troupe.player
    derangement = session.scalars(
        select(TraitDefinition)
        .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
        .join(RuleSet, TraitCategory.rule_set_id == RuleSet.id)
        .where(
            RuleSet.splat == "vampire",
            TraitCategory.key == "flaws",
            TraitDefinition.name == "Derangement",
        )
    ).one()

    def flaw(character_id: str, detail: str) -> None:
        """The Derangement flaw, as a character finished before #1218 holds it."""
        session.add(
            CharacterTrait(
                character_id=uuid.UUID(character_id),
                trait_definition_id=derangement.id,
                rating=2,
                detail=detail,
            )
        )
        session.flush()

    unnamed = at_home(troupe, "Benedek", "Malkavian")
    flaw(unnamed, "Paranoia: being watched")
    same = at_home(troupe, "Celestine", "Ravnos")
    flaw(same, "Compulsion: theft")
    ok(name_it(player, same, "compulsion: Theft"))
    other = at_home(troupe, "Dorottya", "Malkavian")
    flaw(other, "Phobia: fire")
    ok(name_it(player, other, "Phobia: water"))
    at_home(troupe, "Emeric", "Malkavian")

    url = f"/troupes/{troupe.id}/clan-derangements"
    found = ok(troupe.storyteller.client.get(url))
    assert [(c["character_name"], c["weakness"], c["named"], c["flaws"]) for c in found] == [
        ("Benedek", "Malkavian weakness", "", ["Paranoia: being watched"]),
        ("Celestine", "Ravnos weakness", "compulsion: Theft", ["Compulsion: theft"]),
    ]
    assert troupe.player.client.get(url).status_code == 403
