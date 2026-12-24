"""Who held each place through time (#1638; CONTEXT.md: Period): who controlled each
location, who held each feeding territory, and each domain claim's border with who
claimed it and whether it was public (#1640), each from one day to another (PlacePeriod).

The location, the territory and the claim say how things are now; `record` keeps what
they were. Everything that changes one calls it once the change is made: saving or
forfeiting a location (horatio.locations, which quests and imports save through, and
horatio.location_quests), saving, revoking or restoring a territory (horatio.territories)
and saving a claim (horatio.maps). Deleting a character keeps its name (`keep_name`).

- **Days** are the troupe's (troupe_zones.rule_day). A period is over on its last date,
  the day the next may begin, as a claim is.
- **A start not known.** What was recorded before this was kept, or when the thing was
  put on Horatio, has no start: it may have been so for a century. It reaches back to
  the end of the period before it, or for ever (`Period.at`), so staff can add older
  ones before it.
- **Nobody** is a gap: no period.
- **Several changes on one day** leave the last: what lasted no day is not kept.
- **An Undo** is a second save with the old values, as any other. What a change puts back
  on the day it ended, or within `UNDO` of it past midnight, goes on as if it had never
  ended. Something added to Horatio today is only being filled in: its changes that day
  correct its first period.
- **Its own dates** (horatio.map_dates) say whether a location or a claim is there on a
  day, and no period repeats them: the last one of a location that has ended stays open,
  as its record keeps its controller, and is read as lasting until it ended. Changes made
  once it has ended, or before it begins, correct that period; taking the controller off
  then closes it at the end, and giving one opens it again.

Staff add older periods, correct them and take them out (`add`, `change`, `remove`); of
the one now, only when it began, for the rest is the thing's own.

**Who sees it**: running staff alone (horatio.api.place_history); and what of it the maps
show, by horatio.map_past and horatio.map_control, for whom horatio.maps says may see it.
`of_map` and `controlled` leave that to their caller: who controls a location, or did, is
never a player's, and a claim's past is only for who may see the claim, then and now.
"""

import uuid
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta
from itertools import pairwise

from sqlalchemy import ColumnElement, or_, select
from sqlalchemy.orm import Session

from horatio import audit, clan_names, map_dates, troupe_zones
from horatio.models import (
    Character,
    FeedingTerritory,
    Location,
    Map,
    MapArea,
    MapPin,
    PlacePeriod,
    Troupe,
    TroupeMembership,
    User,
)
from horatio.sheets import conflict, unprocessable

# What has a history: a location, a territory, or a domain claim, for its border.
Thing = Location | FeedingTerritory | MapArea

# How long after a change putting back what was there before is its Undo, though the day
# has turned.
UNDO = timedelta(hours=1)


@dataclass(frozen=True)
class Person:
    """A holder: a character, or with no id someone named in words, or one deleted since."""

    id: uuid.UUID | None
    name: str


@dataclass(frozen=True)
class Claim:
    """What a domain claim says of itself with its border, as MapArea has it (#1640). Who
    claims it is its state's one person, a sect by its name; no one for unclaimed land."""

    claimant: str
    title: str = ""
    sect: str = ""
    public: bool = True


@dataclass(frozen=True)
class State:
    """Who holds a thing, or a claim's border and who claims it."""

    kind: str
    people: tuple[Person, ...] = ()
    clan: str = ""
    points: list[list[float]] | None = None
    # A border's, always.
    claim: Claim | None = None


@dataclass(frozen=True)
class Period:
    """A PlacePeriod to read, its characters by the names they have now."""

    id: uuid.UUID
    starts_on: date | None
    ends_on: date | None
    state: State
    # The day it reaches back to: its start, or where that isn't known, the end of the
    # period before it; None for as far back as anyone asks.
    reaches: date | None

    def at(self, day: date) -> bool:
        return (self.reaches is None or self.reaches <= day) and (
            self.ends_on is None or day < self.ends_on
        )


# --- how it is now ------------------------------------------------------------------------


def _named(db: Session, ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, str]:
    wanted = set(ids)
    if not wanted:
        return {}
    rows = db.execute(select(Character.id, Character.name).where(Character.id.in_(wanted)))
    return {i: name for i, name in rows}  # noqa: C416


def _controllers(location: Location) -> list[tuple[uuid.UUID | None, str]]:
    """A location's controller, then whoever shares it: a character's id, or a name."""
    if location.control not in ("character", "named"):
        return []
    both = [
        (location.controller_id, location.controller_name),
        (location.joint_id, location.joint_name),
    ]
    return [(i, name) for i, name in both if i or name]


def _controlled(location: Location, names: Mapping[uuid.UUID, str]) -> State | None:
    who = _controllers(location)
    if not who:
        return None
    return State("people", tuple(Person(i, names.get(i, "") if i else n) for i, n in who))


def controlled(
    db: Session, locations: Sequence[Location]
) -> dict[uuid.UUID, tuple[State, date | None]]:
    """Who controls each of the locations now, by its record, and since when, None for not
    known; those nobody controls are left out."""
    names = _named(db, (i for loc in locations for i, _ in _controllers(loc) if i))
    held = {loc.id: state for loc in locations if (state := _controlled(loc, names))}
    if not held:
        return {}
    rows = db.execute(
        select(PlacePeriod.location_id, PlacePeriod.starts_on).where(
            PlacePeriod.location_id.in_(held), PlacePeriod.ends_on.is_(None)
        )
    )
    since = {i: starts_on for i, starts_on in rows}  # noqa: C416
    return {i: (state, since.get(i)) for i, state in held.items()}


def now_held(db: Session, thing: Thing) -> State | None:
    """Who holds the thing now, or a claim's border; None for nobody."""
    if isinstance(thing, MapArea):
        claimant: tuple[Person, ...] = ()
        if thing.claimant_id is not None:
            name = _named(db, [thing.claimant_id]).get(thing.claimant_id, "")
            claimant = (Person(thing.claimant_id, name),)
        elif thing.claimant != "unclaimed":
            claimant = (Person(None, thing.claimant_name),)
        said = Claim(
            thing.claimant or "unclaimed", thing.claimant_title, thing.claimant_sect, thing.public
        )
        return State("border", claimant, points=thing.points, claim=said)
    if isinstance(thing, Location):
        names = _named(db, (i for i, _ in _controllers(thing) if i))
        return _controlled(thing, names)
    if thing.archived_at is not None or thing.holder_kind == "unassigned":
        return None
    if thing.holder_kind in ("clan", "rack"):
        return State(thing.holder_kind, clan=thing.holder_clan)
    if thing.holder_kind == "named" and thing.held_by:
        # The proclamation's words name its holder; the characters with them may feed there.
        return State("people", (Person(None, thing.held_by),))
    ids = sorted((uuid.UUID(i) for i in thing.holder_ids), key=str)
    if not ids:
        return None
    names = _named(db, ids)
    return State("people", tuple(Person(i, names.get(i, "")) for i in ids))


def _state(period: PlacePeriod) -> State:
    people = tuple(
        Person(uuid.UUID(p["id"]) if p["id"] else None, p["name"]) for p in period.people
    )
    claim = None
    if period.claimant is not None:
        claim = Claim(
            period.claimant, period.claimant_title, period.claimant_sect, bool(period.public)
        )
    return State(period.kind, people, period.clan, period.points, claim)


def _set(period: PlacePeriod, state: State) -> None:
    period.kind, period.clan, period.points = state.kind, state.clan, state.points
    period.people = [{"id": str(p.id) if p.id else None, "name": p.name} for p in state.people]
    claim = state.claim
    period.claimant = claim.claimant if claim else None
    period.claimant_title = claim.title if claim else ""
    period.claimant_sect = claim.sect if claim else ""
    period.public = claim.public if claim else None


def same_person(a: Person, b: Person) -> bool:
    """By character; by name where either is only a name, as a deleted character's is."""
    return a.id == b.id if a.id and b.id else a.name == b.name


def same(a: State, b: State) -> bool:
    return (
        (a.kind, a.clan, a.points, a.claim) == (b.kind, b.clan, b.points, b.claim)
        and len(a.people) == len(b.people)
        and all(map(same_person, a.people, b.people))
    )


# --- as it changes ------------------------------------------------------------------------


def _column(thing: Thing) -> str:
    if isinstance(thing, Location):
        return "location_id"
    return "territory_id" if isinstance(thing, FeedingTerritory) else "area_id"


def _order(period: "PlacePeriod | Given") -> tuple[date, date]:
    return (period.ends_on or date.max, period.starts_on or date.min)


def _rows(db: Session, thing: Thing) -> list[PlacePeriod]:
    """The thing's periods, the oldest first and how it is now last."""
    mine = getattr(PlacePeriod, _column(thing)) == thing.id
    return sorted(db.scalars(select(PlacePeriod).where(mine)), key=_order)


def record(db: Session, troupe: Troupe, thing: Thing) -> None:
    """Keep who holds the thing, or the claim's border, as it has just been changed to;
    nothing if it is as it was. The thing is saved first, which holds its row, so two
    changes at once are recorded one after the other."""
    db.flush()
    held = now_held(db, thing)
    rows = _rows(db, thing)
    now = troupe_zones.now()
    today = troupe_zones.rule_day(troupe, now)
    last = rows.pop() if rows else None
    added_today = troupe_zones.rule_day(troupe, thing.created_at) >= today
    ended = None if isinstance(thing, FeedingTerritory) else thing.ends_on
    over = ended is not None and ended <= today
    if last is not None and last.ends_on is None:
        if held is not None and same(_state(last), held):
            return
        before = rows[-1] if rows else None
        began = last.starts_on or (before.ends_on if before else None)
        no_day_yet = began is not None and began >= today
        if (
            held is not None
            and before is not None
            and before.ends_on == last.starts_on
            and (no_day_yet or _just_now(last, now))
            and same(_state(before), held)
        ):
            db.delete(last)
            db.flush()
            before.ends_on = None
            db.flush()
            return
        filling_in = began is None and added_today and last.recorded_at is not None
        if no_day_yet or filling_in or not _in_force(thing, today):
            if held is None and ended is not None and over and (began is None or began < ended):
                last.ends_on, last.recorded_at = ended, now
            elif held is None:
                db.delete(last)
            else:
                _set(last, held)
                last.recorded_at = now
            db.flush()
            return
        last.ends_on, last.recorded_at = today, now
        db.flush()
        added_today = False
    elif held is not None and last is not None and last.ends_on is not None:
        put_back = same(_state(last), held) and (last.ends_on >= today or _just_now(last, now))
        if put_back or (over and last.ends_on == ended):
            _set(last, held)
            last.ends_on = None
            db.flush()
            return
    if held is None:
        return
    starts_on = today
    if last is not None and last.ends_on is not None:
        # Never before the last ended, though the troupe's clock was put back.
        starts_on = max(today, last.ends_on)
    new = PlacePeriod(starts_on=None if added_today or over else starts_on, recorded_at=now)
    setattr(new, _column(thing), thing.id)
    _set(new, held)
    db.add(new)
    db.flush()


def _just_now(period: PlacePeriod, now: datetime) -> bool:
    return period.recorded_at is not None and now - period.recorded_at < UNDO


def _in_force(thing: Thing, today: date) -> bool:
    """There today: of what has ended, or is to come, the last period is corrected."""
    return isinstance(thing, FeedingTerritory) or map_dates.there(thing, today)


def keep_name(db: Session, character: Character) -> None:
    """The character is about to be deleted: the periods it held keep the name it has, and
    a claim's is by someone named, as the claim itself becomes (horatio.deletion)."""
    mine = PlacePeriod.people.contains([{"id": str(character.id)}])
    for period in db.scalars(select(PlacePeriod).where(mine)):
        period.people = [
            {**p, "name": character.name} if p["id"] == str(character.id) else p
            for p in period.people
        ]
        if period.claimant == "character":
            period.claimant = "named"
    db.flush()


# --- reading it ---------------------------------------------------------------------------


@dataclass(frozen=True)
class History:
    """The periods of any number of things, by the thing's id, the oldest first."""

    periods: Mapping[uuid.UUID, Sequence[Period]] = field(
        default_factory=dict[uuid.UUID, Sequence[Period]]
    )

    def at(self, thing_id: uuid.UUID, day: date) -> Period | None:
        """Who held the location or the territory on the day, or the claim as it was then;
        None for nobody, or nothing known. Whether the location, the claim or the
        territory's shape was there that day is for its own dates to say
        (horatio.map_dates.there): ask that first."""
        return next((p for p in self.periods.get(thing_id, ()) if p.at(day)), None)

    def on(self, day: date) -> dict[uuid.UUID, Period]:
        """As `at`, for everything held that day."""
        found = ((i, self.at(i, day)) for i in self.periods)
        return {i: p for i, p in found if p is not None}


def of_map(db: Session, the_map: Map) -> History:
    """The history of everything on the map: the locations with a pin on it, the
    territories with a shape on it, and its claims' borders. Two queries however many
    there are, and none for each date asked of it. It holds what only staff may see."""
    pinned = select(MapPin.location_id).where(MapPin.map_id == the_map.id)
    shapes = select(MapArea.territory_id).where(MapArea.map_id == the_map.id)
    claims = select(MapArea.id).where(MapArea.map_id == the_map.id, MapArea.kind == "claim")
    return _history(
        db,
        or_(
            PlacePeriod.location_id.in_(pinned),
            PlacePeriod.territory_id.in_(shapes),
            PlacePeriod.area_id.in_(claims),
        ),
    )


def of(db: Session, thing: Thing) -> list[Period]:
    """The thing's periods, the oldest first."""
    found = _history(db, getattr(PlacePeriod, _column(thing)) == thing.id)
    return list(found.periods.get(thing.id, ()))


def _history(db: Session, where: ColumnElement[bool]) -> History:
    rows = sorted(db.scalars(select(PlacePeriod).where(where)), key=_order)
    names = _named(db, (p.id for r in rows for p in _state(r).people if p.id))
    found: dict[uuid.UUID, list[Period]] = {}
    for row in rows:
        state = _state(row)
        people = tuple(
            Person(p.id, names[p.id]) if p.id and p.id in names else Person(None, p.name)
            for p in state.people
        )
        thing_id = row.location_id or row.territory_id or row.area_id
        assert thing_id is not None
        mine = found.setdefault(thing_id, [])
        mine.append(
            Period(
                row.id,
                row.starts_on,
                row.ends_on,
                replace(state, people=people),
                row.starts_on or (mine[-1].ends_on if mine else None),
            )
        )
    return History(found)


def words(troupe: Troupe, state: State) -> str:
    """Who holds it, in words: "the Toreador", "the Rack", "Kit and Ann"; and who claims a
    claim, "Baron Jacques", "no one"."""
    if state.kind == "clan":
        return clan_names.shown(f"the {state.clan}", clan_names.troupe_name(troupe))
    if state.kind == "rack":
        return "the Rack"
    if state.claim is not None:
        who = state.people[0].name if state.people else "no one"
        return f"{state.claim.title} {who}" if state.claim.title and state.people else who
    *most, final = [p.name for p in state.people] or [""]
    return f"{', '.join(most)} and {final}" if most else final


# --- by hand ------------------------------------------------------------------------------


@dataclass(frozen=True)
class Given:
    """A period as staff give it. `state` is None for the one it has."""

    starts_on: date | None
    ends_on: date | None
    state: State | None = None


def _hold(db: Session, thing: Thing) -> list[PlacePeriod]:
    """The thing's periods, no one else changing them until this is saved."""
    db.refresh(thing, with_for_update=True)
    return _rows(db, thing)


def _dates(starts_on: date | None, ends_on: date | None) -> str:
    start = starts_on.isoformat() if starts_on else "a day not known"
    return f"{start} to {ends_on.isoformat() if ends_on else 'now'}"


def _check(troupe: Troupe, thing: Thing, others: Iterable[PlacePeriod], given: Given) -> None:
    """The period's dates make sense, and it shares no day with one of the `others`."""
    today = troupe_zones.rule_day(troupe)
    starts_on, ends_on = given.starts_on, given.ends_on
    if (starts_on and starts_on > today) or (ends_on and ends_on > today):
        raise unprocessable("What is past began and ended by today.")
    if starts_on and ends_on and ends_on <= starts_on:
        raise unprocessable("It ends after it begins.")
    if not isinstance(thing, FeedingTerritory):
        what = "claim" if isinstance(thing, MapArea) else "location"
        if thing.starts_on and ends_on and ends_on <= thing.starts_on:
            day = thing.starts_on.isoformat()
            raise unprocessable(f"The {what} began on {day}: what is past ended after that.")
        if thing.ends_on and starts_on and starts_on >= thing.ends_on:
            day = thing.ends_on.isoformat()
            raise unprocessable(f"The {what} ended on {day}: this began before that.")
    ordered = sorted([*others, given], key=_order)
    for before, after in pairwise(ordered):
        ended = before.ends_on
        # One with no start known begins when the one before it ends.
        if ended and ended <= (after.starts_on or ended) and ended < (after.ends_on or date.max):
            continue
        other = before if after is given else after
        dates = _dates(other.starts_on, other.ends_on)
        raise conflict(f"That overlaps another period, {dates}. Change one of them first.")


def add(db: Session, actor: User, troupe: Troupe, thing: Thing, given: Given) -> None:
    """Add an older period by hand."""
    rows = _hold(db, thing)
    if given.ends_on is None:
        raise unprocessable("Say when it ended: how it is now is already kept.")
    if given.state is None:
        raise unprocessable("Say who held it." if _column(thing) != "area_id" else "Draw it.")
    period = PlacePeriod(starts_on=given.starts_on, ends_on=given.ends_on)
    _set(period, given.state)
    _check(troupe, thing, rows, given)
    setattr(period, _column(thing), thing.id)
    db.add(period)
    db.flush()
    _log(db, actor, troupe, thing, "added", period)


def _own(rows: list[PlacePeriod], period_id: uuid.UUID) -> PlacePeriod | None:
    return next((r for r in rows if r.id == period_id), None)


def change(
    db: Session, actor: User, troupe: Troupe, thing: Thing, period_id: uuid.UUID, given: Given
) -> bool:
    """Correct a period: of the one now, only when it began. False if it is not there."""
    rows = _hold(db, thing)
    period = _own(rows, period_id)
    if period is None:
        return False
    if period.ends_on is None:
        if given.ends_on is not None:
            raise conflict("That is how it is now: change who holds it to end it.")
    elif given.ends_on is None:
        raise unprocessable("Say when it ended.")
    _check(troupe, thing, [r for r in rows if r is not period], given)
    if period.ends_on is not None and given.state is not None:
        _set(period, given.state)
    period.starts_on, period.ends_on = given.starts_on, given.ends_on
    db.flush()
    _log(db, actor, troupe, thing, "corrected", period)
    return True


def remove(db: Session, actor: User, troupe: Troupe, thing: Thing, period_id: uuid.UUID) -> bool:
    """Take out a wrong period, leaving a gap. False if it is not there."""
    period = _own(_hold(db, thing), period_id)
    if period is None:
        return False
    if period.ends_on is None:
        raise conflict("That is how it is now, not a past one.")
    db.delete(period)
    db.flush()
    _log(db, actor, troupe, thing, "took out", period)
    return True


def put_back(
    db: Session, actor: User, troupe: Troupe, area: MapArea, borders: Sequence[Given]
) -> None:
    """Give a claim drawn again, an Undo of rubbing it out, the borders it had: its older
    ones, and when the one it has now began."""
    [drawn] = _rows(db, area)
    # Not filled in anew by today's changes: it was there before.
    drawn.recorded_at = None
    for given in borders:
        if given.ends_on is None:
            change(db, actor, troupe, area, drawn.id, Given(given.starts_on, None))
    for given in borders:
        if given.ends_on is not None:
            add(db, actor, troupe, area, given)


def checked_people(
    db: Session, troupe: Troupe, thing: Thing, people: Sequence[Person]
) -> tuple[Person, ...]:
    """The holders staff give: characters of the troupe, those who left it or retired
    among them, or names in words. One deleted since is a name."""
    most = 2 if isinstance(thing, Location) else 50
    if not 1 <= len(people) <= most:
        raise unprocessable("Say who held it.")
    known = {
        c.id: c
        for c in db.scalars(select(Character).where(Character.id.in_([p.id for p in people])))
    }
    ever = set(
        db.scalars(
            select(TroupeMembership.character_id).where(
                TroupeMembership.troupe_id == troupe.id,
                TroupeMembership.character_id.in_(known),
            )
        )
    )
    # Those its record names already stay.
    ever |= {p.id for r in _rows(db, thing) for p in _state(r).people if p.id}
    found: list[Person] = []
    for person in people:
        character = known.get(person.id) if person.id else None
        if character is not None:
            if character.id not in ever and troupe.id not in (
                character.home_troupe_id,
                character.owner_troupe_id,
            ):
                raise unprocessable("Choose one of the troupe's characters, or give a name.")
            found.append(Person(character.id, character.name))
        elif name := " ".join(person.name.split()):
            found.append(Person(None, name))
        else:
            raise unprocessable("Say who held it.")
    if not isinstance(thing, Location):
        found.sort(key=lambda p: str(p.id or ""))
    return tuple(found)


def _log(
    db: Session, actor: User, troupe: Troupe, thing: Thing, did: str, period: PlacePeriod
) -> None:
    held = words(troupe, _state(period))
    dates = _dates(period.starts_on, period.ends_on)
    change = f"{did} {held}, {dates}" if held else f"{did} {dates}"
    if isinstance(thing, Location):
        audit.record(
            db,
            actor,
            "location.past_changed",
            troupe_id=troupe.id,
            location=thing.name,
            location_id=str(thing.id),
            change=change,
        )
    elif isinstance(thing, FeedingTerritory):
        audit.record(
            db,
            actor,
            "house.territory_past_changed",
            troupe_id=troupe.id,
            name=thing.name,
            change=change,
        )
    else:
        from horatio.maps import claim_words  # imports this module

        audit.record(
            db,
            actor,
            "map.claim_past_changed",
            troupe_id=troupe.id,
            map=db.get_one(Map, thing.map_id).name,
            claim=claim_words(db, thing),
            change=change,
        )
