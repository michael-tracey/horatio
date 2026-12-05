"""Catch-up XP (issue #1235): extra XP for a character well below the troupe's XP ceiling.

A troupe may switch it on, off by default. A character more than the troupe's gap (X)
below its XP ceiling (horatio.xp_range) then gets extra XP with each award, until it is
within X: a set amount more ("plus"), or as much again as the award gave ("double"), as
the troupe picks. The extra never takes a character closer than X to the ceiling: it
stops at the gap.

It comes with three awards: a game's XP at check-in (horatio.api.checkin), the award to
the whole troupe at once (horatio.api.xp_awards) and a downtime's XP for completing it
(horatio.downtimes). Never with a correction or self-entered XP. Each award's ceiling is
the one it is capped at (`xp_range.award_ceiling`): raised first by the game XP the same
award adds, and None for a troupe that has never had a floor and ceiling, which gives no
catch-up. The extra is worked out after the award's own caps (the monthly cap, the
ceiling), from what the character actually gets, so the ceiling's cap still holds.

The extra is its own award entry, "Catch-up XP: " and the award's reason, next to the
award it came with, so players see why and staff can correct it like any award. It is
given, so the ceiling and the gap count it, but not earned in play: like the top-up on
joining, it is left out of the XP a game XP chart's bands and the monthly cap count
(horatio.checkin.NOT_EARNED).
"""

from typing import Literal, cast

from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from horatio import audit, xp_range
from horatio.models import Character, Troupe, User, XpEntry

Extra = Literal["plus", "double"]

# How each catch-up entry's reason starts, and how horatio.checkin.NOT_EARNED knows it.
REASON = "Catch-up XP: "


class CatchUp(BaseModel):
    """A troupe's catch-up XP, as its Troupe columns keep it. The defaults are a new
    troupe's: off."""

    on: bool = False
    # How far below the ceiling a character must be to catch up.
    gap: int = Field(default=30, ge=1, le=10_000)
    # "plus": `plus` XP more with each award; "double": as much again as the award.
    extra: Extra = "plus"
    plus: int = Field(default=2, ge=1, le=100)


def setting(troupe: Troupe) -> CatchUp:
    return CatchUp(
        on=troupe.catch_up_xp,
        gap=troupe.catch_up_gap,
        extra=cast(Extra, troupe.catch_up_extra),
        plus=troupe.catch_up_plus,
    )


def text(found: CatchUp) -> str:
    """The setting in a sentence, for the troupe log and settings export: "2 XP more
    with each award for a character more than 30 XP below the ceiling"."""
    if not found.on:
        return "Off"
    extra = f"{found.plus} XP more" if found.extra == "plus" else "Double XP"
    return f"{extra} with each award for a character more than {found.gap} XP below the ceiling"


def extra(found: CatchUp, given: int, award: int, ceiling: int | None) -> int:
    """The catch-up XP for one award: `given` is the XP the character had been given
    before it, and `award` what the award gives it, after any cap. Nothing when it is
    off, with no ceiling or nothing awarded, or when the award leaves the character
    within the gap; else the plus or the award again, stopping at the gap."""
    if not found.on or ceiling is None or award <= 0:
        return 0
    room = ceiling - found.gap - (given + award)
    if room <= 0:
        return 0
    return min(found.plus if found.extra == "plus" else award, room)


def reason(award_reason: str) -> str:
    return (REASON + award_reason)[:500]


def give(
    db: Session, by: User, character: Character, amount: int, award_reason: str
) -> XpEntry | None:
    """The catch-up entry, next to the award it came with: `by` made that award, or for
    a downtime's XP, submitted it."""
    if amount <= 0:
        return None
    entry = XpEntry(
        character_id=character.id,
        kind="award",
        amount=amount,
        reason=reason(award_reason),
        entered_by=by.id,
    )
    db.add(entry)
    db.flush()
    audit.record(
        db,
        by,
        "xp.catch_up",
        troupe_id=character.home_troupe_id,
        character_id=character.id,
        amount=amount,
        award=award_reason,
    )
    return entry


def set_setting(db: Session, staff: User, troupe: Troupe, chosen: CatchUp) -> None:
    if chosen == setting(troupe):
        return
    troupe.catch_up_xp = chosen.on
    troupe.catch_up_gap = chosen.gap
    troupe.catch_up_extra = chosen.extra
    troupe.catch_up_plus = chosen.plus
    db.flush()
    audit.record(db, staff, "troupe.xp_catch_up", troupe_id=troupe.id, setting=text(chosen))


class CatchingUp(BaseModel):
    """A character catching up: the XP it has been given, its home troupe's ceiling and
    the troupe's setting."""

    given: int
    ceiling: int
    setting: CatchUp


def catching_up(db: Session, character: Character) -> CatchingUp | None:
    """Whether the character is catching up now: a player character whose home troupe
    gives catch-up XP, more than the gap below its ceiling."""
    if character.kind != "pc" or character.home_troupe_id is None:
        return None
    troupe = db.get_one(Troupe, character.home_troupe_id)
    if not troupe.catch_up_xp:
        return None
    ceiling = xp_range.award_ceiling(db, troupe)
    if ceiling is None:
        return None
    given = xp_range.given_xp(db, character)
    found = setting(troupe)
    if ceiling - given <= found.gap:
        return None
    return CatchingUp(given=given, ceiling=ceiling, setting=found)
