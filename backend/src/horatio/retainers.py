"""Retainers (core book p. 104): the people who serve a character.

The Retainers background is bought once for each Retainer, each with its own
name (the trait's detail) and up to 5 dots, priced on its own (horatio.sheets).
Each one bought is listed here, with what the sheet does not hold: who they
are, whether they are lost, and the NPC staff linked to them, kept in a row of
the same name. One held without a name, from before Retainers were bought one
by one, is listed until it is named, with nothing kept for it.

Retainers a merit gives are listed too, with their own dots, and are not part
of the background. Where the rules say what a merit gives (a `retainer` grant,
horatio.rules.grants: Ardent Companion's ghouled animal at 7), it is listed as
soon as the merit is held, at the grant's dots, before anything is kept for it;
the player names it, and its dots, kind and whether it is a ghoul are the
grant's. One added by hand from a merit with no such grant keeps the dots given.

A row of the background's that no Retainer bought is named for (listed before
they were bought one by one) stays listed with its own dots until it is removed;
no new one can be added. A lost Retainer stays listed (the book takes its dots
away for one game or two weeks for each dot, whichever is longer, which `Return`
works out from the home troupe's schedule). Its days, the day it was lost, the day
each game ends and today, are on the home troupe's clock (horatio.troupe_zones,
#1226); a day the player types stays as typed. Staff alone link a Retainer to an NPC.

A Retainer can be an animal, built as a Stock NPC, which picks benefits costing up to
its dots (Vol. II Issue 1 pp. 113–115, horatio.rules.animal_benefits, #1383). Once
its dots fall below what its benefits cost, those picked first that fit stay in
effect, and saving it asks the player to choose which go. Species Alpha's followers
lost come back one a month (`followers`).
"""

import calendar
import dataclasses
import uuid
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, auto_bonds, request_cache, troupe_zones
from horatio.models import AuditEvent, Character, Retainer, ScheduledGame, Troupe, User
from horatio.permissions import (
    TroupeAction,
    acting_as_custodian,
    can_edit_character,
    can_view_character,
    may,
    troupe_role,
)
from horatio.rules import animal_benefits
from horatio.rules.checks import matches
from horatio.rules.grants import holds_source
from horatio.rules.splats import vampire_in_clan_disciplines
from horatio.sheets import rules_for, sheet_rows

BACKGROUND = ("backgrounds", "Retainers")
# In the log: a bought one's new name (horatio.sheets.rename_detail), and one removed.
RENAMED = "sheet.detail"
REMOVED = "retainer.removed"
# A ghoul Retainer's potent Blood, spent 1 a round to heal or use disciplines (p. 105).
GHOUL_BLOOD = 5
# Each specialty adds 5 to its pool (p. 105).
SPECIALTY_BONUS = 5
# Each Retainer of the background has up to 5 dots (p. 104); a merit's can be higher.
MAX_DOTS = 5
MAX_MERIT_DOTS = 10
MAX_LISTED = 30


@dataclass
class Draft:
    """One Retainer as it is to be saved."""

    id: uuid.UUID | None
    name: str
    dots: int
    description: str
    from_merit: str
    lost: str | None
    lost_on: date | None
    npc_id: uuid.UUID | None
    ghoul: bool = False
    specialties: list[str] = field(default_factory=list[str])
    discipline: str = ""
    # An animal (issue #854: Beast's Vigor's animal ghoul Retainers).
    animal: bool = False
    # An animal's benefits, by name, in the order picked (#1383).
    benefits: list[str] = field(default_factory=list[str])


# A lost Retainer's dots are out of reach for one game or two weeks for each dot
# bought for it, whichever is longer (p. 104).
WEEKS_A_DOT = 2


@dataclass(frozen=True)
class Return:
    """When a lost Retainer's dots come back: not before `earliest` (two weeks a
    dot from the day it was lost), and not until `games` games have gone by
    (one a dot). `on` is the day they do, once the troupe's schedule has that
    many games after the loss; None until it has."""

    earliest: date
    games: int
    on: date | None

    def away(self, today: date) -> bool:
        return self.on is None or today < self.on


def returns(lost_on: date, dots: int, games: Sequence[date]) -> Return:
    """`games`: the day each of the troupe's scheduled games ends, in order."""
    earliest = lost_on + timedelta(weeks=WEEKS_A_DOT * dots)
    after = sorted(g for g in games if g > lost_on)
    if dots > len(after):
        return Return(earliest, dots, None)
    # Back the day after the last game missed ends, or at the two weeks a dot.
    return Return(earliest, dots, max(earliest, after[dots - 1] + timedelta(days=1)))


def today(db: Session, character: Character, at: datetime | None = None) -> date:
    """Today, or the day `at` falls on, on the clock of the character's home troupe
    (an NPC's own)."""
    return troupe_zones.rule_day(troupe_zones.home_of(db, character), at)


def schedule(db: Session, character: Character) -> list[date]:
    """The day each game of the character's home troupe (an NPC's own) ends, on its
    clock."""
    troupe = troupe_zones.home_of(db, character)
    if troupe is None:
        return []
    return [
        troupe_zones.rule_day(troupe, ends)
        for ends in db.scalars(
            select(ScheduledGame.ends_at)
            .where(ScheduledGame.troupe_id == troupe.id)
            .order_by(ScheduledGame.ends_at)
        )
    ]


def tracker(listed: "Listed") -> str:
    """What a Retainer's taps on the Play View are kept under: "retainer:Bocephus"
    for one bought, by its row for one from a merit or listed before, and by its
    merit for one a merit gives with nothing kept for it yet."""
    if listed.row is None and listed.given is not None:
        return _by_merit(listed)
    if listed.bought or listed.row is None:
        return f"retainer:{listed.name}"
    return f"retainer:{listed.row.id}"


@dataclass(frozen=True)
class Former:
    """Trackers no Retainer has now, which taps made earlier in a night, or on a phone
    that hadn't heard, are still kept under (#1585, #1592)."""

    # By the tracker it was, the one it is now.
    now: Mapping[str, str]
    # By the tracker it was, the name of one removed.
    names: Mapping[str, str]


def former(db: Session, character: Character, listed: Sequence["Listed"]) -> Former:
    """What each listed was tapped under before: a bought one's old name, or none; and
    for a merit's, before it had a row, which naming it or neglect makes, and any row
    since removed, as the merit gives it still. A tracker in use now is never old."""
    in_use = {tracker(e) for e in listed}
    moved: dict[str, str] = {}
    names: dict[str, str] = {}
    for action, data in _log(db, character):
        if action == RENAMED:
            before = "" if data["before"] == "none" else data["before"]
            moved[f"retainer:{before}"] = f"retainer:{data['detail']}"
        elif "row" in data:  # not kept in the log before #1592
            gone = f"retainer:{data['row']}"
            names[gone] = data["name"]
            from_it = [e for e in listed if e.given and e.given.merit == data["from_merit"]]
            if from_it:
                # Of several, the latest: the one with no row now, or saved since.
                moved[gone] = tracker(max(from_it, key=lambda e: e.number))
    for e in listed:
        if e.row is not None and e.from_merit:
            moved[_by_merit(e)] = tracker(e)
    now: dict[str, str] = {}
    for old in moved.keys() - in_use:
        found, seen = old, {old}
        while found not in in_use and moved.get(found, found) not in seen:
            found = moved[found]
            seen.add(found)
        if found in in_use:
            now[old] = found
    return Former(now, names)


def _log(db: Session, character: Character) -> tuple[tuple[str, dict[str, Any]], ...]:
    """The character's Retainers renamed on the sheet, and those removed, oldest first."""

    def read(ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, tuple[tuple[str, dict[str, Any]], ...]]:
        found: dict[uuid.UUID, list[tuple[str, dict[str, Any]]]] = {}
        for event in db.scalars(
            select(AuditEvent)
            .where(
                AuditEvent.character_id.in_(ids),
                AuditEvent.action.in_((RENAMED, REMOVED)),
            )
            .order_by(AuditEvent.created_at, AuditEvent.id)
        ):
            if event.character_id is None:
                continue
            if event.action == REMOVED or event.data.get("name") == BACKGROUND[1]:
                found.setdefault(event.character_id, []).append((event.action, event.data))
        return {k: tuple(v) for k, v in found.items()}

    return request_cache.per_character(db, "retainers_log", character.id, read, ())


def _by_merit(listed: "Listed") -> str:
    """ "retainer:from:Ardent Companion", and "…:2" for a second from the same merit."""
    also = f":{listed.number}" if listed.number > 1 else ""
    return f"retainer:from:{listed.from_merit}{also}"


@dataclass(frozen=True)
class Given:
    """A Retainer a merit gives, as its `retainer` grant says (horatio.rules.grants)."""

    merit: str
    kind: str
    dots: int
    ghoul: bool = False
    animal: bool = False
    # What its discipline specialty can be, beside a ghoul's in-clan one.
    disciplines: tuple[str, ...] = ()
    note: str = ""
    page: str | None = None


@dataclass(frozen=True)
class Listed:
    """One Retainer as listed: bought on the sheet (its name and dots are the
    sheet's), given by a merit's grant (its dots are the grant's), or from a merit
    or listed before, with the dots kept in its row."""

    row: Retainer | None
    name: str
    dots: int
    bought: bool
    # For one lost: when its dots come back.
    back: Return | None = None
    given: Given | None = None
    # Which of its merit's Retainers it is: those kept, oldest first, then the rest.
    number: int = 1

    @property
    def from_merit(self) -> str:
        return self.row.from_merit if self.row else self.given.merit if self.given else ""

    @property
    def ghoul(self) -> bool:
        return self.given.ghoul if self.given else bool(self.row and self.row.ghoul)

    @property
    def animal(self) -> bool:
        return self.given.animal if self.given else bool(self.row and self.row.animal)


def rows(db: Session, character: Character) -> list[Retainer]:
    def read(ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, tuple[Retainer, ...]]:
        found: dict[uuid.UUID, list[Retainer]] = {}
        for r in db.scalars(
            select(Retainer)
            .where(Retainer.character_id.in_(ids))
            .order_by(Retainer.position, Retainer.created_at, Retainer.id)
        ):
            found.setdefault(r.character_id, []).append(r)
        return {k: tuple(v) for k, v in found.items()}

    return list(request_cache.per_character(db, "retainers", character.id, read, ()))


def bought(db: Session, character: Character) -> list[tuple[str, int]]:
    """Each Retainer bought on the sheet: its name ("" for one held without) and dots."""
    return [
        (row.trait.detail, row.trait.rating or 0)
        for row in sheet_rows(db, character)
        if (row.category.key, row.definition.name) == BACKGROUND and (row.trait.rating or 0) > 0
    ]


def rating(db: Session, character: Character) -> int:
    """The Retainers background's dots, across every Retainer bought."""
    return sum(dots for _, dots in bought(db, character))


def given(db: Session, character: Character) -> list[Given]:
    """The Retainers the character's merits give, by their `retainer` grants."""
    rule_set = rules_for(db, character).rule_set
    sheet = [r.as_rules_trait() for r in sheet_rows(db, character)]
    found: list[Given] = []
    for grant in rule_set.grants:
        if grant.kind != "retainer":
            continue
        for trait in sheet:
            if not holds_source(trait, grant.source) or trait.rating == 0:
                continue
            if grant.when is not None and not matches(grant.when, sheet, trait):
                continue
            target = grant.target
            found.append(
                Given(
                    merit=trait.name,
                    kind=target["kind"],
                    dots=grant.amount,
                    ghoul=bool(target.get("ghoul")),
                    animal=bool(target.get("animal")),
                    disciplines=tuple(target.get("disciplines", ())),
                    note=target.get("note", ""),
                    page=grant.page,
                )
            )
    return found


def read(db: Session, character: Character) -> list[Listed]:
    """The Retainers bought, in the sheet's order, then those merits give, then
    those from other merits and any listed before, in the order they were saved."""
    kept = rows(db, character)
    named = {r.name: r for r in reversed(kept) if not r.from_merit}
    # By age, as putting the list in another order must not swap their taps.
    of_merit: Counter[str] = Counter()
    numbers: dict[uuid.UUID, int] = {}
    for r in sorted(kept, key=lambda r: r.created_at):
        of_merit[r.from_merit] += 1
        numbers[r.id] = of_merit[r.from_merit]
    listed: list[Listed] = []
    used: set[uuid.UUID] = set()
    for name, dots in bought(db, character):
        row = named.get(name) if name else None
        if row is not None:
            used.add(row.id)
        listed.append(Listed(row, name, dots, bought=True))
    for spec in given(db, character):
        row = next((r for r in kept if r.from_merit == spec.merit and r.id not in used), None)
        if row is not None:
            used.add(row.id)
            number = numbers[row.id]
        else:
            of_merit[spec.merit] += 1
            number = of_merit[spec.merit]
        name = row.name if row else ""
        listed.append(Listed(row, name, spec.dots, bought=False, given=spec, number=number))
    listed += [
        Listed(r, r.name, r.dots, bought=False, number=numbers[r.id])
        for r in kept
        if r.id not in used
    ]
    if not any(e.row and e.row.lost and e.row.lost_on for e in listed):
        return listed
    games = schedule(db, character)
    return [
        dataclasses.replace(e, back=returns(e.row.lost_on, e.dots, games))
        if e.row and e.row.lost and e.row.lost_on
        else e
        for e in listed
    ]


def skills(db: Session, character: Character) -> list[str]:
    """The skills a Retainer can specialise in: those of the character's rules."""
    rule_set = rules_for(db, character).rule_set
    return sorted(name for category, name in rule_set.traits if category == "skills")


def domitor_disciplines(db: Session, character: Character) -> list[str]:
    """What a ghoul Retainer's discipline specialty can be: one in-clan for the
    character it serves (p. 105)."""
    if character.splat != "vampire":
        return []
    sheet = [r.as_rules_trait() for r in sheet_rows(db, character)]
    return sorted(set(vampire_in_clan_disciplines(rules_for(db, character), sheet)))


def can_link(db: Session, user: User, character: Character) -> bool:
    """Staff who run the character's troupe: the only ones who link an NPC."""
    troupe_id = character.owner_troupe_id if character.kind == "npc" else character.home_troupe_id
    troupe = db.get(Troupe, troupe_id) if troupe_id else None
    if troupe is None:
        return acting_as_custodian(user, character=character)
    action = TroupeAction.MANAGE_NPCS if character.kind == "npc" else TroupeAction.APPROVE_CHANGES
    return may(user, troupe_role(db, user, troupe), action, troupe)


def can_edit(db: Session, user: User, character: Character) -> bool:
    """A PC's player, or the staff who run its home troupe."""
    return can_edit_character(db, user, character) or can_link(db, user, character)


def viewable_npc(db: Session, user: User | None, retainer: Retainer) -> Character | None:
    if user is None or retainer.npc_id is None:
        return None
    npc = db.get(Character, retainer.npc_id)
    return npc if npc is not None and can_view_character(db, user, npc) else None


def _refuse(code: int, message: str) -> HTTPException:
    return HTTPException(code, message)


def _clean(
    db: Session, character: Character, drafts: list[Draft], checking: list[Draft] | None = None
) -> set[str]:
    """Check and tidy the drafts; the names of those bought on the sheet. With
    `checking`, the rest are kept as they were saved and only those are checked."""
    if len(drafts) > MAX_LISTED:
        raise _refuse(status.HTTP_422_UNPROCESSABLE_CONTENT, "That is too many Retainers.")
    merits = {
        r.definition.name
        for r in sheet_rows(db, character)
        if r.category.key == "merits" and r.trait.rating != 0
    }
    held = dict(bought(db, character))
    known = set(skills(db, character))
    in_clan = set(domitor_disciplines(db, character))
    # What merits give, by merit: each draft from one takes the next.
    giving: dict[str, list[Given]] = {}
    for spec in given(db, character):
        giving.setdefault(spec.merit, []).append(spec)
    # Rows of the background's listed before Retainers were bought one by one.
    before = {r.id for r in rows(db, character) if not r.from_merit and r.name not in held}
    names = [d.name.strip() for d in drafts if not d.from_merit.strip()]
    clashing = [n for n in names if names.count(n) > 1]
    if checking is not None:
        clashing = [n for n in clashing if any(c.name.strip() == n for c in checking)]
    if clashing:
        raise _refuse(status.HTTP_422_UNPROCESSABLE_CONTENT, "Give each Retainer its own name.")
    for d in drafts:
        checked = checking is None or any(d is c for c in checking)
        d.name = d.name.strip()
        d.description = d.description.strip()
        d.from_merit = d.from_merit.strip()
        if not d.name and checked:
            raise _refuse(status.HTTP_422_UNPROCESSABLE_CONTENT, "Name each Retainer.")
        if not d.from_merit and d.name in held:
            d.dots = held[d.name]
        elif not d.from_merit and d.id not in before and checked:
            raise _refuse(
                status.HTTP_409_CONFLICT,
                f"Buy {d.name} on the sheet first: each Retainer is bought on its own,"
                " with its own dots.",
            )
        spec = giving[d.from_merit].pop(0) if giving.get(d.from_merit) else None
        if not checked:
            if spec is not None:
                d.dots, d.ghoul, d.animal = spec.dots, spec.ghoul, spec.animal
            continue
        if d.from_merit in giving and spec is None:
            raise _refuse(
                status.HTTP_409_CONFLICT,
                f"{d.from_merit} gives {character.name} no more Retainers than it lists.",
            )
        if spec is not None:
            d.dots, d.ghoul, d.animal = spec.dots, spec.ghoul, spec.animal
        top = MAX_MERIT_DOTS if d.from_merit else MAX_DOTS
        if not 1 <= d.dots <= top:
            raise _refuse(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"{d.name} needs from 1 to {top} dots.",
            )
        if d.from_merit and d.from_merit not in merits:
            raise _refuse(
                status.HTTP_409_CONFLICT, f"{character.name} does not have {d.from_merit}."
            )
        d.specialties = [x.strip() for x in d.specialties if x.strip()]
        allowed = set(spec.disciplines) if spec and spec.disciplines else in_clan
        d.discipline = d.discipline.strip() if d.ghoul or (spec and spec.disciplines) else ""
        if not set(d.specialties) <= known or len(set(d.specialties)) < len(d.specialties):
            raise _refuse(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"{d.name}'s specialties are each a different skill.",
            )
        if d.discipline and d.discipline not in allowed:
            raise _refuse(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"{d.name}'s discipline is one of {', '.join(sorted(allowed))}."
                if spec and spec.disciplines
                else f"{d.name}'s discipline is one in-clan for {character.name}.",
            )
        taken = len(d.specialties) + (1 if d.discipline else 0)
        if taken > d.dots:
            raise _refuse(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"{d.name} has one specialty a dot: {d.dots}, not {taken}.",
            )
        _check_benefits(d)
        if d.lost is None:
            d.lost_on = None
        elif d.lost_on is None:
            d.lost_on = today(db, character)
    return {name for name in held if name}


def _check_benefits(d: Draft) -> None:
    """An animal's benefits: each one the book has, once, costing up to its dots
    (Vol. II Issue 1 p. 114). Only an animal has them."""
    d.benefits = [b.strip() for b in d.benefits if b.strip()]
    if not d.benefits:
        return
    if not d.animal:
        raise _refuse(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Only an animal Retainer has animal benefits, and {d.name} is not an animal.",
        )
    known = animal_benefits.benefits()
    unknown = [b for b in d.benefits if b not in known]
    if unknown:
        raise _refuse(
            status.HTTP_422_UNPROCESSABLE_CONTENT, f"{unknown[0]} is not an animal benefit."
        )
    if len(set(d.benefits)) < len(d.benefits):
        raise _refuse(status.HTTP_422_UNPROCESSABLE_CONTENT, f"{d.name} takes each benefit once.")
    cost = animal_benefits.points(d.benefits)
    if cost > d.dots:
        raise _refuse(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"{d.name}'s benefits cost {cost} points, more than its {d.dots}"
            f" {'dot' if d.dots == 1 else 'dots'}: choose which go.",
        )


def _link(db: Session, character: Character, npc_id: uuid.UUID) -> None:
    npc = db.get(Character, npc_id)
    troupe_id = character.owner_troupe_id if character.kind == "npc" else character.home_troupe_id
    if npc is None or npc.kind != "npc" or troupe_id is None or npc.owner_troupe_id != troupe_id:
        raise _refuse(
            status.HTTP_409_CONFLICT, "A Retainer links to an NPC of the character's home troupe."
        )


def replace(
    db: Session,
    user: User,
    character: Character,
    drafts: list[Draft],
    *,
    link: bool,
    checking: list[Draft] | None = None,
) -> list[Listed]:
    """Save the whole list, logging what changed. Without `link`, each kept
    Retainer keeps the NPC it had and a new one has none. With `checking`, only
    those are checked, the rest being kept as they were (see `save`)."""
    on_sheet = _clean(db, character, drafts, checking)
    held = {r.id: r for r in rows(db, character)}
    troupe_id = character.home_troupe_id or character.owner_troupe_id
    log = {"character_id": character.id, "troupe_id": troupe_id}
    kept: set[uuid.UUID] = set()
    for position, d in enumerate(drafts):
        row = held.get(d.id) if d.id else None
        if row is None:
            row = Retainer(character_id=character.id, name=d.name, dots=d.dots)
            db.add(row)
            was = made = None
        else:
            was = (row.name, row.dots, row.description, row.lost, row.npc_id)
            made = (
                row.ghoul,
                row.animal,
                list(row.specialties),
                row.discipline,
                list(row.animal_benefits),
            )
            kept.add(row.id)
        row.position = position
        row.name, row.dots, row.description = d.name, d.dots, d.description
        row.from_merit, row.lost, row.lost_on = d.from_merit, d.lost, d.lost_on
        row.ghoul, row.specialties, row.discipline = d.ghoul, d.specialties, d.discipline
        row.animal = d.animal
        row.animal_benefits = list(d.benefits)
        if not _has_followers(row.animal_benefits):
            row.followers_lost = []
        if link:
            if d.npc_id is not None and d.npc_id != row.npc_id:
                _link(db, character, d.npc_id)
            row.npc_id = d.npc_id
        db.flush()
        facts = {"name": row.name, "dots": row.dots}
        if was is None:
            audit.record(db, user, "retainer.added", **log, **facts)
            if row.npc_id:
                audit.record(db, user, "retainer.linked", **log, **facts)
            continue
        # A bought Retainer's dots change on the sheet, whose own log has them.
        moved = was[1] != row.dots and (bool(d.from_merit) or d.name not in on_sheet)
        remade = made != (
            row.ghoul,
            row.animal,
            row.specialties,
            row.discipline,
            row.animal_benefits,
        )
        if (was[0], was[2]) != (row.name, row.description) or moved or remade:
            audit.record(db, user, "retainer.changed", **log, **facts, was=was[0], was_dots=was[1])
        if was[3] != row.lost and row.lost:
            audit.record(db, user, "retainer.lost", **log, **facts, how=row.lost)
        elif was[3] != row.lost:
            audit.record(db, user, "retainer.restored", **log, **facts)
        if was[4] != row.npc_id:
            audit.record(
                db, user, "retainer.linked" if row.npc_id else "retainer.unlinked", **log, **facts
            )
    for retainer_id, row in held.items():
        if retainer_id not in kept:
            audit.record(
                db,
                user,
                REMOVED,
                **log,
                name=row.name,
                dots=row.dots,
                # For taps made on it that night (`former`).
                row=str(row.id),
                from_merit=row.from_merit,
            )
            db.delete(row)
    db.flush()
    # A vampire's ghoul Retainers are fully bound to them (p. 296).
    auto_bonds.retainers_saved(db, user, character)
    return read(db, character)


def _kept(row: Retainer) -> Draft:
    """A Retainer kept as it was saved."""
    return Draft(
        id=row.id,
        name=row.name,
        dots=row.dots,
        description=row.description,
        from_merit=row.from_merit,
        lost=row.lost,
        lost_on=row.lost_on,
        npc_id=row.npc_id,
        ghoul=row.ghoul,
        specialties=list(row.specialties),
        discipline=row.discipline,
        animal=row.animal,
        benefits=list(row.animal_benefits),
    )


def save(
    db: Session, user: User, character: Character, draft: Draft, *, link: bool
) -> list[Listed]:
    """Save one Retainer, leaving the others as they are: each is edited on the
    sheet under its own row. One bought with nothing kept for it yet is kept from
    now on; one already kept is found by its id, or a bought one by its name."""
    kept = rows(db, character)
    if draft.id is None and not draft.from_merit.strip():
        draft.id = next(
            (r.id for r in kept if not r.from_merit and r.name == draft.name.strip()), None
        )
    if draft.id is not None and all(r.id != draft.id for r in kept):
        raise _refuse(status.HTTP_404_NOT_FOUND, "No such Retainer.")
    drafts = [draft if r.id == draft.id else _kept(r) for r in kept]
    if draft.id is None:
        drafts.append(draft)
    return replace(db, user, character, drafts, link=link, checking=[draft])


def remove(db: Session, user: User, character: Character, retainer_id: uuid.UUID) -> list[Listed]:
    """Remove one Retainer kept here, leaving the others; one bought on the sheet
    stays listed while it is held there, with nothing kept for it."""
    kept = rows(db, character)
    if all(r.id != retainer_id for r in kept):
        raise _refuse(status.HTTP_404_NOT_FOUND, "No such Retainer.")
    drafts = [_kept(r) for r in kept if r.id != retainer_id]
    return replace(db, user, character, drafts, link=True, checking=[])


def benefits_in_effect(listed: Listed) -> list[str]:
    """An animal Retainer's benefits that count at its dots now (#1383)."""
    if not listed.animal or listed.row is None:
        return []
    return animal_benefits.in_effect(listed.row.animal_benefits, listed.dots)


def health(listed: Listed) -> int:
    """Its health levels: one a dot (p. 105), and those its benefits in effect give
    (Huge's 2, #1383)."""
    known = animal_benefits.benefits()
    return listed.dots + sum(known[n].health for n in benefits_in_effect(listed))


def _has_followers(names: Sequence[str]) -> bool:
    known = animal_benefits.benefits()
    return any(known[n].followers for n in names if n in known)


@dataclass(frozen=True)
class Followers:
    """Species Alpha's followers (Vol. II Issue 1 p. 115): `most` follow it, `here`
    of them now; one lost comes back a month after it was, or after the one before
    it came back, as they arrive one a month. `next_on`: when the next one does."""

    most: int
    here: int
    next_on: date | None


def month_on(day: date) -> date:
    """The same day a calendar month on, or that month's last day if it is shorter."""
    year, month = (day.year + 1, 1) if day.month == 12 else (day.year, day.month + 1)
    return date(year, month, min(day.day, calendar.monthrange(year, month)[1]))


def replaced(lost: Sequence[str]) -> list[date]:
    """When each follower lost, oldest first, is replaced: one a month."""
    found: list[date] = []
    for day in sorted(lost):
        start = date.fromisoformat(day)
        if found:
            start = max(start, found[-1])
        found.append(month_on(start))
    return found


def followers(listed: Listed, today: date) -> Followers | None:
    """The followers its benefits give it now; None for none."""
    known = animal_benefits.benefits()
    most = sum(known[n].followers for n in benefits_in_effect(listed))
    if not most or listed.row is None:
        return None
    waiting = [back for back in replaced(listed.row.followers_lost) if back > today]
    return Followers(most, max(0, most - len(waiting)), waiting[0] if waiting else None)


def follower(
    db: Session, user: User, character: Character, retainer_id: uuid.UUID, *, lost: bool
) -> None:
    """One of its followers lost (`lost`), or the last lost come back before its month."""
    found = next((e for e in read(db, character) if e.row and e.row.id == retainer_id), None)
    if found is None or found.row is None:
        raise _refuse(status.HTTP_404_NOT_FOUND, "No such Retainer.")
    row = found.row
    day = today(db, character)
    now = followers(found, day)
    if now is None:
        raise _refuse(status.HTTP_409_CONFLICT, f"{row.name} has no followers.")
    # Those already replaced are forgotten once none is still to come.
    kept = [] if now.here == now.most else sorted(row.followers_lost)
    if lost:
        if now.here == 0:
            raise _refuse(status.HTTP_409_CONFLICT, f"{row.name} has no follower left to lose.")
        row.followers_lost = [*kept, day.isoformat()]
    else:
        if now.here == now.most:
            raise _refuse(status.HTTP_409_CONFLICT, f"All {row.name}'s followers are here.")
        row.followers_lost = kept[:-1]
    troupe_id = character.home_troupe_id or character.owner_troupe_id
    after = followers(found, day)
    audit.record(
        db,
        user,
        "retainer.follower_lost" if lost else "retainer.follower_back",
        character_id=character.id,
        troupe_id=troupe_id,
        name=row.name,
        here=after.here if after else 0,
        most=now.most,
    )
    db.flush()
