"""News stories on the map, where they happened (#1639).

A troupe's news story (horatio.posts) can have one place: a point on one of the troupe's
maps, tapped there or found from an address on a real-world map. It is given as the story
is written, by whoever writes it: a narrator with their proposal too, which puts nothing
on a map until a storyteller publishes it. A story without one is as it ever was.

Who sees it on the map is horatio.maps' to say (`maps.sees_story`), as for everything
there; this module says which stories have a place, and when each is there. An
announcement has no place, and what isn't published is on nobody's map, staff's
included: they have it on the News desk. The troupe's switch (`Troupe.map_news`) is off
until staff turn it on, and while it is off no story is on anyone's map.

On the map a story counts from the day it is published, by the troupe's clock, or from
the day staff give, such as one in 1994. It fades from that day, evenly, over as many
days as the troupe says (`Troupe.map_news_days`), or the story, and then leaves the
map: `dates` gives all that as `map_dates.Dates`, which can be asked about any day. One
that doesn't fade stays until its story or its place is taken away.
"""

import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import address_lookups, map_placement, troupe_zones
from horatio.map_dates import Dates
from horatio.models import Map, MapTileArea, NewsAgency, NewsPlace, Post, Troupe

TAP = "tap the map where it happened."
NOT_FOUND = f"OpenStreetMap doesn't know this address. Check it, or {TAP}"
OUTSIDE = f"That address is outside this map. Check it, or {TAP}"
BUSY = f"Many addresses are being looked up just now. Try again in a minute, or {TAP}"
FAILED = f"The address couldn't be looked up just now. Try again later, or {TAP}"
UNAVAILABLE = f"Addresses can't be looked up on this server. Instead, {TAP}"


@dataclass(frozen=True)
class Story:
    """A published story with a place, and when it is on the map."""

    post: Post
    agency: NewsAgency
    place: NewsPlace
    dates: Dates


def dates(troupe: Troupe, post: Post, place: NewsPlace) -> Dates:
    """When the story is on the map: from the day it counts from, fading evenly until it
    is gone; with no end if it doesn't fade."""
    starts = place.counts_from
    if starts is None and post.published_at is not None:
        starts = troupe_zones.rule_day(troupe, post.published_at)
    if starts is None or not place.fades:
        return Dates(starts_on=starts)
    days = place.fade_days or troupe.map_news_days
    days = min(days, (date.max - starts).days)
    return Dates(starts, starts + timedelta(days=days), days or None)


def on_map(db: Session, troupe: Troupe, the_map: Map) -> list[Story]:
    """The troupe's published stories with a place on the map, whatever their day, the
    newest first. Who sees which is `maps.sees_story`'s to say."""
    rows = db.execute(
        select(Post, NewsAgency, NewsPlace)
        .join(NewsPlace, NewsPlace.post_id == Post.id)
        .join(NewsAgency, Post.agency_id == NewsAgency.id)
        .where(
            NewsPlace.map_id == the_map.id,
            Post.troupe_id == troupe.id,
            Post.kind == "news",
            Post.status == "published",
        )
        .order_by(Post.published_at.desc(), Post.id)
    )
    found = [Story(post, agency, place, dates(troupe, post, place)) for post, agency, place in rows]
    return sorted(found, key=lambda s: s.dates.starts_on or date.min, reverse=True)


def places(db: Session, posts: Iterable[Post]) -> dict[uuid.UUID, tuple[NewsPlace, Map]]:
    """The places these posts have, each with its map, by post."""
    rows = db.execute(
        select(NewsPlace, Map)
        .join(Map, NewsPlace.map_id == Map.id)
        .where(NewsPlace.post_id.in_([p.id for p in posts]))
    )
    return {place.post_id: (place, the_map) for place, the_map in rows}


# --- giving a story its place -----------------------------------------------------------


@dataclass(frozen=True)
class PlaceSpec:
    """A story's place, as whoever writes it gives it."""

    map_id: uuid.UUID
    x: float
    y: float
    address: str = ""
    counts_from: date | None = None
    fades: bool = True
    fade_days: int | None = None


Change = Literal["placed", "place_changed", "place_removed"]


def set_place(db: Session, post: Post, spec: PlaceSpec | None) -> Change | None:
    """Give the story its place, change it, or with None take it away: which of them it
    did, if any. The point has been checked (horatio.api.map_news.checked)."""
    place = db.scalar(select(NewsPlace).where(NewsPlace.post_id == post.id))
    if spec is None:
        if place is None:
            return None
        db.delete(place)
        db.flush()
        return "place_removed"
    change: Change = "placed" if place is None else "place_changed"
    if place is None:
        place = NewsPlace(post_id=post.id)
        db.add(place)
    elif spec == spec_of(place):
        return None
    place.map_id, place.x, place.y = spec.map_id, spec.x, spec.y
    place.address, place.counts_from = spec.address, spec.counts_from
    place.fades, place.fade_days = spec.fades, spec.fade_days if spec.fades else None
    db.flush()
    return change


def spec_of(place: NewsPlace) -> PlaceSpec:
    return PlaceSpec(
        map_id=place.map_id,
        x=place.x,
        y=place.y,
        address=place.address,
        counts_from=place.counts_from,
        fades=place.fades,
        fade_days=place.fade_days,
    )


# --- from an address --------------------------------------------------------------------


@dataclass(frozen=True)
class Found:
    """Where an address is on a real-world map, or why it can't be put there."""

    result: Literal["found", "not_found", "outside", "failed", "busy", "unavailable"]
    x: float | None = None
    y: float | None = None
    # OpenStreetMap's name for the place found.
    place: str | None = None
    message: str | None = None


def covers(db: Session, the_map: Map, lon: float, lat: float) -> bool:
    """Whether a real-world map shows the point: inside its tiles, and its own bounds."""
    tiles = db.get(MapTileArea, the_map.tile_area_id) if the_map.tile_area_id else None
    return (
        tiles is not None
        and tiles.west <= lon <= tiles.east
        and tiles.south <= lat <= tiles.north
        and map_placement.inside(db, the_map, lon, lat)
    )


def from_address(db: Session, map_id: uuid.UUID, address: str) -> Found | None:
    """Where the address is on the map, by the one address lookup Horatio has
    (horatio.address_lookups), which keeps its limits and what it found; None if the map
    was deleted as it was asked. It commits before it waits its turn."""
    lookup = address_lookups.look_up(db, address)
    the_map = db.get(Map, map_id)
    if the_map is None:
        return None
    if lookup.result == "found" and lookup.longitude is not None and lookup.latitude is not None:
        if not covers(db, the_map, lookup.longitude, lookup.latitude):
            return Found("outside", place=lookup.place, message=OUTSIDE)
        return Found("found", lookup.longitude, lookup.latitude, lookup.place)
    if lookup.result == "not_found":
        return Found("not_found", message=NOT_FOUND)
    if lookup.result == "busy":
        return Found("busy", message=BUSY)
    if lookup.result == "unavailable":
        return Found("unavailable", message=UNAVAILABLE)
    return Found("failed", message=FAILED)
