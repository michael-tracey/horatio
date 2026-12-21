import uuid
from datetime import datetime

from sqlalchemy import BigInteger, CheckConstraint, DateTime, ForeignKey
from sqlalchemy.orm import Mapped, mapped_column

from horatio.models.base import Record


class MapTileArea(Record):
    """A part of the world whose map tiles Horatio keeps (horatio.map_tiles, #1520): a
    box of longitude and latitude, taken from Protomaps' build of the whole world
    into a PMTiles file of its own, which the server then serves, and taken again
    now and then for newer data (#1536). It belongs
    to no troupe: two troupes in one city share it, and a world map names the one it
    shows."""

    __tablename__ = "map_tile_areas"
    __table_args__ = (
        CheckConstraint("state in ('waiting', 'extracting', 'ready', 'failed')", name="state"),
        CheckConstraint("west < east and south < north", name="box"),
    )

    west: Mapped[float]
    south: Mapped[float]
    east: Mapped[float]
    north: Mapped[float]
    # The closest zoom its tiles go to; the map draws closer from these.
    max_zoom: Mapped[int]
    # waiting to be taken, being taken, ready to show, or failed (why in `error`).
    state: Mapped[str] = mapped_column(default="waiting", server_default="waiting")
    # Which build it was taken from, e.g. "20261220.pmtiles", once it has begun.
    build: Mapped[str | None]
    # The file's size in bytes, once ready.
    size: Mapped[int | None] = mapped_column(BigInteger)
    error: Mapped[str | None]
    requested_by_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    # When its tiles were last taken: first, or by a refresh (horatio.map_tile_upkeep).
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Since when no map has shown it (#1536): set as the last map leaves it, and by the
    # daily upkeep for any it finds unused; cleared as a map takes it again. An area
    # unused for long enough is removed.
    unused_since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # When staff last asked for newer map data (#1536), which they may do once a day;
    # and when its tiles were last taken again, or tried, for newer data.
    refresh_asked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    refresh_tried_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AddressLookup(Record):
    """What OpenStreetMap's Nominatim said of an address (horatio.address_lookups,
    #1520): where it is, or that it found nothing. Kept, so the same address is never
    asked twice; a lookup that failed is not kept, and is asked again next time."""

    __tablename__ = "address_lookups"

    # The address as it is looked up by: trimmed, its spaces single, in lower case.
    address_key: Mapped[str] = mapped_column(unique=True)
    # The address as it was first asked.
    address: Mapped[str]
    found: Mapped[bool]
    latitude: Mapped[float | None]
    longitude: Mapped[float | None]
    # Nominatim's name for the place it found, to show beside the pin.
    place: Mapped[str | None]
