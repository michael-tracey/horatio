"""Flaws a later purchase makes moot (MET: VTM p. 236).

A character who gains a power that negates a flaw, or makes it insignificant, must buy
the flaw off at once, going into XP debt (horatio.xp_debt) if they lack the XP; the
next XP they earn pays it off. The book's example is Deep Sleeper with Blind the Sun.

Each such pair is a check with `buy_off = true` in the rule set's checks
(horatio.rules.checks): the flaw is its subject, and it forbids the trait that makes
it moot. Holding both breaks it, so a purchase of the power alone is refused, and a
sheet that already holds both is flagged, as any broken check. The cart offers the
flaw's buy-off with the purchase (its line says which flaws it makes moot), and that
buy-off, alone among purchases, may take the character into debt. A buy-off asked of
the home troupe (horatio.merit_requests) settles the check while it waits; declined,
the flaw is flagged again.
"""

from dataclasses import dataclass

from sqlalchemy.orm import Session

from horatio.models import Character
from horatio.rules.checks import Violation


@dataclass(frozen=True)
class Moot:
    """A flaw on the sheet that another trait it holds makes moot."""

    # The flaw, as (category, name, detail), and the rating it is held at.
    flaw: tuple[str, str, str]
    rating: int
    # The trait that makes it moot, as (category, name).
    by: tuple[str, str]
    # The check's message, with its page.
    message: str


def by_of(violation: Violation) -> tuple[str, str] | None:
    """The trait a buy-off check names as making its flaw moot."""
    held = (violation.check.forbids or {}).get("has")
    if not isinstance(held, dict):
        return None
    return (str(held["category"]), str(held["name"]))


def moots(violations: list[Violation]) -> list[Moot]:
    """The broken buy-off checks among `violations`, as moot flaws."""
    found: list[Moot] = []
    for v in violations:
        by = by_of(v) if v.check.buy_off else None
        if by is None:
            continue
        flaw = v.subject
        found.append(Moot((flaw.category, flaw.name, flaw.detail), flaw.rating or 0, by, v.message))
    return found


def on_sheet(db: Session, character: Character) -> list[Moot]:
    """The flaws the character's sheet holds that another trait on it makes moot, but
    for those whose buy-off is already asked of the home troupe."""
    from horatio import sheets  # imports this module

    return moots(sheets.sheet_violations(db, character))


def made_moot(db: Session, character: Character, key: tuple[str, str, str]) -> Moot | None:
    """Whether the flaw `key` is one the sheet makes moot: then buying it off may go
    into XP debt."""
    return next((m for m in on_sheet(db, character) if m.flaw == key), None)


def into_debt(moot: Moot) -> str:
    """The XP history's word for a buy-off made into debt."""
    return f"bought off as {moot.by[1]} makes it moot, into XP debt"
