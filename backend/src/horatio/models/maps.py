import uuid
from datetime import date, datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from horatio.map_dates import ENDS_AFTER_START, FADES_TO_ITS_END
from horatio.models.base import Record
from horatio.pin_types import KNOWN as KNOWN_PIN_TYPE


class Map(Record):
    """One of a troupe's maps of its domain (CONTEXT.md: Map, #1518): an uploaded
    picture, or a real-world map. A troupe has any number, one of them its main map.
    Its running staff keep them (horatio.maps); every member reads them, each seeing
    only what horatio.maps.seen lets them."""

    __tablename__ = "maps"
    __table_args__ = (
        UniqueConstraint("troupe_id", "name", name="uq_maps_name"),
        Index("uq_maps_main", "troupe_id", unique=True, postgresql_where=text("main")),
        CheckConstraint("kind in ('image', 'world')", name="kind"),
        CheckConstraint(
            "(kind = 'world') = (centre_lat is not null and centre_lon is not null "
            "and zoom is not null)",
            name="world_centre",
        ),
        CheckConstraint("(kind = 'image') or image_id is null", name="image_only"),
        CheckConstraint("(kind = 'world') or tile_area_id is null", name="tiles_world_only"),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    name: Mapped[str]
    # image: an uploaded picture, whose shapes and pins are kept as fractions of its
    # width and height (0 to 1, from the top left). world: OpenStreetMap, whose shapes
    # and pins are kept as longitude and latitude. Never changes once made.
    kind: Mapped[str]
    # The one the troupe's pages open on.
    main: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Where it comes among the troupe's maps, lowest first.
    position: Mapped[int] = mapped_column(default=0, server_default="0")
    # An image map's picture (horatio.pictures, `maps/`): a new id for each upload, and
    # the size of its whole copy. None until one is uploaded.
    image_id: Mapped[uuid.UUID | None]
    image_width: Mapped[int | None]
    image_height: Mapped[int | None]
    # A world map's view when it opens.
    centre_lat: Mapped[float | None]
    centre_lon: Mapped[float | None]
    zoom: Mapped[float | None]
    # A world map's area, as [west, south, east, north]: what its tiles cover (#1520).
    bounds: Mapped[list[float] | None] = mapped_column(JSONB)
    # The part of the world whose tiles a world map shows (horatio.map_tiles): kept by
    # Horatio for any troupe there, so it outlives no map and no map needs it.
    tile_area_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("map_tile_areas.id", ondelete="SET NULL"), index=True
    )
    # Whether its players see the public domain claims on it (Setup › The world).
    claims_shown: Mapped[bool] = mapped_column(default=True, server_default="true")
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class MapArea(Record):
    """A shape on a map: a district, a domain claim, or a feeding territory's shape
    (CONTEXT.md: District, Domain Claim). Its points are [x, y] in the map's own
    coordinates (Map.kind). A claim is history once it ends: kept, with its dates."""

    __tablename__ = "map_areas"
    __table_args__ = (
        CheckConstraint("kind in ('district', 'claim', 'territory')", name="kind"),
        CheckConstraint(
            "claimant is null or claimant in ('sect', 'character', 'named', 'unclaimed')",
            name="claimant",
        ),
        CheckConstraint("(kind = 'claim') = (claimant is not null)", name="claim_has_claimant"),
        CheckConstraint("(claimant = 'character') = (claimant_id is not null)", name="claimant_id"),
        CheckConstraint(
            "claimant_sect = '' or coalesce(claimant, '') in ('character', 'named')",
            name="claimant_sect",
        ),
        CheckConstraint("(kind = 'territory') = (territory_id is not null)", name="territory"),
        CheckConstraint(ENDS_AFTER_START, name="ends_after_start"),
        CheckConstraint(FADES_TO_ITS_END, name="fade"),
        CheckConstraint("domain_id is null or kind = 'territory'", name="domain_territory"),
        # A territory has one shape on a map.
        UniqueConstraint("map_id", "territory_id", name="uq_map_areas_territory"),
    )

    map_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("maps.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str]
    # A district's name, or a claim's ("the Barony of the Docks"); a territory's shape
    # is called by its territory's name when it has none.
    name: Mapped[str] = mapped_column(default="", server_default="")
    points: Mapped[list[list[float]]] = mapped_column(JSONB)
    # A claim's claimant: a sect, a character (one holding a title, say), someone named
    # in words (an NPC group, "the Nosferatu warrens"), or the land declared unclaimed.
    claimant: Mapped[str | None]
    claimant_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("characters.id"), index=True)
    # The sect's name, or the claimant named in words.
    claimant_name: Mapped[str] = mapped_column(default="", server_default="")
    # The title it is claimed under, such as Baron; empty for none.
    claimant_title: Mapped[str] = mapped_column(default="", server_default="")
    # The sect a character's claim, or one by someone named in words, is for, as staff
    # say it (#1628): whoever sees the claim sees it. Empty until they do, whatever the
    # character's sheet says, as its sect may be a secret.
    claimant_sect: Mapped[str] = mapped_column(default="", server_default="")
    # A public claim is proclaimed, and players see it while it is current; a secret
    # one only staff ever see.
    public: Mapped[bool] = mapped_column(default=True, server_default="true")
    # When it began and the day it ended (horatio.map_dates); None for not known and still
    # there. And the days before its end over which it fades; None for no fade (#1637).
    starts_on: Mapped[date | None]
    ends_on: Mapped[date | None]
    fade_days: Mapped[int | None]
    territory_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("feeding_territories.id", ondelete="CASCADE"), index=True
    )
    # A territory's shape: the domain it is in (#1543), a domain claim on the same map
    # whose border holds it. None for one drawn in no domain.
    domain_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("map_areas.id", ondelete="SET NULL"), index=True
    )
    # For staff only.
    notes: Mapped[str] = mapped_column(default="", server_default="")
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class MapPin(Record):
    """A point on a map (CONTEXT.md: Map Pin): one of the troupe's locations, Havens
    included, or a place staff label. At [x, y] in the map's own coordinates."""

    __tablename__ = "map_pins"
    __table_args__ = (
        CheckConstraint("location_id is not null or label <> ''", name="labelled"),
        # A location's pin shows its location; only a labelled one says more (#1549).
        CheckConstraint(
            "location_id is null or (description = '' and picture_id is null and pin_type is null)",
            name="labelled_details",
        ),
        CheckConstraint(KNOWN_PIN_TYPE, name="pin_type"),
        CheckConstraint(ENDS_AFTER_START, name="ends_after_start"),
        CheckConstraint(FADES_TO_ITS_END, name="fade"),
        CheckConstraint(
            "location_id is null or (starts_on is null and ends_on is null and fade_days is null)",
            name="location_dates",
        ),
        # A location has one pin on a map.
        UniqueConstraint("map_id", "location_id", name="uq_map_pins_location"),
    )

    map_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("maps.id", ondelete="CASCADE"), index=True)
    location_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("locations.id", ondelete="CASCADE"), index=True
    )
    # A plain pin's label; a location's pin is called by the location's name.
    label: Mapped[str] = mapped_column(default="", server_default="")
    x: Mapped[float]
    y: Mapped[float]
    # Whether players see a plain pin. A location's pin is seen as its location is.
    public: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Who put it where it is, and whether Horatio placed it from the location's
    # address, and which (#1523): a pin moved by hand no longer follows its address.
    placed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    auto: Mapped[bool] = mapped_column(default=False, server_default="false")
    placed_from: Mapped[str] = mapped_column(default="", server_default="")
    # Staff hold it where it is: its player can't move it (#1523).
    locked: Mapped[bool] = mapped_column(default=False, server_default="false")
    # For staff only.
    notes: Mapped[str] = mapped_column(default="", server_default="")
    # A labelled pin's description, Markdown, and its picture (horatio.pictures,
    # `map-pins/`, a new id for each upload): seen by whoever sees the pin (#1549).
    description: Mapped[str] = mapped_column(default="", server_default="")
    picture_id: Mapped[uuid.UUID | None]
    # A labelled pin's type (horatio.pin_types, #1608); a location's pin has its
    # location's.
    pin_type: Mapped[str | None]
    # A labelled pin's first day, the day it ends, and the days before that over which it
    # fades (horatio.map_dates, #1637); a location's pin has its location's.
    starts_on: Mapped[date | None]
    ends_on: Mapped[date | None]
    fade_days: Mapped[int | None]


class DomainEditor(Record):
    """A character staff let edit a domain on the map (#1542; horatio.domain_editors):
    a domain claim's feeding territories, inside its border, or its border too. Its
    player edits it, or for an NPC, those it is assigned to. It ends when the character
    leaves play, and staff see that it did."""

    __tablename__ = "domain_editors"
    __table_args__ = (
        CheckConstraint("level in ('feeding', 'borders')", name="level"),
        UniqueConstraint("domain_id", "character_id", name="uq_domain_editors"),
    )

    # The domain: a domain claim (MapArea, kind claim).
    domain_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("map_areas.id", ondelete="CASCADE"), index=True
    )
    character_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), index=True
    )
    # feeding: the feeding territories inside the border. borders: the border as well.
    level: Mapped[str]
    granted_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # When it ended, the character having left play, and why in a few words ("retired").
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ended_why: Mapped[str] = mapped_column(default="", server_default="")
