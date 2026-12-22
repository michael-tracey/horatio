"""Importing a troupe's locations from its spreadsheet (#1550): what
tools/import_locations.py sends, for the custodian with custodian access on.

The script reads the sheet, matches its names to the troupe's characters and
locations, and lets the custodian choose; this saves what it chose, one location at a
time, by the rules staff's changes keep (horatio.locations.save), and in the same log.
So an import is only what staff could have typed in, with three differences:

- **Going over a control limit is noted, not refused**, whatever the troupe sets: the
  sheet is what the troupe has already, and staff see it as they do in a troupe that
  notes it (`location.over_limit`).
- **A conglomerate is named**, not given by id: one of the troupe's locations, or one
  added earlier in the same import. One the troupe hasn't, or a troupe with
  conglomerates switched off, leaves it out, and says so.
- **A pin** goes where the sheet's latitude and longitude say, on the troupe's main
  map, if that is a real-world map: placed by the custodian, so it no longer follows
  its address (horatio.map_placement). Without them, its address places it as it
  places any other location's.

Each location is saved, or refused with the reason, on its own: one refused leaves
the rest. A dry run does it all and then undoes it, so it says what would happen.
"""

import uuid
from dataclasses import dataclass, field, replace
from typing import Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import locations, map_placement, maps
from horatio.models import Character, Location, Map, Troupe, User

# What going over a control limit does in an import.
LIMIT = "note"


@dataclass(frozen=True)
class Pin:
    lat: float
    lon: float


@dataclass
class Row:
    """One location from the sheet: the fields it gives (as horatio.locations.Draft
    has them, those left out staying as they are on a change), the location it
    changes, its conglomerate by name, and where its pin goes."""

    fields: dict[str, Any]
    id: uuid.UUID | None = None
    # Its conglomerate's name; "" for none; None to leave it as it is.
    parent: str | None = None
    pin: Pin | None = None


@dataclass
class Done:
    name: str
    id: uuid.UUID | None
    # added, changed, unchanged or failed
    result: str
    # What changed, or why it failed.
    detail: str = ""
    warnings: list[str] = field(default_factory=list[str])


def main_map(db: Session, troupe: Troupe) -> Map | None:
    return db.scalar(select(Map).where(Map.troupe_id == troupe.id, Map.main))


def named(db: Session, troupe: Troupe, name: str) -> Location | None:
    return db.scalar(select(Location).where(Location.troupe_id == troupe.id, Location.name == name))


def haven_rating(db: Session, fields: dict[str, Any]) -> int:
    """A Haven's rating when the sheet gives none: its owner's dots of Haven, as a
    player's own Haven is rated (horatio.locations.save_own_haven)."""
    owner_id = fields.get("haven_of_id")
    owner = db.get(Character, owner_id) if owner_id else None
    dots = locations.rating_of(db, owner, "backgrounds", locations.HAVEN) if owner else 0
    return min(max(dots, 1), 5)


def parent_of(
    db: Session, troupe: Troupe, row: Row, planned: set[str], warnings: list[str]
) -> tuple[bool, uuid.UUID | None]:
    """Whether the row sets its conglomerate, and to what. `planned` names those that
    earlier parts of a dry run would add, which aren't there to be found."""
    if row.parent is None:
        return False, None
    name = locations.tidy(row.parent)
    if not name:
        return True, None
    if not locations.rules_for(db, troupe).on("conglomerates"):
        warnings.append(
            f"Its conglomerate, {name}, is left out: conglomerates are switched off in this"
            " troupe's house rules."
        )
        return False, None
    parent = named(db, troupe, name)
    if parent is None:
        if name not in planned:
            warnings.append(f"Its conglomerate, {name}, isn't one of the troupe's locations.")
        return False, None
    return True, parent.id


def placed(
    db: Session, user: User, troupe: Troupe, the_map: Map | None, location: Location, pin: Pin
) -> tuple[bool, str | None]:
    """Put the location's pin where the sheet says, on the troupe's main map: whether
    it moved, and why it couldn't be put there, if it couldn't."""
    if the_map is None or the_map.kind != "world":
        return False, "Its pin isn't placed: the troupe's main map isn't a real-world map."
    pin_now = map_placement.pin_on(db, the_map, location)
    if pin_now is not None and (pin_now.x, pin_now.y) == (pin.lon, pin.lat):
        return False, None
    spec = (
        maps.spec_of_pin(pin_now)
        if pin_now is not None
        else maps.PinSpec(x=pin.lon, y=pin.lat, location_id=location.id)
    )
    spec.x, spec.y = pin.lon, pin.lat
    try:
        with db.begin_nested():
            maps.save_pin(db, user, troupe, the_map, spec, pin_now)
    except HTTPException as e:
        return False, f"Its pin isn't placed: {e.detail}"
    if not map_placement.inside(db, the_map, pin.lon, pin.lat):
        return True, f"Its pin is outside the area of {the_map.name}."
    return True, None


def saved_row(
    db: Session,
    user: User,
    troupe: Troupe,
    the_map: Map | None,
    location: Location | None,
    row: Row,
    planned: set[str],
    warnings: list[str],
) -> Done:
    fields = dict(row.fields)
    if location is None and "rating" not in fields and fields.get("kind") == "haven":
        fields["rating"] = haven_rating(db, fields)
    sets, parent_id = parent_of(db, troupe, row, planned, warnings)
    if sets:
        fields["parent_id"] = parent_id
    before = locations.draft_of(location) if location is not None else None
    draft = (
        replace(locations.draft_of(location), **fields)
        if location is not None
        else locations.Draft(**fields)
    )
    saved, over = locations.save(db, user, troupe, location, draft, limit=LIMIT)
    warnings.extend(over)
    changes = locations.changed(db, before, locations.draft_of(saved)) if before else []
    if row.pin is not None:
        moved, why = placed(db, user, troupe, the_map, saved, row.pin)
        if moved and before is not None:
            changes.append("its pin")
        if why:
            warnings.append(why)
    result = "added" if before is None else "changed" if changes else "unchanged"
    return Done(saved.name, saved.id, result, "; ".join(changes), warnings)


def import_row(
    db: Session, user: User, troupe: Troupe, the_map: Map | None, row: Row, planned: set[str]
) -> Done:
    """Add or change one location from the sheet, or refuse it with the reason, by the
    rules staff's changes keep."""
    location = db.get(Location, row.id) if row.id is not None else None
    name = locations.tidy(str(row.fields.get("name") or (location.name if location else "")))
    if row.id is not None and (location is None or location.troupe_id != troupe.id):
        return Done(name, None, "failed", "No such location in this troupe.")
    warnings: list[str] = []
    try:
        with db.begin_nested():
            return saved_row(db, user, troupe, the_map, location, row, planned, warnings)
    except HTTPException as e:
        return Done(name, row.id, "failed", str(e.detail), warnings)
