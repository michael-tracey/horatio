"""A troupe's map through time (#1640; horatio.map_past), for the date slider and Play: one
answer for a map, holding what was on it on each day before today, so moving through the
days asks for nothing more. For staff, and for players where the troupe lets them
(horatio.maps.may_look_back); refused to them otherwise. What each may see of a day is
horatio.maps' to say, and nothing else is sent. Who controlled a location is sent to the
staff who keep the troupe's locations alone (#1655)."""

import uuid
from datetime import date

from fastapi import HTTPException, status
from pydantic import BaseModel

from horatio import clan_colours, map_dates, map_news, map_past, maps, place_history
from horatio.api.maps import (
    DatesOut,
    MapAreaOut,
    MapPinOut,
    MapStoryOut,
    TerritoryHolderOut,
    claimed_out,
    control_out,
    kept_map,
    read_map,
)
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import Map, Troupe, User

router = APIRouter(tags=["maps"])

NOT_SHOWN = "This troupe doesn't let its players look back through its maps."


class SpanOut(BaseModel):
    """Something on the map as it was over some days."""

    # From this day; None for as far back as anyone looks.
    since: date | None
    # Until this day, the first it wasn't so; None for still so yesterday.
    until: date | None
    # The day it began to fade, evenly until its `ends_on`; None where it doesn't, or
    # hadn't yet by yesterday. `faded` is 0 in each answer: it is another each day.
    fades_from: date | None


class AreaSpanOut(SpanOut):
    area: MapAreaOut


class PinSpanOut(SpanOut):
    pin: MapPinOut


class StorySpanOut(SpanOut):
    story: MapStoryOut


class MapPastOut(BaseModel):
    """What was on a map on every day before today, as the viewer may see it. A thing was
    there on the days of its spans, and looked as each says."""

    # The earliest day anything in it is known to have changed; None where nothing is, and
    # the map has no past to look back through.
    earliest: date | None
    # Today on the troupe's clock, when the map is as GET /maps/{map_id} has it.
    today: date
    areas: list[AreaSpanOut]
    pins: list[PinSpanOut]
    stories: list[StorySpanOut]


def fading_since(who: maps.Viewer, thing: map_dates.Dated) -> date | None:
    """The day it began to fade, if it had by yesterday."""
    if thing.ends_on is None or not thing.fade_days:
        return None
    began = date.fromordinal(max(1, thing.ends_on.toordinal() - thing.fade_days))
    return began if began < who.today else None


def dates_then(who: maps.Viewer, thing: map_dates.Dated, *, claim: bool = False) -> DatesOut:
    """Its dates, as horatio.api.maps.dates_out tells them today: an end still to come is
    told a player only once it is fading. It was there on every day it is sent for."""
    told = who.staff or claim or map_dates.ended(thing, who.today) or fading_since(who, thing)
    return DatesOut(
        starts_on=thing.starts_on,
        ends_on=thing.ends_on if told else None,
        when="now",
        fade_days=thing.fade_days if who.staff else None,
        faded=0,
    )


def holder_then(troupe: Troupe, state: place_history.State) -> TerritoryHolderOut:
    """Who held a feeding territory: one character's was a personal domain."""
    words = place_history.words(troupe, state)
    ids = [p.id for p in state.people if p.id is not None]
    if state.kind == "people" and len(state.people) == 1 and ids:
        return TerritoryHolderOut(
            kind="character", clan="", character_id=ids[0], words=words, colour=None
        )
    if state.kind == "people":
        return TerritoryHolderOut(
            kind="named",
            clan="",
            character_id=None,
            words=words,
            colour=None,
            held_by=words,
            holder_ids=ids,
        )
    return TerritoryHolderOut(
        kind="clan" if state.kind == "clan" else "rack",
        clan=state.clan,
        character_id=None,
        words=words,
        colour=clan_colours.COLOURS.of(troupe, state.clan) if state.kind == "clan" else None,
    )


def area_then(who: maps.Viewer, troupe: Troupe, then: map_past.AreaThen) -> MapAreaOut:
    """The area as it was. A territory's size and area, and who may feed there, aren't kept
    through time, so they aren't told."""
    area, territory, held = then.area, then.territory, then.held
    claim = held.claim if held else None
    points = held.points if held and held.points is not None else area.points
    # One off the list now has no record there to open.
    listed = territory is not None and territory.archived_at is None
    return MapAreaOut(
        id=area.id,
        kind=area.kind,  # type: ignore[arg-type]  # checked by the database
        name=area.name or (territory.name if territory else ""),
        points=[(p[0], p[1]) for p in points],
        claimant=claimed_out(troupe, held) if held and claim else None,
        public=claim.public if claim else area.public,
        **dates_then(who, area, claim=claim is not None),
        current=claim is not None,
        territory_id=area.territory_id if listed else None,
        territory_archived=False,
        holder=holder_then(troupe, held) if held and not claim else None,
        domain_id=then.domain.id if then.domain else None,
        notes=area.notes if who.staff else "",
    )


def pin_then(who: maps.Viewer, troupe: Troupe, then: map_past.PinThen) -> MapPinOut:
    """The pin as it was. That it is the viewer's own, or where a game is held, is of today,
    and so are its description and picture: a player isn't sent those of what has ended. The
    quests under way there are of today too, so staff aren't sent them here."""
    pin, location = then.pin, then.location
    return MapPinOut(
        id=pin.id,
        layer=then.layer,
        location_id=pin.location_id,
        name=location.name if location else pin.label,
        x=pin.x,
        y=pin.y,
        venue=False,
        mine=False,
        public=pin.public,
        auto=False,
        placed_from="",
        locked=pin.locked,
        movable=False,
        notes=pin.notes if who.staff else "",
        pin_type=location.pin_type if location else pin.pin_type,  # type: ignore[arg-type]
        description="",
        picture=None,
        details_shown=False,
        control=control_out(who, troupe, then.control),
        **dates_then(who, location or pin),
    )


def story_then(who: maps.Viewer, story: map_news.Story) -> MapStoryOut:
    return MapStoryOut(
        id=story.post.id,
        title=story.post.title,
        agency=story.agency.name,
        colour=story.agency.colour,
        x=story.place.x,
        y=story.place.y,
        **dates_then(who, story.dates),
    )


def past_out(db: DbSession, who: maps.Viewer, troupe: Troupe, the_map: Map) -> MapPastOut:
    """The map's past for `who`, or a refusal: nothing of it is told to anyone else."""
    if not maps.may_look_back(who):
        raise HTTPException(status.HTTP_403_FORBIDDEN, NOT_SHOWN)
    past = map_past.of(db, who, the_map)
    return MapPastOut(
        earliest=past.earliest,
        today=past.today,
        areas=[
            AreaSpanOut(
                since=s.since,
                until=s.until,
                fades_from=fading_since(who, s.what.area),
                area=area_then(who, troupe, s.what),
            )
            for s in past.areas
        ],
        pins=[
            PinSpanOut(
                since=s.since,
                until=s.until,
                fades_from=fading_since(who, s.what.location or s.what.pin),
                pin=pin_then(who, troupe, s.what),
            )
            for s in past.pins
        ],
        stories=[
            StorySpanOut(
                since=s.since,
                until=s.until,
                fades_from=fading_since(who, s.what.dates),
                story=story_then(who, s.what),
            )
            for s in past.stories
        ],
    )


@router.get("/maps/{map_id}/past")
def read_past(map_id: uuid.UUID, db: DbSession, user: CurrentUser) -> MapPastOut:
    """What was on the map on every day before today: all of it for running staff, who
    alone have it until the troupe lets its players look back; and for them, what the
    troupe could see that day."""
    the_map, troupe, who = read_map(db, user, map_id)
    return past_out(db, who, troupe, the_map)


@router.get("/maps/{map_id}/as/{user_id}/past")
def read_past_as_player(
    map_id: uuid.UUID, user_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> MapPastOut:
    """The answer one of the troupe's members gets to that as a player (#1625), for its
    running staff: refused where theirs is."""
    the_map, troupe, _ = kept_map(db, user, map_id)
    member = db.get(User, user_id)
    who = maps.as_player(db, member, troupe) if member else None
    if who is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such member of this troupe.")
    return past_out(db, who, troupe, the_map)
