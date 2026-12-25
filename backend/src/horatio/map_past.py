"""A troupe's map through time (#1640): what was on it on each day before today, for the date
slider and Play.

`of` answers for every day at once. Each thing on the map comes as one or more **spans**,
from a day until another, over which it looked the same: a claim with the border and the
claimant it had (horatio.place_history), a territory with who held it, a location and a
labelled point while they were there, a news story from its day until it had faded. So the
screen asks once for a map, and moves through the days by itself.

**Who sees what** is horatio.maps' to say, asked of each span as of a day in it
(`maps.looking_back`, `maps.saw_claim`, `maps.sees_control`). It asks nothing of whether they
may look back at all: `maps.may_look_back` comes first. A span ends only where something its
viewer is sent changes, so a day on which something changed that they may not know of isn't
told by it. Who controlled a location is staff's alone (#1655): theirs has a new span where
it changed hands, and nobody else's does. Today isn't here, nor any day to come, for staff
either: today's map is horatio.maps', and what is planned is on it for staff alone.

**What isn't known isn't said.** A thing with no dates was always there. Only what Horatio
keeps through time is as it was that day; a name, a territory's shape and a pin's spot are
today's. What is only true today is left out (horatio.api.map_past): a territory's size and
who may feed there, a game to come, that a location is the viewer's own, the quests under
way there, and a place's description and picture. A controller's clan is said only from the
day it is known (horatio.map_control). A claim on a day its border isn't known isn't drawn,
and a territory on a day no one is known to have held it says nothing of its holder.
"""

import uuid
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from datetime import date, timedelta

from sqlalchemy.orm import Session

from horatio import map_control, map_dates, map_news, maps, place_history, troupe_zones
from horatio.models import FeedingTerritory, Location, Map, MapArea, MapPin, Troupe


@dataclass(frozen=True)
class AreaThen:
    area: MapArea
    territory: FeedingTerritory | None
    # A claim's border and claimant, or who held a territory, None for not known.
    held: place_history.State | None
    # A territory's: the domain it is in, while the viewer sees that then.
    domain: MapArea | None


@dataclass(frozen=True)
class PinThen:
    pin: MapPin
    location: Location | None
    layer: maps.Layer
    # Who controlled the location (`maps.sees_control`); None for nobody known to have, or
    # for a viewer who isn't told.
    control: map_control.Control | None


@dataclass(frozen=True)
class Span[T]:
    """Something as it was over some days: from `since`, None for as far back as anyone
    looks, until `until`, the first day it wasn't so, None for still so yesterday."""

    since: date | None
    until: date | None
    what: T


@dataclass(frozen=True)
class Past:
    # The troupe's today: every span is of days before it.
    today: date
    areas: list[Span[AreaThen]]
    pins: list[Span[PinThen]]
    stories: list[Span[map_news.Story]]

    @property
    def earliest(self) -> date | None:
        """The earliest day anything here is known to have changed: the first it was there,
        or the last before it went. None where nothing did. Read from what the viewer is
        sent, so it tells of nothing else."""
        days = [
            s.since or (s.until and s.until - timedelta(days=1))
            for s in (*self.areas, *self.pins, *self.stories)
        ]
        return min((d for d in days if d is not None), default=None)


def _spans[T](
    changes: Iterable[date | None], today: date, on: Callable[[date], T | None]
) -> list[Span[T]]:
    """What `on` says of the days before today, which changes only on the `changes`."""
    # The very first day there is has none before it to ask about.
    marks = sorted({d for d in changes if d is not None and date.min < d < today})
    found: list[Span[T]] = []
    for since, until in zip([None, *marks], [*marks, None], strict=True):
        what = on(since or (until or today) - timedelta(days=1))
        if what is None:
            continue
        if found and found[-1].until == since and found[-1].what == what:
            found[-1] = Span(found[-1].since, until, what)
        else:
            found.append(Span(since, until, what))
    return found


def of(db: Session, who: maps.Viewer, the_map: Map) -> Past:
    """The map on every day before today, as `who` may see it (`maps.may_look_back`)."""
    troupe = db.get_one(Troupe, the_map.troupe_id)
    every = maps.everything(db, who, the_map)
    history = place_history.of_map(db, the_map)
    claims = {a.id: a for a, _ in every.areas if a.kind == "claim"}
    # Who controlled each location, for who may be told: empty for everyone else, so that
    # nothing below, a span's days among it, can tell them.
    controlled: dict[uuid.UUID, Sequence[place_history.Period]] = {}
    if maps.sees_control(who):
        controlled = {loc.id: history.periods.get(loc.id, ()) for _, loc in every.pins if loc}
    held_by = {p.id for ps in controlled.values() for t in ps for p in t.state.people if p.id}
    known = map_control.clans(db, troupe, held_by)

    def changes(area: MapArea) -> list[date | None]:
        periods = history.periods.get(area.territory_id or area.id, ())
        kept = [d for p in periods for d in (p.reaches, p.ends_on)]
        return [area.starts_on, area.ends_on, *kept]

    def saw_claim(then: maps.Viewer, claim: MapArea) -> place_history.State | None:
        period = history.at(claim.id, then.today)
        state = period.state if period else None
        return state if maps.saw_claim(then, the_map, claim, state and state.claim) else None

    def area_spans(area: MapArea, territory: FeedingTerritory | None) -> list[Span[AreaThen]]:
        # A territory off the list was on it until that day.
        off = territory.archived_at if territory else None
        listed_to = troupe_zones.rule_day(troupe, off) if off else None
        domain = claims.get(area.domain_id) if area.domain_id else None

        def on(day: date) -> AreaThen | None:
            then = maps.looking_back(who, day)
            if area.kind == "claim":
                state = saw_claim(then, area)
                return AreaThen(area, None, state, None) if state else None
            if not maps.current(area, day) or not maps.sees_area(then, the_map, area, territory):
                return None
            if listed_to is not None and day >= listed_to:
                return None
            period = history.at(territory.id, day) if territory else None
            within = domain if domain is not None and saw_claim(then, domain) else None
            return AreaThen(area, territory, period.state if period else None, within)

        marks = [*changes(area), listed_to, *(changes(domain) if domain is not None else [])]
        return _spans(marks, who.today, on)

    def pin_spans(pin: MapPin, location: Location | None) -> list[Span[PinThen]]:
        dated = location or pin
        periods = controlled.get(location.id, ()) if location else ()

        def control(day: date) -> map_control.Control | None:
            held = next((p for p in periods if p.at(day)), None)
            return map_control.control(held.state, held.starts_on, known, day) if held else None

        def on(day: date) -> PinThen | None:
            then = maps.looking_back(who, day)
            if not map_dates.there(dated, day) or not maps.sees_pin(then, pin, location):
                return None
            return PinThen(pin, location, maps.layer(then, location), control(day))

        year = location.elysium_since if location else None
        elysium = date(year, 1, 1) if year else None
        hands = [d for p in periods for d in (p.reaches, p.ends_on)]
        people = {p.id for t in periods for p in t.state.people if p.id}
        clans = [clan.since for i, clan in known.items() if i in people]
        return _spans([dated.starts_on, dated.ends_on, elysium, *hands, *clans], who.today, on)

    def story_spans(story: map_news.Story) -> list[Span[map_news.Story]]:
        def on(day: date) -> map_news.Story | None:
            there = map_dates.there(story.dates, day)
            return story if there and maps.sees_story(maps.looking_back(who, day), story) else None

        return _spans([story.dates.starts_on, story.dates.ends_on], who.today, on)

    return Past(
        today=who.today,
        areas=[s for a, t in every.areas for s in area_spans(a, t)],
        pins=[s for p, loc in every.pins for s in pin_spans(p, loc)],
        stories=[s for story in every.stories for s in story_spans(story)],
    )
