"""What a character's flaws do at a game, beyond changing a pool (issue #1617).

The rules data says it, in a flaw's `in_play` (the traits file's header lists the
shapes), so nothing here names a flaw. Horatio counts what the Play View works out
itself: the cost of a power (horatio.reference.cost), the extra Blood to heal with a
power, the damage a flaw does the character, and what a Willpower retest costs. What
only the table can judge, such as whether an attack is magic, is said where it matters
and stops nothing.

The damage is a tap of its own that the Play View makes with the tap that caused it, so
it is in the game's log and goes with the same Undo. So is a Beast trait a flaw gives as
the character feeds. One it starts each evening with is no tap: it is where the game
starts, kept with the game as the night begins (horatio.play.limits).
"""

from collections.abc import Callable, Iterable, Sequence
from typing import Any, Literal

from pydantic import BaseModel

from horatio.rules.model import RuleSetData
from horatio.sheets import SheetRow

# How many others the Vinculum that frees a flaw is with (Tenuous Loyalty, core p. 454).
VINCULA = 3


class FlawHurt(BaseModel):
    """Damage a flaw does the character as Blood is spent or Beast traits are gained."""

    name: str
    page: str | None
    on: Literal["blood", "beast"]
    damage: Literal["normal", "aggravated"]
    # For each point (Blood Rot), not once however many (Bestial Instinct).
    each: bool = False
    note: str


class FlawHealing(BaseModel):
    """More Blood for each point the character heals of its own damage with Blood."""

    name: str
    page: str | None
    blood: int


class FlawRetest(BaseModel):
    """A retest a flaw takes away, or makes dearer."""

    name: str
    page: str | None
    by: Literal["archetype", "willpower", "any"]
    # Only when resisting, against what `note` says.
    defending: bool = False
    # What the first Willpower retest of a game costs, if not the usual 1.
    first_willpower: int | None = None
    # A Vinculum could free the character of it, and Horatio has none to go by: the
    # player says.
    unsure: bool = False
    note: str


class FlawReminder(BaseModel):
    """What a flaw does that only the table can judge, said beside a tracker."""

    name: str
    page: str | None
    at: Literal["blood", "willpower", "health"]
    # Only while so hurt; always for None.
    when: Literal["incapacitated"] | None = None
    note: str


class FlawBeast(BaseModel):
    """Beast traits a flaw gives: as each evening starts, and each time it feeds."""

    name: str
    page: str | None
    start: int = 0
    feeding: int = 0
    note: str


class FlawsInPlay(BaseModel):
    hurts: list[FlawHurt] = []
    healing: list[FlawHealing] = []
    retests: list[FlawRetest] = []
    reminders: list[FlawReminder] = []
    beast: list[FlawBeast] = []


def beast_given(
    rows: Iterable[SheetRow], for_now: Iterable[str], rule_set: RuleSetData
) -> list[FlawBeast]:
    """The Beast traits the character's flaws give, those of its sheet and those a lasting
    condition gives `for_now` (horatio.lasting_conditions.flaws_on), each once."""
    held = [r.definition.name for r in rows if r.category.key == "flaws" and r.trait.rating != 0]
    return [
        FlawBeast(name=name, page=rule_set.traits["flaws", name].page_reference, **spec)
        for name in dict.fromkeys([*held, *for_now])
        if (spec := (rule_set.trait_properties("flaws", name).get("in_play") or {}).get("beast"))
    ]


def in_play(
    rows: Sequence[SheetRow],
    rule_set: RuleSetData,
    vincula: Callable[[int], int | None],
    for_now: Iterable[str] = (),
) -> FlawsInPlay:
    """What the sheet's flaws do at a game. `vincula` counts those the character feels
    a Vinculum of a rating or more toward, or gives None where nobody keeps count. Of the
    flaws a condition gives `for_now`, only their Beast traits are counted."""
    found = FlawsInPlay(beast=beast_given(rows, for_now, rule_set))
    seen: set[str] = set()
    for row in rows:
        name = row.definition.name
        if row.category.key != "flaws" or name in seen:
            continue
        seen.add(name)
        spec: dict[str, Any] = rule_set.trait_properties("flaws", name).get("in_play") or {}
        about: dict[str, Any] = {"name": name, "page": row.definition.page_reference}
        if "hurts" in spec:
            found.hurts.append(FlawHurt(**about, **spec["hurts"]))
        if "healing" in spec:
            found.healing.append(FlawHealing(**about, blood=spec["healing"]))
        if "retest" in spec:
            retest = dict(spec["retest"])
            rating = retest.pop("unless_vinculum", None)
            count = vincula(rating) if rating is not None else 0
            if count is None or count < VINCULA:
                found.retests.append(FlawRetest(**about, **retest, unsure=count is None))
        found.reminders += [FlawReminder(**about, **r) for r in spec.get("reminders", [])]
    return found
