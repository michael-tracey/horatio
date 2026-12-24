"""Who held each location and feeding territory, and each domain claim's border, through
time (#1638; horatio.place_history): read, added to, corrected and taken from by those who
keep the thing, a troupe's running staff. No one else is told there is any: a location's
controllers are staff's now and in the past, and a secret claim's borders are as secret
as it is. Each change answers with the thing's periods as they are then."""

import uuid
from datetime import date
from typing import Literal

from fastapi import HTTPException, status
from pydantic import BaseModel, Field

from horatio import place_history, territories
from horatio.api.feeding import territory_troupe
from horatio.api.locations import managed_location
from horatio.api.maps import (
    BorderPeriodIn,
    ClaimantOut,
    Coordinates,
    area_of,
    border_given,
    claimed_out,
    kept_map,
)
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.clan_colours import clans
from horatio.models import FeedingTerritory, Location, Map, MapArea, Troupe
from horatio.permissions import TroupeAction
from horatio.sheets import unprocessable

router = APIRouter(tags=["place history"])


class PeriodPerson(BaseModel):
    # None for someone known only by name, or deleted since.
    id: uuid.UUID | None = None
    name: str = Field(default="", max_length=200)


class HolderPeriodIn(BaseModel):
    # None for not known.
    starts_on: date | None = None
    # The day it ended; None only for whoever holds it now, of whom only the start changes.
    ends_on: date | None = None
    # A clan and the Rack hold territories alone.
    kind: Literal["people", "clan", "rack"] = "people"
    # A location's controller, then whoever shared it.
    people: list[PeriodPerson] = Field(default=[], max_length=50)
    clan: str = Field(default="", max_length=80)


class HolderPeriodOut(BaseModel):
    id: uuid.UUID
    # Whoever holds it now.
    current: bool
    starts_on: date | None
    ends_on: date | None
    kind: Literal["people", "clan", "rack"]
    people: list[PeriodPerson]
    clan: str
    # Who held it, in words: "the Toreador", "the Rack", "Kit and Ann".
    words: str


class BorderPeriodOut(BaseModel):
    id: uuid.UUID
    # The border it has now, or had when the claim ended.
    current: bool
    starts_on: date | None
    ends_on: date | None
    points: list[Coordinates]
    # Who claimed it then, and whether it was public (#1640).
    claimant: ClaimantOut
    public: bool


def holders_out(
    db: DbSession, troupe: Troupe, thing: Location | FeedingTerritory
) -> list[HolderPeriodOut]:
    """Its holders, the latest first."""
    return [
        HolderPeriodOut(
            id=p.id,
            current=p.ends_on is None,
            starts_on=p.starts_on,
            ends_on=p.ends_on,
            kind=p.state.kind,  # type: ignore[arg-type]  # a border is a claim's
            people=[PeriodPerson(id=who.id, name=who.name) for who in p.state.people],
            clan=p.state.clan,
            words=place_history.words(troupe, p.state),
        )
        for p in reversed(place_history.of(db, thing))
    ]


def borders_out(db: DbSession, troupe: Troupe, area: MapArea) -> list[BorderPeriodOut]:
    return [
        BorderPeriodOut(
            id=p.id,
            current=p.ends_on is None,
            starts_on=p.starts_on,
            ends_on=p.ends_on,
            points=[(x, y) for x, y in p.state.points or []],
            claimant=claimed_out(troupe, p.state),
            public=p.state.claim is not None and p.state.claim.public,
        )
        for p in reversed(place_history.of(db, area))
    ]


def holder_given(
    db: DbSession, troupe: Troupe, thing: Location | FeedingTerritory, body: HolderPeriodIn
) -> place_history.Given:
    if body.ends_on is None:
        return place_history.Given(body.starts_on, None)
    if body.kind == "people":
        people = [place_history.Person(p.id, p.name) for p in body.people]
        found = place_history.checked_people(db, troupe, thing, people)
        state = place_history.State("people", found)
    elif isinstance(thing, Location):
        raise unprocessable("A location is held by a character, or someone named.")
    elif body.kind == "rack":
        state = place_history.State("rack")
    else:
        clan = territories.family(body.clan)
        if clan not in clans(db, troupe):
            raise unprocessable("Say which clan held it.")
        state = place_history.State("clan", clan=clan)
    return place_history.Given(body.starts_on, body.ends_on, state)


def there(found: bool) -> None:
    if not found:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such period.")


# --- a location's controllers -------------------------------------------------------------


@router.get("/locations/{location_id}/holders")
def location_holders(
    location_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[HolderPeriodOut]:
    location, troupe = managed_location(db, user, location_id)
    return holders_out(db, troupe, location)


@router.post("/locations/{location_id}/holders", status_code=status.HTTP_201_CREATED)
def add_location_holder(
    location_id: uuid.UUID, body: HolderPeriodIn, db: DbSession, user: CurrentUser
) -> list[HolderPeriodOut]:
    location, troupe = managed_location(db, user, location_id)
    given = holder_given(db, troupe, location, body)
    place_history.add(db, user, troupe, location, given)
    db.commit()
    return holders_out(db, troupe, location)


@router.put("/locations/{location_id}/holders/{period_id}")
def change_location_holder(
    location_id: uuid.UUID,
    period_id: uuid.UUID,
    body: HolderPeriodIn,
    db: DbSession,
    user: CurrentUser,
) -> list[HolderPeriodOut]:
    location, troupe = managed_location(db, user, location_id)
    given = holder_given(db, troupe, location, body)
    there(place_history.change(db, user, troupe, location, period_id, given))
    db.commit()
    return holders_out(db, troupe, location)


@router.delete("/locations/{location_id}/holders/{period_id}")
def remove_location_holder(
    location_id: uuid.UUID, period_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[HolderPeriodOut]:
    location, troupe = managed_location(db, user, location_id)
    there(place_history.remove(db, user, troupe, location, period_id))
    db.commit()
    return holders_out(db, troupe, location)


# --- a feeding territory's holders --------------------------------------------------------


def kept_territory(
    troupe_id: uuid.UUID, territory_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> tuple[FeedingTerritory, Troupe]:
    troupe = territory_troupe(db, user, troupe_id, TroupeAction.MANAGE_LOCATIONS)
    return territories.territory_of(db, troupe, territory_id), troupe


@router.get("/troupes/{troupe_id}/feeding-territories/{territory_id}/holders")
def territory_holders(
    troupe_id: uuid.UUID, territory_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[HolderPeriodOut]:
    territory, troupe = kept_territory(troupe_id, territory_id, db, user)
    return holders_out(db, troupe, territory)


@router.post(
    "/troupes/{troupe_id}/feeding-territories/{territory_id}/holders",
    status_code=status.HTTP_201_CREATED,
)
def add_territory_holder(
    troupe_id: uuid.UUID,
    territory_id: uuid.UUID,
    body: HolderPeriodIn,
    db: DbSession,
    user: CurrentUser,
) -> list[HolderPeriodOut]:
    territory, troupe = kept_territory(troupe_id, territory_id, db, user)
    given = holder_given(db, troupe, territory, body)
    place_history.add(db, user, troupe, territory, given)
    db.commit()
    return holders_out(db, troupe, territory)


@router.put("/troupes/{troupe_id}/feeding-territories/{territory_id}/holders/{period_id}")
def change_territory_holder(
    troupe_id: uuid.UUID,
    territory_id: uuid.UUID,
    period_id: uuid.UUID,
    body: HolderPeriodIn,
    db: DbSession,
    user: CurrentUser,
) -> list[HolderPeriodOut]:
    territory, troupe = kept_territory(troupe_id, territory_id, db, user)
    given = holder_given(db, troupe, territory, body)
    there(place_history.change(db, user, troupe, territory, period_id, given))
    db.commit()
    return holders_out(db, troupe, territory)


@router.delete("/troupes/{troupe_id}/feeding-territories/{territory_id}/holders/{period_id}")
def remove_territory_holder(
    troupe_id: uuid.UUID,
    territory_id: uuid.UUID,
    period_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
) -> list[HolderPeriodOut]:
    territory, troupe = kept_territory(troupe_id, territory_id, db, user)
    there(place_history.remove(db, user, troupe, territory, period_id))
    db.commit()
    return holders_out(db, troupe, territory)


# --- a domain claim's borders -------------------------------------------------------------


def kept_claim(
    map_id: uuid.UUID, area_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> tuple[Map, Troupe, MapArea]:
    the_map, troupe, _ = kept_map(db, user, map_id)
    area = area_of(db, the_map, area_id)
    if area.kind != "claim":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such claim on this map.")
    return the_map, troupe, area


@router.get("/maps/{map_id}/areas/{area_id}/borders")
def claim_borders(
    map_id: uuid.UUID, area_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[BorderPeriodOut]:
    _, troupe, area = kept_claim(map_id, area_id, db, user)
    return borders_out(db, troupe, area)


@router.post("/maps/{map_id}/areas/{area_id}/borders", status_code=status.HTTP_201_CREATED)
def add_claim_border(
    map_id: uuid.UUID, area_id: uuid.UUID, body: BorderPeriodIn, db: DbSession, user: CurrentUser
) -> list[BorderPeriodOut]:
    the_map, troupe, area = kept_claim(map_id, area_id, db, user)
    if body.points is None:
        raise unprocessable("Draw it.")
    given = border_given(db, troupe, the_map, area, body)
    place_history.add(db, user, troupe, area, given)
    db.commit()
    return borders_out(db, troupe, area)


@router.put("/maps/{map_id}/areas/{area_id}/borders/{period_id}")
def change_claim_border(
    map_id: uuid.UUID,
    area_id: uuid.UUID,
    period_id: uuid.UUID,
    body: BorderPeriodIn,
    db: DbSession,
    user: CurrentUser,
) -> list[BorderPeriodOut]:
    the_map, troupe, area = kept_claim(map_id, area_id, db, user)
    was = next((p for p in place_history.of(db, area) if p.id == period_id), None)
    there(was is not None)
    given = border_given(db, troupe, the_map, area, body, was.state if was else None)
    there(place_history.change(db, user, troupe, area, period_id, given))
    db.commit()
    return borders_out(db, troupe, area)


@router.delete("/maps/{map_id}/areas/{area_id}/borders/{period_id}")
def remove_claim_border(
    map_id: uuid.UUID, area_id: uuid.UUID, period_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[BorderPeriodOut]:
    _, troupe, area = kept_claim(map_id, area_id, db, user)
    there(place_history.remove(db, user, troupe, area, period_id))
    db.commit()
    return borders_out(db, troupe, area)
