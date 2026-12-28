"""World maps' services (#1520): whether they are set up here and what they must credit;
the areas whose tiles Horatio keeps (horatio.map_tiles), each with its map style; and
looking up an address (horatio.address_lookups).

The tiles, fonts and icons are files that never say anything about a troupe:
OpenStreetMap's data, Noto Sans and Protomaps' icons. They are served under
/api/map-files (`files_router`) to anyone, without the API's sign-in and other checks,
as nginx serves the tiles in production (deploy/nginx-horatio.conf.j2). With the maps
bucket (#1607) the tiles come from there through here, and nginx keeps recent pieces.
"""

import logging
import re
import uuid
from datetime import date, datetime
from typing import Annotated, Literal

import anyio
from fastapi import HTTPException, Query, Request, status
from fastapi.responses import (
    FileResponse,
    JSONResponse,
    RedirectResponse,
    Response,
    StreamingResponse,
)
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.types import Receive, Scope, Send

from horatio import address_lookups, buckets, map_storage, map_tile_upkeep, map_tiles
from horatio.api.games import member_troupe
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import Map, MapTileArea, Troupe
from horatio.permissions import TroupeAction, require_troupe_action

log = logging.getLogger(__name__)

router = APIRouter(tags=["world maps"])
files_router = APIRouter(prefix="/map-files", tags=["world maps"])

# An area's tiles never change; the fonts and icons change only with a new image.
FOREVER = {"Cache-Control": "public, max-age=31536000, immutable"}
A_WEEK = {"Cache-Control": "public, max-age=604800"}
# One part of a file: all a browser reading PMTiles, or nginx, asks for.
ONE_RANGE = re.compile(r"bytes=(\d+-\d*|-\d+)")


class CreditOut(BaseModel):
    text: str
    url: str


def credits_out() -> list[CreditOut]:
    return [CreditOut(text=c.text, url=c.url) for c in map_tiles.CREDITS]


class WorldMapsOut(BaseModel):
    # Whether world maps can be made here (HORATIO_WORLD_MAPS, with their files).
    available: bool
    # Whether addresses can be looked up here.
    address_lookup: bool
    # What every world map must show, in this order.
    credits: list[CreditOut]


class AreaIn(BaseModel):
    """The box of longitude and latitude a map must cover, at most a degree across each
    way: the area is wider, with the region around it (horatio.map_tiles.widened)."""

    west: float = Field(ge=-180, le=180)
    south: float = Field(ge=-90, le=90)
    east: float = Field(ge=-180, le=180)
    north: float = Field(ge=-90, le=90)


class AreaOut(BaseModel):
    id: uuid.UUID
    # waiting to be taken, being taken, ready to show, or failed (why in `error`).
    state: Literal["waiting", "extracting", "ready", "failed"]
    west: float
    south: float
    east: float
    north: float
    max_zoom: int
    # The Protomaps build its tiles came from, e.g. "20261220.pmtiles".
    build: str | None
    # The tiles' size in bytes, once ready.
    size: int | None
    error: str | None
    # Once ready: where the tiles are (for MapLibre's pmtiles protocol), and the map
    # style that shows them; add ?flavor=dark to the style for the dark one.
    tiles: str | None
    style: str | None
    credits: list[CreditOut]
    # Once ready: the day its map data is from (its build's, or the day it was taken).
    data_from: date | None
    # Whether newer map data has been asked for and is on its way (#1536).
    refreshing: bool
    # Until when newer data can't be asked for again; None if it can now.
    ask_again_at: datetime | None


def area_out(area: MapTileArea) -> AreaOut:
    ready = area.state == "ready"
    return AreaOut(
        id=area.id,
        state=area.state,  # pyright: ignore[reportArgumentType]
        west=area.west,
        south=area.south,
        east=area.east,
        north=area.north,
        max_zoom=area.max_zoom,
        build=area.build,
        size=area.size,
        error=area.error,
        tiles=map_tiles.tiles_path(area) if ready else None,
        style=map_tiles.style_path(area.id) if ready else None,
        credits=credits_out(),
        data_from=map_tiles.data_from(area),
        refreshing=ready and map_tile_upkeep.refreshing(area),
        ask_again_at=map_tile_upkeep.ask_again_at(area),
    )


def existing_area(db: Session, area_id: uuid.UUID) -> MapTileArea:
    area = db.get(MapTileArea, area_id)
    if area is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such map area.")
    return area


class AddressIn(BaseModel):
    address: str = Field(min_length=1, max_length=address_lookups.LONGEST)


class AddressLookupOut(BaseModel):
    result: Literal["found", "not_found", "failed", "busy", "unavailable"]
    latitude: float | None
    longitude: float | None
    # OpenStreetMap's name for the place found.
    place: str | None
    # Why it wasn't found, to show beside the address.
    message: str | None
    # What a place found must credit.
    credit: str


@router.get("/world-maps")
def world_maps(user: CurrentUser) -> WorldMapsOut:
    return WorldMapsOut(
        available=map_tiles.available(),
        address_lookup=address_lookups.available(),
        credits=credits_out(),
    )


@router.post("/troupes/{troupe_id}/world-maps/areas", status_code=status.HTTP_202_ACCEPTED)
def request_area(troupe_id: uuid.UUID, body: AreaIn, db: DbSession, user: CurrentUser) -> AreaOut:
    """The area a world map of this box shows: one Horatio has, or is making, that
    covers it and the region around it, or a new one, whose tiles it starts taking. Its
    running staff ask, as for the troupe's locations."""
    troupe = db.get(Troupe, troupe_id)
    if troupe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such troupe.")
    require_troupe_action(db, user, troupe, TroupeAction.MANAGE_LOCATIONS)
    if not map_tiles.available():
        raise HTTPException(status.HTTP_409_CONFLICT, "World maps aren't set up on this server.")
    try:
        area = map_tiles.request(
            db, user, map_tiles.Box(body.west, body.south, body.east, body.north)
        )
    except map_tiles.Refused as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    db.commit()
    if area.state == "waiting":
        map_tiles.start()
        db.refresh(area)
    return area_out(area)


@router.post(
    "/troupes/{troupe_id}/world-maps/areas/{area_id}/refresh",
    status_code=status.HTTP_202_ACCEPTED,
)
def refresh_area(
    troupe_id: uuid.UUID, area_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> AreaOut:
    """Take an area one of the troupe's maps shows again, for newer map data, in the
    background (horatio.map_tile_upkeep). Its running staff ask, as for an area; once a
    day an area, as Protomaps' builds are daily and each taking is 100 MB or more."""
    troupe = db.get(Troupe, troupe_id)
    if troupe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such troupe.")
    require_troupe_action(db, user, troupe, TroupeAction.MANAGE_LOCATIONS)
    shown = db.scalar(
        select(Map.id).where(Map.troupe_id == troupe.id, Map.tile_area_id == area_id).limit(1)
    )
    if shown is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "None of the troupe's maps shows that area.")
    if not map_tiles.available():
        raise HTTPException(status.HTTP_409_CONFLICT, "World maps aren't set up on this server.")
    try:
        area = map_tile_upkeep.ask_for_refresh(db, area_id)
    except map_tiles.Refused as error:
        raise HTTPException(status.HTTP_409_CONFLICT, str(error)) from error
    except map_tile_upkeep.TooSoon as error:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Newer map data was asked for less than a day ago. Protomaps makes new data"
            " once a day, so try again tomorrow.",
            headers={"Retry-After": str(map_tile_upkeep.seconds_until(error.again))},
        ) from error
    return area_out(area)


@router.get("/world-maps/areas/{area_id}")
def read_area(area_id: uuid.UUID, db: DbSession, user: CurrentUser) -> AreaOut:
    return area_out(existing_area(db, area_id))


@router.get("/world-maps/areas/{area_id}/style.json")
def area_style(
    area_id: uuid.UUID,
    request: Request,
    db: DbSession,
    user: CurrentUser,
    flavor: Annotated[Literal["light", "dark"], Query()] = "light",
) -> JSONResponse:
    """The area's map style for MapLibre (horatio.map_tiles.style), with addresses on
    this site as the browser reached it."""
    area = existing_area(db, area_id)
    if area.state != "ready":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This map area's tiles aren't ready.")
    site = str(request.base_url)
    return JSONResponse(map_tiles.style(area, flavor, site), headers={"Cache-Control": "no-cache"})


@router.post("/troupes/{troupe_id}/address-lookups")
def look_up_address(
    troupe_id: uuid.UUID, body: AddressIn, db: DbSession, user: CurrentUser
) -> AddressLookupOut:
    """Where an address is, for a pin on a world map: for the troupe's staff and
    players. Not found, a failure, or the service being busy or not set up are answers
    too, each with words to show."""
    member_troupe(db, user, troupe_id)
    found = address_lookups.look_up(db, body.address)
    # What was found is kept, whoever asked; only a member still is told it.
    db.commit()
    member_troupe(db, user, troupe_id)
    return AddressLookupOut(
        result=found.result,
        latitude=found.latitude,
        longitude=found.longitude,
        place=found.place,
        message=found.message,
        credit=address_lookups.CREDIT,
    )


# --- the files ---------------------------------------------------------------------------


class Passed(StreamingResponse):
    """A file's part, passed on from the bucket as it comes, and let go of however the
    answer ends: a browser that moves on leaves many half read."""

    def __init__(self, part: buckets.Ranged, headers: dict[str, str]) -> None:
        if part.length is not None:
            headers["Content-Length"] = str(part.length)
        if part.content_range is not None:
            headers["Content-Range"] = part.content_range
        super().__init__(part.pieces, part.status, headers, "application/octet-stream")
        self.part = part

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            with anyio.CancelScope(shield=True):
                await self.part.close()


@files_router.get("/tiles/{name}", response_class=FileResponse)
async def tiles(name: str, request: Request) -> Response:
    """An area's tiles, read a piece at a time with range requests."""
    store = map_storage.tiles()
    if store is not None:
        return await tiles_in_bucket(store, name, request)
    path = map_tiles.tile_file(name)
    if path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such map tiles.")
    return FileResponse(path, media_type="application/octet-stream", headers=FOREVER)


async def tiles_in_bucket(store: buckets.Within, name: str, request: Request) -> Response:
    """The same from the bucket, or from the folder for a file still to be moved there.
    It waits for the bucket with neither a thread nor a database connection, so a slow
    one holds up nothing else."""
    if not map_tiles.BUCKET_FILE.fullmatch(name):
        moved = map_tiles.moved_to(name, request.query_params.get("v"))
        if moved is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "No such map tiles.")
        return RedirectResponse(moved)
    # The same from either place: a file never changes under its name.
    etag = f'"{name.removesuffix(".pmtiles")}"'
    headers = {**FOREVER, "ETag": etag}
    path = map_tiles.still_here(name)
    if path is not None:
        return FileResponse(path, media_type="application/octet-stream", headers=headers)
    asked = request.headers.get("Range")
    if asked is not None and (
        not ONE_RANGE.fullmatch(asked) or request.headers.get("If-Range", etag) != etag
    ):
        asked = None
    try:
        part = await store.open_range(name, asked)
    except FileNotFoundError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such map tiles.") from error
    except buckets.RangeNotSatisfiable as error:
        raise HTTPException(
            status.HTTP_416_RANGE_NOT_SATISFIABLE, "The file ends before that."
        ) from error
    except buckets.StorageError as error:
        log.warning("Map tiles: %s", error)
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "The map's tiles can't be read just now. Try again in a minute.",
        ) from error
    return Passed(part, {**headers, "Accept-Ranges": "bytes"})


@files_router.get("/fonts/{fontstack}/{name}", response_class=FileResponse)
def font(fontstack: str, name: str) -> FileResponse:
    path = map_tiles.font_file(fontstack, name)
    if path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such font.")
    return FileResponse(path, media_type="application/x-protobuf", headers=A_WEEK)


@files_router.get("/sprites/{name}", response_class=FileResponse)
def sprite(name: str) -> FileResponse:
    path = map_tiles.sprite_file(name)
    if path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such map icons.")
    media_type = "application/json" if name.endswith(".json") else "image/png"
    return FileResponse(path, media_type=media_type, headers=A_WEEK)
