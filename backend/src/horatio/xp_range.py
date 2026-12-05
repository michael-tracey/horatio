"""A troupe's XP floor and ceiling, and a character's XP against them (issue #74).

The ceiling is the most XP a character in the troupe could have been given by
now: the troupe's starting XP, every game's XP and every downtime's XP for
completing it. The floor is the same without the downtimes. Both are kept as a
list of changes (`XpRangeEntry`) added when staff award a game's XP or close a
downtime cycle, and staff can set either figure by hand for a chronicle that
began before Horatio.

A character built for a troupe starts at its floor, or with the troupe's New
Character Incentive on (MET: VTM p. 349), at its starting XP and a quarter of the XP a
character could have earned there by now (the ceiling less the starting XP). One built
in its player's vault starts at the rule set's starting XP, and its player may add XP
to it themselves (self-entered). While it is being built, changing the troupe it is
built for changes its starting XP to match (horatio.sheets.restart_character, #1255).
When a character asks to make a troupe its home, its XP is set against that troupe's
figures: below the floor it is offered a top-up, above the ceiling staff are shown
how far, and staff accept or remove any self-entered XP. One built for the troupe at
its New Character Incentive isn't topped up: the troupe starts new characters there,
not at the floor (#1254). Each thing done is its own XP entry, never an edit to an
earlier one.

XP awarded to a troupe's characters at once (horatio.api.xp_awards) is capped at the
ceiling (issue #1236): no character's award takes it past it, and the entry says what
was held back. Catch-up XP (horatio.catch_up_xp, #1235) is measured against the same
ceiling, and stops short of it by the troupe's gap.

"XP given" is what the comparison counts: awards, self-entered XP, corrections
and caps. XP a flaw pays back is traded for the flaw, not given, and is left out.
"""

import uuid
from collections.abc import Sequence
from dataclasses import asdict, dataclass
from typing import Any, Literal

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from horatio import audit
from horatio.models import (
    Character,
    DowntimeCycle,
    SheetVersion,
    Troupe,
    User,
    XpEntry,
    XpRangeEntry,
)

# Entries that change what a character has been given, rather than spend it.
GIVEN = ("award", "self_entered", "correction", "cap")
# Entries that spend XP, or that a flaw gave XP by: a purchase, or a line of creation. A
# correction to one (a diablerie taking back a flaw's XP) is spending, not giving, as in
# horatio.sheets.earned_and_spent (#1279).
SPENDING = ("purchase", "creation")


@dataclass
class Figures:
    starting: int
    floor: int
    ceiling: int
    # How many games and downtime cycles added to them, and how much XP in all.
    games: int
    game_xp: int
    downtimes: int
    downtime_xp: int
    # What setting them by hand added (or took away).
    set_floor: int
    set_ceiling: int


def figures(db: Session, troupe: Troupe) -> Figures:
    return figures_of(db, [troupe])[troupe.id]


def figures_of(db: Session, troupes: Sequence[Troupe]) -> dict[uuid.UUID, Figures]:
    """Each troupe's figures, asked of the database once."""
    totals: dict[uuid.UUID, dict[str, tuple[int, int, int]]] = {t.id: {} for t in troupes}
    for troupe_id, kind, count, floor, ceiling in db.execute(
        select(
            XpRangeEntry.troupe_id,
            XpRangeEntry.kind,
            func.count(),
            func.sum(XpRangeEntry.floor_change),
            func.sum(XpRangeEntry.ceiling_change),
        )
        .where(XpRangeEntry.troupe_id.in_([t.id for t in troupes]))
        .group_by(XpRangeEntry.troupe_id, XpRangeEntry.kind)
    ):
        totals[troupe_id][kind] = (count, floor or 0, ceiling or 0)
    return {t.id: summed(t, totals[t.id]) for t in troupes}


def summed(troupe: Troupe, totals: dict[str, tuple[int, int, int]]) -> Figures:
    games, game_floor, _ = totals.get("game", (0, 0, 0))
    downtimes, _, downtime_ceiling = totals.get("downtime", (0, 0, 0))
    _, set_floor, set_ceiling = totals.get("set", (0, 0, 0))
    floor = troupe.starting_xp + sum(f for _, f, _ in totals.values())
    ceiling = troupe.starting_xp + sum(c for _, _, c in totals.values())
    return Figures(
        starting=troupe.starting_xp,
        floor=floor,
        ceiling=ceiling,
        games=games,
        game_xp=game_floor,
        downtimes=downtimes,
        downtime_xp=downtime_ceiling,
        set_floor=set_floor,
        set_ceiling=set_ceiling,
    )


# The New Character Incentive's share of the XP a character could have earned in the
# chronicle (MET: VTM p. 349): a quarter.
INCENTIVE_SHARE = 4


@dataclass(frozen=True)
class Incentive:
    """The New Character Incentive in figures: the starting XP, the most XP a character
    could have earned here (the ceiling less the starting XP), and a quarter of it,
    rounded down."""

    base: int
    earned: int
    bonus: int

    @property
    def total(self) -> int:
        return self.base + self.bonus


def incentive(found: Figures) -> Incentive:
    earned = max(0, found.ceiling - found.starting)
    return Incentive(base=found.starting, earned=earned, bonus=earned // INCENTIVE_SHARE)


def new_character_xp(troupe: Troupe, found: Figures) -> int:
    """What a new character built for the troupe starts with: its XP floor, or with the
    New Character Incentive on, its starting XP and a quarter of the XP a character
    could have earned here (p. 349)."""
    return incentive(found).total if troupe.new_character_incentive else found.floor


# How a new character's starting XP entries' reasons start (horatio.sheets.start_character).
STARTING = "Starting experience"


def incentive_source(troupe: Troupe) -> str:
    return f"{troupe.name}'s New Character Incentive"


def starting_source(troupe: Troupe) -> str:
    """Where the starting XP of a character built for the troupe comes from, in words,
    for its XP entry's reason."""
    if troupe.new_character_incentive:
        return incentive_source(troupe)
    return f"{troupe.name}'s XP floor"


def started_at_incentive(db: Session, character: Character, troupe: Troupe) -> bool:
    """Whether the character was built for the troupe at its New Character Incentive,
    has never had a home, and the troupe still starts new characters at the Incentive.
    The character keeps which troupe's Incentive it started at (incentive_troupe_id,
    #1263), so renaming the troupe changes nothing."""
    if (
        not troupe.new_character_incentive
        or character.building_troupe_id != troupe.id
        or character.incentive_troupe_id != troupe.id
        or character.home_troupe_id is not None
    ):
        return False
    accepted = select(SheetVersion.id).where(SheetVersion.character_id == character.id).limit(1)
    return db.scalar(accepted) is None


def entries(db: Session, troupe: Troupe) -> list[XpRangeEntry]:
    return list(
        db.scalars(
            select(XpRangeEntry)
            .where(XpRangeEntry.troupe_id == troupe.id)
            .order_by(XpRangeEntry.id)
        )
    )


def add_game(db: Session, staff: User, troupe: Troupe, amount: int, reason: str) -> None:
    """A game's XP raises the floor and the ceiling alike."""
    if amount <= 0:
        return
    db.add(
        XpRangeEntry(
            troupe_id=troupe.id,
            kind="game",
            floor_change=amount,
            ceiling_change=amount,
            reason=reason,
            entered_by=staff.id,
        )
    )
    audit.record(db, staff, "troupe.xp_range_game", troupe_id=troupe.id, amount=amount)


def add_downtime(db: Session, staff: User, cycle: DowntimeCycle) -> None:
    """A downtime's XP for completing it raises only the ceiling: not every
    character completes every downtime."""
    if cycle.completion_xp <= 0:
        return
    db.add(
        XpRangeEntry(
            troupe_id=cycle.troupe_id,
            kind="downtime",
            floor_change=0,
            ceiling_change=cycle.completion_xp,
            reason=f"Downtime: {cycle.name}",
            entered_by=staff.id,
            cycle_id=cycle.id,
        )
    )
    audit.record(
        db, staff, "troupe.xp_range_downtime", troupe_id=cycle.troupe_id, amount=cycle.completion_xp
    )


def set_by_hand(
    db: Session,
    staff: User,
    troupe: Troupe,
    floor: int | None,
    ceiling: int | None,
    reason: str,
) -> None:
    """Set either figure, for a chronicle that began before Horatio: an entry
    for the difference, so what games and downtimes added stays in the record."""
    now = figures(db, troupe)
    new_floor = now.floor if floor is None else floor
    new_ceiling = now.ceiling if ceiling is None else ceiling
    if new_floor > new_ceiling:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "The floor cannot be above the ceiling."
        )
    if new_floor == now.floor and new_ceiling == now.ceiling:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "The floor and ceiling are already those."
        )
    db.add(
        XpRangeEntry(
            troupe_id=troupe.id,
            kind="set",
            floor_change=new_floor - now.floor,
            ceiling_change=new_ceiling - now.ceiling,
            reason=reason,
            entered_by=staff.id,
        )
    )
    audit.record(
        db,
        staff,
        "troupe.xp_range_set",
        troupe_id=troupe.id,
        floor=new_floor,
        ceiling=new_ceiling,
        reason=reason,
    )


# --- a character's XP ---------------------------------------------------------------------


def self_entered_entries(db: Session, character: Character) -> list[tuple[XpEntry, int]]:
    """Each self-entered entry, with what it gives now after corrections."""
    corrections = {
        corrects: amount
        for corrects, amount in db.execute(
            select(XpEntry.corrects_id, func.sum(XpEntry.amount))
            .where(XpEntry.character_id == character.id, XpEntry.kind == "correction")
            .group_by(XpEntry.corrects_id)
        )
    }
    found = db.scalars(
        select(XpEntry)
        .where(XpEntry.character_id == character.id, XpEntry.kind == "self_entered")
        .order_by(XpEntry.id)
    )
    return [(e, e.amount + (corrections.get(e.id) or 0)) for e in found]


def given_xp(db: Session, character: Character) -> int:
    """The XP the character has been given. A correction to a purchase or a line of
    creation takes back XP a flaw paid (a diablerie removing one does), which was never
    given, so it is left out (SPENDING)."""
    return given_of(db, [character.id])[character.id]


def given_of(db: Session, character_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, int]:
    """`given_xp` for each character, asked of the database once."""
    if not character_ids:
        return {}
    spending = select(XpEntry.id).where(XpEntry.kind.in_(SPENDING))
    found = {
        character_id: int(total or 0)
        for character_id, total in db.execute(
            select(XpEntry.character_id, func.sum(XpEntry.amount))
            .where(
                XpEntry.character_id.in_(character_ids),
                XpEntry.kind.in_(GIVEN),
                XpEntry.corrects_id.is_(None) | XpEntry.corrects_id.not_in(spending),
            )
            .group_by(XpEntry.character_id)
        )
    }
    return {i: found.get(i, 0) for i in character_ids}


# --- an award against the ceiling (issue #1236) --------------------------------------------


def hold_awards(db: Session, troupe: Troupe) -> None:
    """Hold the troupe's row until the commit, so two awards to its characters at once
    (Award XP, a game's XP) are capped one after the other (#1280). Each read XP given
    and this month's earned XP before the other was saved, so both could pass the
    ceiling or the monthly cap. FOR NO KEY UPDATE, so rows that only name the troupe
    are still added meanwhile."""
    db.execute(select(Troupe.id).where(Troupe.id == troupe.id).with_for_update(key_share=True))


def award_ceiling(db: Session, troupe: Troupe, game_xp: int = 0) -> int | None:
    """The ceiling an award to the troupe's characters is capped at: the troupe's, raised
    first by any game XP the same award adds to it. None when nothing has ever added to
    the troupe's floor and ceiling or set them, such as a chronicle that began before
    Horatio with nothing set: its ceiling would be only the starting XP, so nothing is
    capped."""
    started = db.scalar(select(XpRangeEntry.id).where(XpRangeEntry.troupe_id == troupe.id).limit(1))
    if started is None:
        return None
    return figures(db, troupe).ceiling + max(0, game_xp)


@dataclass(frozen=True)
class Capped:
    """One character's award held to the ceiling: what was asked, and what it gets."""

    asked: int
    amount: int

    @property
    def held_back(self) -> int:
        return self.asked - self.amount


def cap_award(given: int, asked: int, ceiling: int | None) -> Capped:
    """An award never takes a character past the ceiling, and one already at or above
    it gets nothing. With no ceiling (None), all of it."""
    if ceiling is None:
        return Capped(asked=asked, amount=asked)
    return Capped(asked=asked, amount=min(asked, max(0, ceiling - given)))


def capped_reason(reason: str, capped: Capped, ceiling: int | None) -> str:
    """The award entry's reason: the note staff gave, and what the ceiling held back, as
    the monthly cap's does (horatio.game_xp)."""
    if not capped.held_back or ceiling is None:
        return reason
    return f"{reason}: {held_text(capped.held_back, ceiling)}"


def held_text(held_back: int, ceiling: int) -> str:
    """What the ceiling held back, in words: "3 held back by the XP ceiling of 120"."""
    return f"{held_back} held back by the XP ceiling of {ceiling}"


def add_self_entered(
    db: Session, player: User, character: Character, amount: int, reason: str
) -> XpEntry:
    """XP a player gives their own character while it has no home troupe. The
    troupe it asks to join sees it apart, and accepts or removes it."""
    if character.kind != "pc":
        raise HTTPException(status.HTTP_409_CONFLICT, "Only a player character gets XP this way.")
    if character.home_troupe_id is not None:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "The character has a home troupe; its storytellers award its XP.",
        )
    entry = XpEntry(
        character_id=character.id,
        kind="self_entered",
        amount=amount,
        reason=reason,
        entered_by=player.id,
    )
    db.add(entry)
    db.flush()
    audit.record(
        db, player, "xp.self_entered", character_id=character.id, amount=amount, reason=reason
    )
    return entry


@dataclass
class Review:
    """A character's XP against a troupe's floor and ceiling, and, once decided,
    what was done about it."""

    given: int
    # The part of `given` its player entered themselves.
    self_entered: int
    floor: int
    ceiling: int
    # The player's choice: top up to the floor if below it.
    top_up_asked: bool
    # Built for the troupe at its New Character Incentive: not topped up to the floor.
    incentive: bool = False
    # Once decided:
    self_entered_removed: int | None = None
    topped_up: int | None = None
    above_ceiling_removed: int | None = None
    extra: int | None = None

    def as_record(self) -> dict[str, Any]:
        return asdict(self)


def review(db: Session, character: Character, troupe: Troupe, top_up_asked: bool) -> Review:
    now = figures(db, troupe)
    return Review(
        given=given_xp(db, character),
        self_entered=sum(gives for _, gives in self_entered_entries(db, character)),
        floor=now.floor,
        ceiling=now.ceiling,
        top_up_asked=top_up_asked,
        incentive=started_at_incentive(db, character, troupe),
    )


@dataclass
class Decision:
    """What staff decide about the character's XP as it joins."""

    self_entered: Literal["keep", "remove"] = "keep"
    # None goes with the player's choice.
    top_up: bool | None = None
    above_ceiling: Literal["keep", "remove"] = "keep"
    # More XP for this character beyond the floor, such as for a returning player.
    extra: int = 0
    extra_reason: str = ""


@dataclass
class Plan:
    self_entered_removed: int = 0
    topped_up: int = 0
    above_ceiling_removed: int = 0
    extra: int = 0

    @property
    def delta(self) -> int:
        return self.topped_up + self.extra - self.self_entered_removed - self.above_ceiling_removed


def plan(found: Review, decision: Decision) -> Plan:
    """Removing self-entered XP comes first, so the floor and ceiling are measured
    against what the character keeps. One that started at the troupe's New Character
    Incentive isn't topped up, whatever is asked: that would undo the Incentive."""
    removed = found.self_entered if decision.self_entered == "remove" else 0
    given = found.given - removed
    top_up = found.top_up_asked if decision.top_up is None else decision.top_up
    top_up = top_up and not found.incentive
    return Plan(
        self_entered_removed=removed,
        topped_up=found.floor - given if top_up and given < found.floor else 0,
        above_ceiling_removed=given - found.ceiling
        if decision.above_ceiling == "remove" and given > found.ceiling
        else 0,
        extra=decision.extra,
    )


def remove_self_entered(db: Session, staff: User, character: Character, troupe: Troupe) -> None:
    """A correction for each self-entered entry, bringing it to nothing. One imported
    from a file can be below nothing (XP taken away there, horatio.character_backup)."""
    for entry, gives in self_entered_entries(db, character):
        if gives == 0:
            continue
        db.add(
            XpEntry(
                character_id=character.id,
                kind="correction",
                amount=-gives,
                reason=f"Self-entered XP not accepted by {troupe.name}",
                entered_by=staff.id,
                corrects_id=entry.id,
            )
        )
    db.flush()


def remove_above_ceiling(
    db: Session, staff: User, character: Character, troupe: Troupe, amount: int, ceiling: int
) -> None:
    if amount <= 0:
        return
    db.add(
        XpEntry(
            character_id=character.id,
            kind="cap",
            amount=-amount,
            reason=f"XP above {troupe.name}'s ceiling of {ceiling}",
            entered_by=staff.id,
        )
    )
    db.flush()


def top_up(
    db: Session, staff: User, character: Character, troupe: Troupe, amount: int, floor: int
) -> None:
    if amount <= 0:
        return
    db.add(
        XpEntry(
            character_id=character.id,
            kind="award",
            amount=amount,
            reason=f"Top-up to {troupe.name}'s XP floor of {floor}",
            entered_by=staff.id,
        )
    )
    db.flush()


def give_extra(
    db: Session, staff: User, character: Character, troupe: Troupe, amount: int, reason: str
) -> None:
    if amount <= 0:
        return
    db.add(
        XpEntry(
            character_id=character.id,
            kind="award",
            amount=amount,
            reason=f"Extra XP on joining {troupe.name}" + (f": {reason}" if reason else ""),
            entered_by=staff.id,
        )
    )
    db.flush()
