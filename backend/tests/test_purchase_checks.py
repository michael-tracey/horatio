"""Three buying rules the books state (issue #1384): luminary powers (Vol. 2 p. 192),
Sabbat ritae against Rituals dots (MET: VTM pp. 438-440, 452), and a flaw a purchase
makes moot, bought off at once, into XP debt if need be (p. 236)."""

import uuid
from collections.abc import Callable
from functools import cache
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio.models import CharacterTrait, TraitCategory, TraitDefinition, XpEntry
from horatio.rules.checks import CheckData, Context, Violation, violations
from horatio.rules.files import DATA_DIR, load_rule_set
from horatio.rules.model import SheetTrait
from tests.api_helpers import Person, Troupe, new_character
from tests.test_api_owed_actions import member_with

pytestmark = pytest.mark.usefixtures("without_bank")


@cache
def vampire_checks() -> list[CheckData]:
    return list(load_rule_set(DATA_DIR / "bns_met_vampire.toml").checks)


def t(category: str, name: str, rating: int | None = 1, *, granted: bool = False) -> SheetTrait:
    return SheetTrait(category, name, rating, 0, "", granted_rating=1 if granted else 0)


def broken(sheet: list[SheetTrait], category: str) -> list[str]:
    """The messages of the checks about `category` the sheet breaks."""
    checks = [c for c in vampire_checks() if c.category == category]
    return [v.message for v in violations(checks, sheet, Context(finished=True))]


# --- luminary powers ----------------------------------------------------------------

LUMINARY = t("luminary_disciplines", "Animalism: Embrace the Beast")
GENERATION_5 = t("backgrounds", "Generation", 5)


def test_a_luminary_power_needs_an_elder_power_of_its_discipline() -> None:
    alone = [GENERATION_5, LUMINARY]
    another = [*alone, t("elder_disciplines", "Auspex: Clairvoyance")]
    its_own = [*alone, t("elder_disciplines", "Animalism: Conquer the Beast")]

    needs = "A luminary power needs at least one elder power of Animalism first."
    assert broken(alone, "luminary_disciplines") == [f"{needs} (Vol. 2, p. 192)"]
    assert broken(another, "luminary_disciplines") == [f"{needs} (Vol. 2, p. 192)"]
    assert broken(its_own, "luminary_disciplines") == []


@pytest.mark.parametrize(
    ("message", "general"),
    [
        ("{name} is a Sabbat merit.", "This is a Sabbat merit."),
        ("Talisman is only for Tremere.", "This is only for Tremere."),
        ("Those are in-clan, and {name} is not one.", "Those are in-clan, and this is not one."),
        ("", "This is not allowed here."),
        ("A Brujah cannot take Talisman.", "A Brujah cannot take Talisman."),
    ],
)
def test_traits_refused_alike_share_a_reason(message: str, general: str) -> None:
    check = CheckData(key="test", category="merits", message=message, page="9")

    assert Violation(check, t("merits", "Talisman")).general == f"{general} (p. 9)"


def test_no_message_shown_without_a_trait_has_a_gap_for_its_discipline() -> None:
    assert not [c.key for c in vampire_checks() if "{discipline}" in c.message]


def test_a_luminary_elder_learns_only_one() -> None:
    sheet = [
        GENERATION_5,
        t("elder_disciplines", "Animalism: Conquer the Beast"),
        LUMINARY,
        t("luminary_disciplines", "Animalism: Supreme Resolve"),
    ]

    assert (
        broken(sheet, "luminary_disciplines")
        == ["A Luminary Elder can learn only one luminary power. (Vol. 2, p. 192)"] * 2
    )
    assert broken(sheet[:3], "luminary_disciplines") == []


# --- Sabbat ritae ------------------------------------------------------------------

SABBAT = t("sect", "Sabbat", None)
TAUGHT = [
    t("sabbat_rituals", name, granted=True) for name in ("Creation Rite", "Vaulderie", "Monomacy")
]
COUNT = (
    "The first dot of Rituals teaches one ritus besides the Creation Rites, the Vaulderie "
    "and the Monomacy, and each dot after it two more. (p. 452)"
)


def ritae(*names: str) -> list[SheetTrait]:
    return [t("sabbat_rituals", n) for n in names]


@pytest.mark.parametrize(
    ("dots", "chosen", "over"),
    [
        (1, 1, False),
        (1, 2, True),
        (2, 3, False),
        (2, 4, True),
        (3, 5, False),
        (3, 6, True),
    ],
)
def test_the_ritae_known_follow_the_rituals_dots(dots: int, chosen: int, over: bool) -> None:
    names = ["Blood Bath", "Blood Feast", "Contrition", "Fire Dance", "Sermons of Caine", "Binding"]
    sheet = [SABBAT, t("backgrounds", "Rituals", dots), *TAUGHT, *ritae(*names[:chosen])]

    assert (COUNT in broken(sheet, "sabbat_rituals")) is over


def test_no_ritae_without_the_rituals_background() -> None:
    assert COUNT in broken([SABBAT, *ritae("Blood Bath")], "sabbat_rituals")


@pytest.mark.parametrize(
    ("ritus", "faction"),
    [
        ("Irad's Wall", "Ultra-Conservative"),
        ("Atra Sacramentum", "Orthodox"),
        ("Tower of Babel", "Loyalist"),
        ("Blessing of St. Blaise", "Order of St. Blaise"),
    ],
)
def test_a_faction_ritus_is_for_its_faction(ritus: str, faction: str) -> None:
    base = [SABBAT, t("backgrounds", "Rituals", 1), *TAUGHT, *ritae(ritus)]
    others = {"Loyalist", "Orthodox", "Ultra-Conservative", "Order of St. Blaise"} - {faction}

    assert broken([*base, t("faction", faction, None)], "sabbat_rituals") == []
    for other in others:
        [message] = broken([*base, t("faction", other, None)], "sabbat_rituals")
        assert "only members of" in message or "only its members" in message
    assert len(broken(base, "sabbat_rituals")) == 1


def test_a_faction_ritus_is_reviewed_once_creation_is_finished() -> None:
    checks = [c for c in vampire_checks() if c.name == "Tower of Babel"]
    sheet = [SABBAT, t("backgrounds", "Rituals", 1), *TAUGHT, *ritae("Tower of Babel")]

    [while_built] = violations(checks, sheet, Context(finished=False))
    [after] = violations(checks, sheet, Context(finished=True))

    assert (while_built.check.strength, after.check.strength) == ("complete", "review")


# --- a flaw made moot -----------------------------------------------------------------


def test_blind_the_sun_makes_deep_sleeper_moot() -> None:
    sleeper = t("flaws", "Deep Sleeper", 2)
    sun = t("techniques", "Blind the Sun")

    [moot] = [v for v in violations(vampire_checks(), [sleeper, sun]) if v.check.buy_off]
    assert moot.subject.name == "Deep Sleeper"
    assert moot.message == (
        "Blind the Sun makes Deep Sleeper moot: buy the flaw off with it, into XP debt if"
        " need be. (p. 236)"
    )
    assert not [v for v in violations(vampire_checks(), [sleeper]) if v.check.buy_off]


def test_a_buy_off_check_names_its_flaw_and_what_makes_it_moot() -> None:
    from horatio.rules.files import load_checks

    rule_set = load_rule_set(DATA_DIR / "bns_met_vampire.toml")
    loose = {
        "category": "flaws",
        "forbids": {"has": {"category": "techniques", "name": "Blind the Sun"}},
        "buy_off": True,
    }

    with pytest.raises(ValueError, match="is a buy-off"):
        load_checks("test", [loose], rule_set.traits, rule_set.categories)


# --- on real sheets -------------------------------------------------------------------


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def put(person: Person, character_id: str, category: str, name: str, rating: int | None) -> Any:
    return person.client.put(
        f"/characters/{character_id}/traits",
        json={"category": category, "name": name, "rating": rating},
    )


def spend(person: Person, character_id: str, *changes: dict[str, Any], dry_run: bool = False):  # noqa: ANN201
    return person.client.post(
        f"/characters/{character_id}/cart", json={"changes": list(changes), "dry_run": dry_run}
    )


def rating(category: str, name: str, to: int) -> dict[str, Any]:
    return {"kind": "set", "category": category, "name": name, "rating": to}


def sheet(person: Person, character_id: str) -> dict[str, Any]:
    response = person.client.get(f"/characters/{character_id}/sheet")
    assert response.status_code == 200, response.text
    return response.json()


def held(person: Person, character_id: str) -> dict[str, int | None]:
    return {t["name"]: t["rating"] for t in sheet(person, character_id)["traits"]}


def give(session: Session, character_id: str, *traits: tuple[str, str, int]) -> None:
    """Put traits on the sheet as if chosen at creation, past what buying them asks."""
    for category, name, at in traits:
        definition = session.scalars(
            select(TraitDefinition)
            .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
            .where(TraitCategory.key == category, TraitDefinition.name == name)
        ).one()
        session.add(
            CharacterTrait(
                character_id=uuid.UUID(character_id),
                trait_definition_id=definition.id,
                rating=at,
                free_rating=at,
            )
        )
    session.flush()


def leave_xp(troupe: Troupe, character_id: str, amount: int) -> None:
    """Leave the character with `amount` XP."""
    now = sheet(troupe.player, character_id)["xp"]["balance"]
    troupe.session.add(
        XpEntry(
            character_id=uuid.UUID(character_id),
            kind="fee",
            amount=amount - now,
            reason="For the test",
            entered_by=uuid.UUID(troupe.custodian.id),
        )
    )
    troupe.session.flush()


def test_the_first_dot_of_rituals_teaches_three_ritae(troupe: Troupe) -> None:
    character_id = new_character(troupe, troupe.player, clan="Lasombra")
    assert put(troupe.player, character_id, "sect", "Sabbat", None).status_code == 200

    assert put(troupe.player, character_id, "backgrounds", "Rituals", 1).status_code == 200

    now = held(troupe.player, character_id)
    assert (now["Creation Rite"], now["Vaulderie"], now["Monomacy"]) == (1, 1, 1)
    # One more of the player's choosing, and no more at one dot.
    assert put(troupe.player, character_id, "sabbat_rituals", "Blood Bath", 1).status_code == 200
    refused = put(troupe.player, character_id, "sabbat_rituals", "Fire Dance", 1)
    assert refused.status_code == 409
    assert refused.json()["detail"] == COUNT


def sleeper_with_temporis(troupe: Troupe) -> str:
    """Agnes, an accepted Ancilla with Deep Sleeper, who could learn Blind the Sun."""
    agnes = member_with(troupe, "Agnes", "Toreador", ("flaws", "Deep Sleeper", 2))
    give(
        troupe.session,
        agnes,
        ("backgrounds", "Generation", 2),
        ("disciplines", "Temporis", 2),
        ("disciplines", "Fortitude", 2),
    )
    return agnes


SUN = rating("techniques", "Blind the Sun", 1)
BUY_OFF = rating("flaws", "Deep Sleeper", 0)


def test_blind_the_sun_alone_is_refused_and_names_the_flaw_to_buy_off(troupe: Troupe) -> None:
    agnes = sleeper_with_temporis(troupe)

    response = spend(troupe.player, agnes, SUN, dry_run=True)

    [line] = response.json()["lines"]
    assert "Blind the Sun makes Deep Sleeper moot" in line["refused"]
    assert [(m["category"], m["name"], m["rating"], m["by"]) for m in line["moots"]] == [
        ("flaws", "Deep Sleeper", 2, "Blind the Sun")
    ]


def test_the_buy_off_goes_with_it_into_debt_when_xp_is_short(troupe: Troupe) -> None:
    agnes = sleeper_with_temporis(troupe)
    [priced] = spend(troupe.player, agnes, SUN, dry_run=True).json()["lines"]
    # Enough for the technique, none for the buy-off.
    leave_xp(troupe, agnes, priced["cost"])

    response = spend(troupe.player, agnes, SUN, BUY_OFF)

    assert response.status_code == 200, response.text
    sun, buy_off = response.json()["lines"]
    assert (sun["refused"], sun["into_debt"], sun["moots"]) == (None, False, [])
    # Twice the flaw's 2 points, asked of the home troupe (p. 236).
    assert (buy_off["refused"], buy_off["cost"], buy_off["into_debt"]) == (None, 4, True)
    assert response.json()["applied"] is True
    xp = sheet(troupe.player, agnes)["xp"]
    assert (xp["balance"], xp["debt"]) == (-4, 4)
    history = troupe.player.client.get(f"/characters/{agnes}/xp").json()
    assert any(
        "bought off as Blind the Sun makes it moot, into XP debt" in e["reason"] for e in history
    )
    # The flaw waits on staff, and nothing on the sheet is against the rules meanwhile.
    assert held(troupe.player, agnes)["Deep Sleeper"] == 2
    assert not [p for p in sheet(troupe.player, agnes)["problems"] if "moot" in p["message"]]


def test_a_buy_off_without_the_power_still_needs_the_xp(troupe: Troupe) -> None:
    agnes = sleeper_with_temporis(troupe)
    leave_xp(troupe, agnes, 1)

    [line] = spend(troupe.player, agnes, BUY_OFF, dry_run=True).json()["lines"]

    assert line["refused"] == "That costs 4 XP, and the character has 1."


def test_a_sheet_holding_both_is_flagged_until_the_flaw_is_bought_off(
    troupe: Troupe,
) -> None:
    agnes = sleeper_with_temporis(troupe)
    give(troupe.session, agnes, ("techniques", "Blind the Sun", 1))
    leave_xp(troupe, agnes, 0)

    problems = sheet(troupe.player, agnes)["problems"]
    assert any("Blind the Sun makes Deep Sleeper moot" in p["message"] for p in problems)

    [line] = spend(troupe.player, agnes, BUY_OFF).json()["lines"]
    assert (line["refused"], line["into_debt"]) == (None, True)
    problems = sheet(troupe.player, agnes)["problems"]
    assert not any("moot" in p["message"] for p in problems)


def test_before_acceptance_the_buy_off_is_made_at_once_into_debt(troupe: Troupe) -> None:
    agnes = new_character(troupe, troupe.player, clan="Toreador")
    assert put(troupe.player, agnes, "flaws", "Deep Sleeper", 2).status_code == 200
    give(
        troupe.session,
        agnes,
        ("backgrounds", "Generation", 2),
        ("disciplines", "Temporis", 2),
        ("disciplines", "Fortitude", 2),
    )
    [priced] = spend(troupe.player, agnes, SUN, dry_run=True).json()["lines"]
    leave_xp(troupe, agnes, priced["cost"])

    response = spend(troupe.player, agnes, SUN, BUY_OFF)

    assert response.json()["applied"] is True, response.text
    _, buy_off = response.json()["lines"]
    assert buy_off["into_debt"] is True
    assert "Deep Sleeper" not in held(troupe.player, agnes)
    assert sheet(troupe.player, agnes)["xp"]["debt"] == buy_off["cost"]
