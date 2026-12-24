"""A location's pins from its address (horatio.map_placement, #1523), as its form shows
them: what looking its address up said, "place it by hand" when it wasn't found, the
maps it isn't on yet, and "Place from the new address" where its pin was moved by hand
before the address changed. For the troupe's running staff, and for the player whose
character's Haven it is or who controls it; to anyone else it isn't there."""

import uuid
from typing import Literal

from fastapi import HTTPException, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from horatio import address_lookups, map_dates, map_placement, maps
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import Location, Map, Troupe, User

router = APIRouter(tags=["maps"])

LookupState = Literal["", "waiting", "found", "not_found", "outside", "failed", "busy"]


class PlacementMapOut(BaseModel):
    id: uuid.UUID
    name: str
    kind: Literal["image", "world"]


class PlacementOut(BaseModel):
    location_id: uuid.UUID
    troupe_id: uuid.UUID
    # What looking its address up last said: '' for nothing to say (no address, not a
    # Haven or a player's location, no real-world map, or world maps off here),
    # waiting while it is looked up in the background, found, not_found, outside
    # (found, on none of the troupe's maps), failed or busy.
    lookup: LookupState
    # The words for it, for the form; empty when there's nothing to say.
    message: str
    # The real-world map to place it on by hand, when its address can't place it: the
    # first where the viewer may put it.
    by_hand: PlacementMapOut | None
    # The maps it has no pin on yet, where the viewer may place it by hand: a Haven on
    # a picture map, above all.
    unplaced: list[PlacementMapOut]
    # Real-world maps whose pin was placed or moved by hand, or locked, before its
    # address changed, where the viewer may move it: offered "Place from the new
    # address" once the new one is found.
    moved: list[PlacementMapOut]


def map_ref(the_map: Map) -> PlacementMapOut:
    return PlacementMapOut(id=the_map.id, name=the_map.name, kind=the_map.kind)  # type: ignore[arg-type]


def seen_location(
    db: Session, user: User, location_id: uuid.UUID
) -> tuple[Location, Troupe, maps.Viewer]:
    """The location, for its troupe's running staff or its own player."""
    location = db.get(Location, location_id)
    troupe = db.get(Troupe, location.troupe_id) if location else None
    who = maps.viewer(db, user, troupe) if troupe else None
    if (
        location is None
        or troupe is None
        or who is None
        or not (who.staff or (who.owns(location) and map_dates.there(location, who.today)))
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such location.")
    return location, troupe, who


def by_hand(db: Session, who: maps.Viewer, world: list[Map], location: Location) -> Map | None:
    """The first real-world map where the viewer may put the location's pin by hand,
    or move the one there."""
    for the_map in world:
        pin = map_placement.pin_on(db, the_map, location)
        if pin is None and maps.may_place(who, the_map, location):
            return the_map
        if pin is not None and maps.may_move(who, the_map, pin, location):
            return the_map
    return None


def placement_out(db: Session, who: maps.Viewer, location: Location) -> PlacementOut:
    troupe_maps = maps.listed(db, db.get_one(Troupe, location.troupe_id))
    unplaced = [
        m
        for m in troupe_maps
        if map_placement.pin_on(db, m, location) is None and maps.may_place(who, m, location)
    ]
    world = [m for m in troupe_maps if m.kind == "world"]
    hand = by_hand(db, who, world, location)
    state = location.address_lookup if address_lookups.available() and world else ""
    moved = (
        [
            map_ref(m.map)
            for m in map_placement.moved(db, location)
            if maps.may_move(who, m.map, m.pin, location)
        ]
        if state == "found"
        else []
    )
    return PlacementOut(
        location_id=location.id,
        troupe_id=location.troupe_id,
        lookup=state,  # type: ignore[arg-type]
        message=map_placement.MESSAGES.get(state, ""),
        by_hand=map_ref(hand) if hand else None,
        unplaced=[map_ref(m) for m in unplaced],
        moved=moved,
    )


@router.get("/locations/{location_id}/placement")
def read_placement(location_id: uuid.UUID, db: DbSession, user: CurrentUser) -> PlacementOut:
    """Where the location is on the troupe's maps, as its form shows it: for staff, and
    for the player whose Haven or location it is."""
    location, _, who = seen_location(db, user, location_id)
    return placement_out(db, who, location)


@router.post("/locations/{location_id}/placement/from-address")
def place_from_address(location_id: uuid.UUID, db: DbSession, user: CurrentUser) -> PlacementOut:
    """Place from the new address: its pins on real-world maps that were moved by hand
    before its address changed go where the new address is, and follow it again. Only
    those the viewer may move; a locked one stays, for a player."""
    location, _, who = seen_location(db, user, location_id)
    pins = [
        m.pin
        for m in map_placement.moved(db, location)
        if maps.may_move(who, m.map, m.pin, location)
    ]
    if not pins or not map_placement.from_address(db, location, pins):
        raise HTTPException(
            status.HTTP_409_CONFLICT, "There's no pin to place from the new address."
        )
    db.commit()
    return placement_out(db, who, location)
