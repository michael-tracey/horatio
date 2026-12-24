"""Players' pins placed from their addresses (#1523, part of #1518's domain maps): on
each of a troupe's real-world maps, a pin for every Haven, and for every location a
player's character controls, alone or jointly, where its address is.

- **When.** Whenever such a location is saved with a new address, or becomes a Haven
  or a player character's; and for those already on the list when a real-world map is
  first made (`set_up`). Only while world maps are switched on
  (horatio.address_lookups.available), and only for a troupe with a real-world map.
- **In the background.** Looking an address up waits its turn for Nominatim, a second
  or more (horatio.address_lookups), and saving a Haven never waits for it. An address
  looked up before is placed straight away, from what was kept; any other marks the
  location `waiting` (Location.address_lookup), and a job in a thread of the API
  looks them up one at a time once the save is committed, as horatio.map_tiles does
  its areas. What it found is kept on the location, for its form to say: found, not
  found, outside every map, failed or busy, the last three with "place it by hand".
  A restart takes up the ones left waiting (`resume`).
- **Moved pins stay moved.** A pin placed from the address follows it (MapPin.auto):
  a new address moves it. One placed or moved by hand, or locked by staff, stays
  where it is; if the address changes after, the form says so and offers "Place
  from the new address" (`from_address`).
- **Only where it fits.** A map with an area (its bounds, else its tiles' box) gets
  only the pins inside it: "the city" and "outside the city" each get their own.

Other locations (Elysiums, staff's Stock Locations) are placed by staff, by hand.
"""

import logging
import threading
import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import event, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from horatio import address_lookups, fetching, map_dates, troupe_zones
from horatio.map_tiles import Box
from horatio.models import Character, Location, Map, MapPin, MapTileArea, Troupe

log = logging.getLogger(__name__)

# What a location's last lookup said (Location.address_lookup).
STATES = ("", "waiting", "found", "not_found", "outside", "failed", "busy")
# A lookup that said one of these is tried again when the location is next saved.
AGAIN = ("failed", "busy")

MESSAGES = {
    "waiting": "Looking the address up to place it on the map…",
    "not_found": address_lookups.NOT_FOUND,
    "outside": "That address is outside the troupe's maps. Check it, or place it by hand.",
    "failed": (
        "The address couldn't be looked up just then. Save it again later to try again, "
        "or place it by hand."
    ),
    "busy": (
        "Many addresses were being looked up just then. Save it again in a minute to try "
        "again, or place it by hand."
    ),
}

# Marks a session that left a location waiting: its commit starts the job.
WAITING = "horatio.map_placement.waiting"


def key(address: str) -> str:
    return address_lookups.key(address)


# --- which locations follow their address -------------------------------------------------


def players_characters(db: Session, ids: Sequence[uuid.UUID | None]) -> set[uuid.UUID]:
    """Of these characters, the players' (PCs)."""
    wanted = {i for i in ids if i is not None}
    if not wanted:
        return set()
    return set(
        db.scalars(select(Character.id).where(Character.id.in_(wanted), Character.kind == "pc"))
    )


def follows(
    db: Session,
    haven_of_id: uuid.UUID | None,
    controller_id: uuid.UUID | None,
    joint_id: uuid.UUID | None,
) -> bool:
    """A Haven, or a location a player's character controls, alone or jointly: its pins
    are placed from its address."""
    return haven_of_id is not None or bool(players_characters(db, [controller_id, joint_id]))


def followed(
    db: Session,
    haven_of_id: uuid.UUID | None,
    controller_id: uuid.UUID | None,
    joint_id: uuid.UUID | None,
) -> bool:
    """Whether a location as it was before a save followed its address: never while
    addresses aren't looked up here, which spares the question."""
    return address_lookups.available() and follows(db, haven_of_id, controller_id, joint_id)


def location_follows(db: Session, location: Location) -> bool:
    """Whether its pins are placed from its address: not once it has ended (#1637), whose
    pins stay where they are."""
    if map_dates.ended(location, troupe_zones.rule_day(db.get(Troupe, location.troupe_id))):
        return False
    return follows(db, location.haven_of_id, location.controller_id, location.joint_id)


def world_maps(db: Session, troupe_id: uuid.UUID) -> list[Map]:
    return list(
        db.scalars(
            select(Map)
            .where(Map.troupe_id == troupe_id, Map.kind == "world")
            .order_by(Map.position, Map.created_at, Map.id)
        )
    )


# --- placing ------------------------------------------------------------------------------


def box(db: Session, the_map: Map) -> tuple[float, float, float, float] | None:
    """The part of the world a map covers, [west, south, east, north]: its bounds, else
    its tiles' box; None for the whole world."""
    if the_map.bounds:
        west, south, east, north = the_map.bounds
        return west, south, east, north
    if the_map.tile_area_id is not None:
        area = db.get(MapTileArea, the_map.tile_area_id)
        if area is not None:
            return area.west, area.south, area.east, area.north
    return None


def inside(db: Session, the_map: Map, lon: float, lat: float) -> bool:
    found = box(db, the_map)
    if found is None:
        return True
    west, south, east, north = found
    return west <= lon <= east and south <= lat <= north


def pin_on(db: Session, the_map: Map, location: Location) -> MapPin | None:
    return db.scalar(
        select(MapPin).where(MapPin.map_id == the_map.id, MapPin.location_id == location.id)
    )


def place(db: Session, location: Location, lookup: address_lookups.Lookup) -> None:
    """Put what looking its address up said on the location, and, if it was found, its
    pins on the troupe's real-world maps that it is inside: a new pin where it has none,
    and one that follows its address moved there. One placed or moved by hand, or
    locked, stays."""
    if lookup.result != "found":
        location.address_lookup = lookup.result if lookup.result in STATES else ""
        db.flush()
        return
    assert lookup.longitude is not None and lookup.latitude is not None
    lon, lat = lookup.longitude, lookup.latitude
    address = address_lookups.tidy(location.address)
    on_a_map = False
    for the_map in world_maps(db, location.troupe_id):
        if not inside(db, the_map, lon, lat):
            continue
        on_a_map = True
        pin = pin_on(db, the_map, location)
        if pin is None:
            db.add(
                MapPin(
                    map_id=the_map.id,
                    location_id=location.id,
                    x=lon,
                    y=lat,
                    auto=True,
                    placed_from=address,
                )
            )
        elif pin.auto and not pin.locked:
            pin.x, pin.y, pin.placed_from = lon, lat, address
    location.address_lookup = "found" if on_a_map else "outside"
    db.flush()


def look_up_soon(db: Session, location: Location) -> None:
    """Place the location's pins from its address: straight away from what was kept,
    if it was looked up before; else in the background, once this is committed."""
    kept = address_lookups.kept(db, location.address)
    if kept is not None:
        place(db, location, kept)
        return
    location.address_lookup = "waiting"
    db.info[WAITING] = True
    db.flush()


def saved(
    db: Session, location: Location, address_before: str | None, followed_before: bool
) -> None:
    """After a location is added or changed (horatio.locations.save): look a new
    address up, or one whose lookup failed, and place its pins from it. The pins of an
    address cleared stay where they are."""
    if not address_lookups.available() or not location_follows(db, location):
        return
    if not address_lookups.tidy(location.address):
        location.address_lookup = ""
        return
    changed = address_before is None or key(address_before) != key(location.address)
    if not (changed or not followed_before or location.address_lookup in AGAIN):
        return
    if not world_maps(db, location.troupe_id):
        location.address_lookup = ""
        return
    look_up_soon(db, location)


def set_up(db: Session, the_map: Map) -> None:
    """A real-world map first made: the pins of the troupe's Havens and players'
    locations already on its list, from their addresses."""
    if the_map.kind != "world" or not address_lookups.available():
        return
    for location in db.scalars(
        select(Location)
        .where(Location.troupe_id == the_map.troupe_id, Location.address != "")
        .order_by(Location.name, Location.id)
    ):
        if location.address_lookup == "waiting" or not location_follows(db, location):
            continue
        if address_lookups.tidy(location.address):
            look_up_soon(db, location)


def widened(db: Session, area_id: uuid.UUID, was: Box) -> None:
    """An area's tiles now reach further than `was` (horatio.map_tile_upkeep, #1604): on
    each map that shows it and has no bounds of its own, pin the Havens and players'
    locations found before at an address in the part that is new. No address is asked
    for, and a pin already there, or one removed from the part shown before, is left."""
    if not address_lookups.available():
        return
    for the_map in db.scalars(select(Map).where(Map.tile_area_id == area_id)).all():
        if the_map.bounds:
            continue
        for location in db.scalars(
            select(Location).where(Location.troupe_id == the_map.troupe_id, Location.address != "")
        ).all():
            if location.address_lookup == "waiting" or not location_follows(db, location):
                continue
            lookup = address_lookups.kept(db, location.address)
            if lookup is None or lookup.longitude is None or lookup.latitude is None:
                continue
            lon, lat = lookup.longitude, lookup.latitude
            before = was.west <= lon <= was.east and was.south <= lat <= was.north
            if before or not inside(db, the_map, lon, lat):
                continue
            # Its player or staff may be pinning it as this runs: theirs stays.
            db.execute(
                insert(MapPin)
                .values(
                    map_id=the_map.id,
                    location_id=location.id,
                    x=lon,
                    y=lat,
                    auto=True,
                    placed_from=address_lookups.tidy(location.address),
                )
                .on_conflict_do_nothing(index_elements=["map_id", "location_id"])
            )
            location.address_lookup = "found"
    db.flush()


# --- an address changed after its pin was moved ----------------------------------------------


@dataclass(frozen=True)
class Moved:
    """A pin put by hand, on a map, since whose placing the address changed."""

    map: Map
    pin: MapPin


def moved(db: Session, location: Location) -> list[Moved]:
    """Its pins on real-world maps that were placed or moved by hand, or locked, with
    another address than it has now: the ones a new address didn't move."""
    address = key(location.address)
    if not address:
        return []
    found: list[Moved] = []
    for the_map in world_maps(db, location.troupe_id):
        pin = pin_on(db, the_map, location)
        if (
            pin is not None
            and not (pin.auto and not pin.locked)
            and key(pin.placed_from) != address
        ):
            found.append(Moved(the_map, pin))
    return found


def from_address(db: Session, location: Location, pins: Sequence[MapPin]) -> int:
    """Put these pins, moved by hand, where the address now is, following it again:
    "Place from the new address". Returns how many moved: none if the address wasn't
    found, or is outside their maps."""
    lookup = address_lookups.kept(db, location.address)
    if lookup is None or lookup.result != "found":
        return 0
    assert lookup.longitude is not None and lookup.latitude is not None
    address = address_lookups.tidy(location.address)
    count = 0
    for pin in pins:
        the_map = db.get_one(Map, pin.map_id)
        if not inside(db, the_map, lookup.longitude, lookup.latitude):
            continue
        pin.x, pin.y = lookup.longitude, lookup.latitude
        pin.auto, pin.placed_from = True, address
        count += 1
    db.flush()
    return count


# --- the job --------------------------------------------------------------------------------

_runner = threading.Lock()
_running = False


@event.listens_for(Session, "after_commit")
def _committed(session: Session) -> None:
    if session.info.pop(WAITING, False):
        start()


@event.listens_for(Session, "after_rollback")
def _rolled_back(session: Session) -> None:
    session.info.pop(WAITING, None)


def start() -> None:
    """Look up the waiting locations' addresses in the background, unless that is under
    way. Tests replace fetching.launch to run it when they choose."""
    global _running
    if not address_lookups.available():
        return
    with _runner:
        if _running:
            return
        _running = True
    try:
        fetching.launch(place_waiting)
    except BaseException:
        with _runner:
            _running = False
        raise


def resume() -> None:
    """When the API starts: take up the locations a stop left waiting."""
    if not address_lookups.available():
        return
    with fetching.open_session() as db:
        waiting = db.scalar(
            select(Location.id).where(Location.address_lookup == "waiting").limit(1)
        )
    if waiting is not None:
        start()


def place_waiting() -> None:
    """The job: each waiting location in turn, until none is left."""
    global _running
    try:
        while True:
            # Under the lock, so a location left waiting as this finds none is not
            # missed: `start` waits, then sees this has stopped, and starts again.
            with _runner:
                with fetching.open_session() as db:
                    location_id = db.scalar(
                        select(Location.id)
                        .where(Location.address_lookup == "waiting")
                        .order_by(Location.updated_at, Location.id)
                        .limit(1)
                    )
                if location_id is None:
                    _running = False
                    return
            place_one(location_id)
    except BaseException:
        with _runner:
            _running = False
        raise


def place_one(location_id: uuid.UUID) -> None:
    with fetching.open_session() as db:
        location = db.get(Location, location_id)
        if location is None or location.address_lookup != "waiting":
            return
        address = location.address
        try:
            # Commits before it waits its turn, so the wait holds no connection.
            lookup = address_lookups.look_up(db, address)
            location = db.get(Location, location_id)
            if location is None or location.address_lookup != "waiting":
                db.commit()
                return
            if key(location.address) != key(address):
                # Changed as it was looked up: the new one's turn comes next.
                db.commit()
                return
            if lookup.result == "unavailable":
                location.address_lookup = ""
            else:
                place(db, location, lookup)
        except Exception:
            log.exception("Placing %s from its address", location_id)
            db.rollback()
            location = db.get(Location, location_id)
            if location is None:
                return
            location.address_lookup = "failed"
        db.commit()
