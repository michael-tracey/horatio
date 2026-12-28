"""Where a news story happened (horatio.map_news, #1639): its place, as the post's routes
(horatio.api.posts) take and give it, and finding one from an address on a real-world map."""

import uuid
from datetime import date
from typing import Literal

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from horatio import address_lookups, map_news, maps
from horatio.api.maps import Coordinates, MapKind, read_map
from horatio.api.routing import APIRouter
from horatio.api.world_maps import AddressIn
from horatio.auth.deps import CurrentUser, DbSession
from horatio.map_dates import MOST_FADE
from horatio.models import Map, NewsPlace, Post, Troupe
from horatio.permissions import TroupeAction, require_troupe_action
from horatio.sheets import unprocessable

router = APIRouter(tags=["maps"])


class StoryPlaceIn(BaseModel):
    """Where a story happened: a point on one of the troupe's maps."""

    map_id: uuid.UUID
    # As a pin's: fractions of a picture, or longitude and latitude.
    point: Coordinates
    # The address it was found from, on a real-world map; empty if it was tapped.
    address: str = Field(default="", max_length=address_lookups.LONGEST)
    # The day it counts from on the map; None: the day it is published.
    counts_from: date | None = None
    # Whether it fades from the map, and over how many days; None: the troupe's.
    fades: bool = True
    fade_days: int | None = Field(default=None, ge=1, le=MOST_FADE)


class StoryPlaceOut(StoryPlaceIn):
    # Its map's name.
    map: str


class StoryAddressOut(BaseModel):
    result: Literal["found", "not_found", "outside", "failed", "busy", "unavailable"]
    # Where it is, once found on this map: longitude and latitude.
    point: Coordinates | None
    # OpenStreetMap's name for the place found.
    place: str | None
    # Why it can't be put on the map, to show beside the address.
    message: str | None
    # What a place found must credit.
    credit: str


def place_out(place: NewsPlace, the_map: Map) -> StoryPlaceOut:
    return StoryPlaceOut(
        map_id=place.map_id,
        map=the_map.name,
        point=(place.x, place.y),
        address=place.address,
        counts_from=place.counts_from,
        fades=place.fades,
        fade_days=place.fade_days,
    )


def set_place(
    db: Session, troupe: Troupe, post: Post, given: StoryPlaceIn | None
) -> map_news.Change | None:
    """Give the story the place, or take its place away, checking it: news alone has
    one, on one of the troupe's own maps, and a place it has already isn't questioned."""
    if given is None:
        return map_news.set_place(db, post, None)
    if post.kind != "news":
        raise unprocessable("Only a news story has a place on the map.")
    the_map = db.get(Map, given.map_id)
    if the_map is None or the_map.troupe_id != troupe.id:
        raise unprocessable("Choose one of the troupe's maps.")
    x, y = maps.checked_point(the_map, *given.point)
    spec = map_news.PlaceSpec(
        map_id=the_map.id,
        x=x,
        y=y,
        address=address_lookups.tidy(given.address),
        counts_from=given.counts_from,
        fades=given.fades,
        fade_days=given.fade_days if given.fades else None,
    )
    now = map_news.places(db, [post]).get(post.id)
    was = map_news.spec_of(now[0]) if now else None
    if spec.address and (
        was is None
        or (was.map_id, was.x, was.y, was.address) != (spec.map_id, spec.x, spec.y, spec.address)
    ):
        if the_map.kind != "world":
            raise unprocessable("An address is found on a real-world map only: tap this one.")
        if not map_news.covers(db, the_map, x, y):
            raise unprocessable(map_news.OUTSIDE)
    return map_news.set_place(db, post, spec)


@router.post("/maps/{map_id}/story-address")
def find_story_address(
    map_id: uuid.UUID, body: AddressIn, db: DbSession, user: CurrentUser
) -> StoryAddressOut:
    """Where an address is on a real-world map, for a news story written by the troupe's
    staff. Not found, outside the map, and a failure are answers too, each with words to
    show. Nothing is saved but what the lookup keeps."""
    the_map, troupe, _ = read_map(db, user, map_id)
    require_troupe_action(db, user, troupe, TroupeAction.PROPOSE_NEWS)
    kind: MapKind = the_map.kind  # type: ignore[assignment]  # checked by the database
    if kind != "world":
        raise unprocessable("An address is found on a real-world map only: tap this one.")
    found = map_news.from_address(db, map_id, body.address)
    db.commit()
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such map.")
    # Asked again, as the lookup may have taken a while.
    _, troupe, _ = read_map(db, user, map_id)
    require_troupe_action(db, user, troupe, TroupeAction.PROPOSE_NEWS)
    return StoryAddressOut(
        result=found.result,
        point=(found.x, found.y) if found.x is not None and found.y is not None else None,
        place=found.place,
        message=found.message,
        credit=address_lookups.CREDIT,
    )
