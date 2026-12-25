"""A troupe's domain maps (horatio.maps, #1519): its running staff keep the maps and draw
their districts, domain claims, territories' shapes and pins; every member reads a map,
seeing only what horatio.maps.seen lets them. Nobody else learns a troupe has one."""

import uuid
from collections.abc import Sequence
from dataclasses import replace
from datetime import date, datetime
from typing import Annotated, Any, Literal, TypedDict

from fastapi import File, HTTPException, Response, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import (
    clan_colours,
    clan_names,
    domain_editors,
    feeding,
    location_pictures,
    map_control,
    map_dates,
    map_news,
    map_placement,
    maps,
    pictures,
    place_history,
    sect_colours,
    territories,
    whos_who,
)
from horatio.api.pictures import uploads
from horatio.api.routing import APIRouter
from horatio.api.troupe_profiles import image_response, read_upload
from horatio.api.world_maps import AreaOut
from horatio.api.world_maps import area_out as tiles_out
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import (
    Character,
    FeedingTerritory,
    Location,
    Map,
    MapArea,
    MapPin,
    MapTileArea,
    Quest,
    Troupe,
    User,
)
from horatio.permissions import Role, TroupeAction, allows, require_troupe_action
from horatio.pin_types import PinType
from horatio.sheets import unprocessable

router = APIRouter(tags=["maps"])

MapKind = Literal["image", "world"]
AreaKind = Literal["district", "claim", "territory"]
Claimant = Literal["sect", "character", "named", "unclaimed"]
HolderKind = Literal["unassigned", "clan", "character", "rack", "named"]
Size = Literal["small", "moderate", "notable", "significant", "large"]
# [x, y]: on a picture map, fractions of its width and height from the top left; on a
# real-world map, longitude and latitude.
Coordinates = tuple[float, float]
# A real-world map's area: [west, south, east, north].
Bounds = tuple[float, float, float, float]


class MapImageOut(BaseModel):
    # Where the picture is: add "/full.webp" or "/1024.webp".
    url: str
    # The whole copy's size in pixels, whose fractions shapes and pins are kept in.
    width: int
    height: int


class MapSummaryOut(BaseModel):
    id: uuid.UUID
    troupe_id: uuid.UUID
    name: str
    kind: MapKind
    main: bool
    position: int
    # A picture map's picture, once uploaded.
    image: MapImageOut | None


class WorldView(BaseModel):
    """Where a real-world map opens."""

    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    zoom: float = Field(ge=0, le=22)


class ClaimantOut(BaseModel):
    kind: Claimant
    # A character's id, for a character's claim.
    character_id: uuid.UUID | None
    # The sect's, the character's or the claimant's name; empty for unclaimed land.
    name: str
    # The title it is claimed under, such as Baron.
    title: str
    # The sect it is for, as staff said it with the claim, never as a character's sheet
    # has it; None for none (#1628). And the colour the map shows the claim in
    # (horatio.sect_colours): its sect's, or grey.
    sect: str | None = None
    colour: str | None = None


EditorLevel = Literal["feeding", "borders"]


class DomainEditorOut(BaseModel):
    """A character staff let edit a domain (#1542; horatio.domain_editors)."""

    character_id: uuid.UUID
    name: str
    # pc or npc.
    kind: str
    # feeding: its feeding territories, inside its border; borders: the border too.
    level: EditorLevel
    # When the grant ended, the character having left play, and why; None while it holds.
    ended_at: datetime | None
    ended_why: str


class TerritoryHolderOut(BaseModel):
    """Who a feeding territory's shape is assigned to (#1543), as the territories' list
    says it: a clan, a character as a personal domain, the Rack, someone named in
    words, or no one yet."""

    kind: HolderKind
    # A clan's, without the bloodline.
    clan: str
    # A personal domain's character.
    character_id: uuid.UUID | None
    # Who holds it, in a few words: "the Toreador", "Kit", "the Rack"; "" for no one.
    words: str
    # The colour the troupe's maps show a clan's territory in (horatio.clan_colours).
    colour: str | None
    # One named in words: the words, and the characters chosen to feed there, as the
    # territories' list gives them.
    held_by: str = ""
    holder_ids: list[uuid.UUID] = []


class TerritoryFeederOut(BaseModel):
    """One of the viewer's own characters at home in the troupe, and whether it may feed
    in the territory: feeding there is poaching otherwise (horatio.feeding.poaches)."""

    character_id: uuid.UUID
    name: str
    may_feed: bool


class TerritoryFactsOut(BaseModel):
    """What a feeding territory is (#1621), as the territories' list has it."""

    size: Size
    size_name: str
    vessels: int
    # Where it is, in words.
    area: str
    # The viewer's own characters who feed; none for a territory off the list.
    feeders: list[TerritoryFeederOut] = []


class MapAreaOut(BaseModel):
    id: uuid.UUID
    kind: AreaKind
    # A district's or claim's name; a territory's shape is called by its territory's.
    name: str
    points: list[Coordinates]
    # A claim's: who claims it, whether it is proclaimed, and from when to when.
    claimant: ClaimantOut | None
    public: bool
    starts_on: date | None
    ends_on: date | None
    # A claim begun and not ended, today on the troupe's clock.
    current: bool
    # Whether it is there today, has ended, or has yet to begin: only staff are sent one
    # that isn't there. The days before its end it fades over, only for staff; and how
    # faded it is today, from 0 to 1 (#1637; horatio.map_dates).
    when: map_dates.When = "now"
    fade_days: int | None = None
    faded: float = 0
    territory_id: uuid.UUID | None
    # The territory has been taken off the list (staff see its shape still).
    territory_archived: bool
    # A territory's: its size and area, and whether the viewer's characters may feed there.
    territory: TerritoryFactsOut | None = None
    # A territory's: who holds it, and the domain claim whose border holds it (#1543),
    # given only to a viewer who sees that claim.
    holder: TerritoryHolderOut | None = None
    domain_id: uuid.UUID | None = None
    # Staff's own notes; empty for everyone else.
    notes: str
    # A domain's editors (#1542): only for staff.
    editors: list[DomainEditorOut] = []


class DomainEditingOut(BaseModel):
    """A domain on the map the viewer edits (#1542), and how far."""

    domain_id: uuid.UUID
    level: EditorLevel


class PinControllerOut(BaseModel):
    """Who controls a location, or shares it."""

    # A character's; None for someone named in words, or a character deleted since.
    character_id: uuid.UUID | None
    name: str
    # Their clan as the troupe calls it, without the bloodline, and the colour the map shows
    # it in (horatio.clan_colours). None for no clan, as a ghoul's or a mortal's, and on a
    # day gone by for one not known (horatio.map_control).
    clan: str | None
    colour: str | None


class PinControlOut(BaseModel):
    """Who controls the location a pin stands for (#1655; horatio.map_control)."""

    # Its controller, then whoever shares it.
    by: list[PinControllerOut]
    # The day it began; None where that isn't known.
    since: date | None


class PinQuestOut(BaseModel):
    """A quest under way at a location."""

    id: uuid.UUID
    name: str


class MapPinOut(BaseModel):
    id: uuid.UUID
    layer: maps.Layer
    location_id: uuid.UUID | None
    # The location's name, or a plain pin's label.
    name: str
    x: float
    y: float
    # Where a game not yet over is held.
    venue: bool
    # One of the viewer's own characters' Havens, or a location they control.
    mine: bool
    # A plain pin players see.
    public: bool
    # Placed by Horatio from the location's address, following it (#1523); and the
    # address it was placed with, by Horatio or by hand: only for staff and the pin's
    # own player.
    auto: bool
    placed_from: str
    # Staff hold it where it is: its player can't move it.
    locked: bool
    # The viewer may move it.
    movable: bool
    notes: str
    # What kind of place it is, shown as an icon in it (#1608): a location's, or a
    # labelled pin's own.
    pin_type: PinType | None
    # A labelled pin's description, Markdown, and its picture: add "/1200.webp" or
    # "/600.webp" (#1549). A location's pin has its location's (#1608), empty for a
    # viewer who may not see them, whatever it has.
    description: str
    picture: str | None
    # Players who see the location's pin see its description and picture: only for
    # staff, and false for everyone else.
    details_shown: bool
    # Who controls the location, None for nobody, and the quests under way there: only for
    # the staff who keep the troupe's locations (#1655). None and empty for everyone else,
    # whoever controls it.
    control: PinControlOut | None = None
    quests: list[PinQuestOut] = []
    # As an area's (#1637): its location's, or a labelled pin's own.
    starts_on: date | None = None
    ends_on: date | None = None
    when: map_dates.When = "now"
    fade_days: int | None = None
    faded: float = 0


class MapStoryOut(BaseModel):
    """A news story on the map, where it happened (#1639; horatio.map_news)."""

    # The story's, whose page is /news/<id> in the troupe.
    id: uuid.UUID
    title: str
    # Its news agency, and the colour the map shows it in.
    agency: str
    colour: str
    x: float
    y: float
    # The day it counts from, and the day it has faded away: see DatesOut.
    starts_on: date | None
    ends_on: date | None
    when: map_dates.When
    # For staff: over how many days it fades; None for one that stays.
    fade_days: int | None
    faded: float


class PlaceableOut(BaseModel):
    """A location the viewer may put on the map by hand, not on it yet (#1523)."""

    location_id: uuid.UUID
    name: str
    layer: maps.Layer
    # It has ended: only staff are offered one, for the map's past.
    ended: bool = False


class MapOut(MapSummaryOut):
    view: WorldView | None
    bounds: Bounds | None
    # The part of the world whose tiles a world map shows, with its style and tiles
    # once they are ready (#1520).
    tile_area: AreaOut | None
    # Players see the public domain claims on it.
    claims_shown: bool
    areas: list[MapAreaOut]
    pins: list[MapPinOut]
    # The troupe's news stories that happened there, the newest first (#1639).
    stories: list[MapStoryOut] = []
    # The locations the viewer may place by hand that aren't on it yet: a player's
    # own Haven, and on a real-world map the locations their characters control; for
    # staff, any of the troupe's.
    placeable: list[PlaceableOut]
    # The viewer keeps the troupe's maps: draws on this one, and sees all of it.
    can_edit: bool
    # The viewer may look back through it (#1640; horatio.api.map_past): staff, and players
    # where the troupe lets them.
    looks_back: bool = False
    # The domains on this map the viewer edits as a domain editor (#1542); none for
    # staff, who edit every one.
    editing: list[DomainEditingOut] = []


class MapMemberCharacterOut(BaseModel):
    id: uuid.UUID
    name: str
    # At home in the troupe, not visiting it.
    home: bool


class MapMemberOut(BaseModel):
    """A member of the troupe whose view of its maps staff can take (#1625)."""

    user_id: uuid.UUID
    name: str
    handle: str
    role: Role | None
    # They keep the maps themselves, and so see all of each: the preview shows what a
    # player with their characters would.
    keeps_maps: bool
    # Their active characters in the troupe: the map shows what all of them see.
    characters: list[MapMemberCharacterOut]


class MapIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    kind: MapKind
    # A real-world map's: where it opens, and the area its tiles cover.
    view: WorldView | None = None
    bounds: Bounds | None = None
    # One of the parts of the world Horatio keeps tiles for (/world-maps/areas).
    tile_area_id: uuid.UUID | None = None


class MapChange(BaseModel):
    """What changes on a map: those left out stay as they are."""

    name: str | None = Field(default=None, min_length=1, max_length=80)
    view: WorldView | None = None
    # null clears it.
    bounds: Bounds | None = None
    # null clears it.
    tile_area_id: uuid.UUID | None = None
    claims_shown: bool | None = None
    # Make it the troupe's main map; the one that was main no longer is.
    main: Literal[True] | None = None


class MapOrderIn(BaseModel):
    # Every one of the troupe's maps, in their new order.
    ids: list[uuid.UUID]


class NewTerritoryIn(BaseModel):
    """A feeding territory made with its shape on the map (#1543)."""

    name: str = Field(min_length=1, max_length=120)
    size: Size = "small"


class TerritoryDetailsIn(BaseModel):
    """A feeding territory's own details, as its list has them (#1622): only staff's."""

    name: str = Field(min_length=1, max_length=120)
    size: Size
    area: str = Field(default="", max_length=300)


class TerritoryHolderIn(BaseModel):
    """Who a territory is assigned to (#1543): a clan, by clan without the bloodline; a
    character, as a personal domain; the Rack, one in a domain at most; someone named
    in words, with the characters chosen to feed there; or no one."""

    kind: HolderKind
    clan: str = Field(default="", max_length=80)
    character_id: uuid.UUID | None = None
    held_by: str = Field(default="", max_length=200)
    holder_ids: list[uuid.UUID] = []


class BorderPeriodIn(BaseModel):
    """A claim's border, and who claimed it (#1640), from one day to another (#1638,
    horatio.place_history)."""

    # None for not known; and None for the end only of the border it has now.
    starts_on: date | None = None
    ends_on: date | None = None
    # Left out of a change, it stays as it is.
    points: list[Coordinates] | None = Field(default=None, max_length=maps.MOST_POINTS)
    # Who claimed it then, as a claim's own (MapAreaIn), and whether it was public. Left
    # out of a change, each stays as it is; of a new one, it is as the claim has it now.
    claimant: Claimant | None = None
    claimant_id: uuid.UUID | None = None
    claimant_name: str = Field(default="", max_length=120)
    claimant_title: str = Field(default="", max_length=80)
    claimant_sect: str = Field(default="", max_length=120)
    public: bool | None = None


class MapAreaIn(BaseModel):
    kind: AreaKind
    points: list[Coordinates] = Field(max_length=maps.MOST_POINTS)
    name: str = Field(default="", max_length=120)
    claimant: Claimant | None = None
    claimant_id: uuid.UUID | None = None
    claimant_name: str = Field(default="", max_length=120)
    claimant_title: str = Field(default="", max_length=80)
    # The sect a character's claim, or one by someone named, is for: players see it.
    claimant_sect: str = Field(default="", max_length=120)
    public: bool = True
    starts_on: date | None = None
    ends_on: date | None = None
    # The days before its end over which it fades; null for no fade.
    fade_days: int | None = Field(default=None, ge=1, le=map_dates.MOST_FADE)
    territory_id: uuid.UUID | None = None
    # A territory's: a new one, in place of `territory_id`; who it is assigned to; and
    # the domain claim on this map whose border holds it, which its shape must lie in.
    new_territory: NewTerritoryIn | None = None
    holder: TerritoryHolderIn | None = None
    domain_id: uuid.UUID | None = None
    notes: str = Field(default="", max_length=5000)
    # A claim's, drawn again: the borders it had before it was rubbed out (#1638).
    borders: list[BorderPeriodIn] = []


class MapAreaChange(BaseModel):
    """What changes on an area: those left out stay as they are. Its kind never does."""

    points: list[Coordinates] | None = Field(default=None, max_length=maps.MOST_POINTS)
    name: str | None = Field(default=None, max_length=120)
    claimant: Claimant | None = None
    claimant_id: uuid.UUID | None = None
    claimant_name: str | None = Field(default=None, max_length=120)
    claimant_title: str | None = Field(default=None, max_length=80)
    claimant_sect: str | None = Field(default=None, max_length=120)
    public: bool | None = None
    starts_on: date | None = None
    # Set to end it: it stays, as the domain's history. null for no end, or no fade.
    ends_on: date | None = None
    fade_days: int | None = Field(default=None, ge=1, le=map_dates.MOST_FADE)
    territory_id: uuid.UUID | None = None
    # A territory's: its name, size and where it is; who it is assigned to; the domain it
    # is in, null for none; and whether it is revoked, off the territories' list, or back
    # on it.
    territory: TerritoryDetailsIn | None = None
    holder: TerritoryHolderIn | None = None
    domain_id: uuid.UUID | None = None
    revoked: bool | None = None
    notes: str | None = Field(default=None, max_length=5000)


class DomainEditorIn(BaseModel):
    level: EditorLevel


class CharacterNameOut(BaseModel):
    """One of the troupe's characters, by name only (#1542): who may hold a personal
    domain, for a domain's editor to choose from."""

    id: uuid.UUID
    name: str
    # pc or npc.
    kind: str


class ClanColourOut(BaseModel):
    clan: str
    # The colour the troupe's maps show the clan's territories in, and Horatio's own.
    colour: str
    default: str
    changed: bool


class ClanColoursOut(BaseModel):
    """The colours of the clans' territories on the troupe's maps (#1543)."""

    clans: list[ClanColourOut]
    # The viewer may change them.
    can_edit: bool


class ClanColourIn(BaseModel):
    clan: str = Field(min_length=1, max_length=80)
    # "#rrggbb"; null puts Horatio's back.
    colour: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")


class SectColourOut(BaseModel):
    sect: str
    # The colour the troupe's maps show the sect's domains in, and Horatio's own.
    colour: str
    default: str
    changed: bool


class SectColoursOut(BaseModel):
    """The colours of the sects' domains on the troupe's maps (#1628)."""

    sects: list[SectColourOut]
    # The viewer may change them.
    can_edit: bool


class SectColourIn(BaseModel):
    sect: str = Field(min_length=1, max_length=120)
    # "#rrggbb"; null puts Horatio's back.
    colour: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")


class MapPinIn(BaseModel):
    x: float
    y: float
    # A location's pin, or a plain one with a label.
    location_id: uuid.UUID | None = None
    label: str = Field(default="", max_length=120)
    public: bool = False
    locked: bool = False
    notes: str = Field(default="", max_length=5000)
    description: str = Field(default="", max_length=5000)
    # A labelled pin's, as are its dates; a location's are changed on the location.
    pin_type: PinType | None = None
    starts_on: date | None = None
    ends_on: date | None = None
    fade_days: int | None = Field(default=None, ge=1, le=map_dates.MOST_FADE)


class MapPinChange(BaseModel):
    """What changes on a pin: those left out stay as they are."""

    x: float | None = None
    y: float | None = None
    location_id: uuid.UUID | None = None
    label: str | None = Field(default=None, max_length=120)
    public: bool | None = None
    locked: bool | None = None
    notes: str | None = Field(default=None, max_length=5000)
    description: str | None = Field(default=None, max_length=5000)
    # null clears each of these.
    pin_type: PinType | None = None
    starts_on: date | None = None
    ends_on: date | None = None
    fade_days: int | None = Field(default=None, ge=1, le=map_dates.MOST_FADE)


# --- reading ----------------------------------------------------------------------------


def summary_out(the_map: Map) -> MapSummaryOut:
    url = pictures.map_image_url(the_map.id, the_map.image_id)
    return MapSummaryOut(
        id=the_map.id,
        troupe_id=the_map.troupe_id,
        name=the_map.name,
        kind=the_map.kind,  # type: ignore[arg-type]
        main=the_map.main,
        position=the_map.position,
        image=MapImageOut(url=url, width=the_map.image_width or 0, height=the_map.image_height or 0)
        if url
        else None,
    )


def claimant_out(db: Session, troupe: Troupe, area: MapArea) -> ClaimantOut | None:
    if area.claimant is None:
        return None
    name = area.claimant_name
    if area.claimant_id is not None:
        name = db.get_one(Character, area.claimant_id).name
    return ClaimantOut(
        kind=area.claimant,  # type: ignore[arg-type]
        character_id=area.claimant_id,
        name=name,
        title=area.claimant_title,
        sect=sect_colours.sect_of(area) or None,
        colour=sect_colours.claim_colour(troupe, area),
    )


def claimed_out(troupe: Troupe, state: place_history.State) -> ClaimantOut:
    """Who claimed a domain on a day gone by, from its history."""
    claim = state.claim or place_history.Claim("unclaimed")
    who = state.people[0] if state.people else place_history.Person(None, "")
    sect = who.name if claim.claimant == "sect" else claim.sect
    return ClaimantOut(
        kind=claim.claimant,  # type: ignore[arg-type]  # checked by the database
        character_id=who.id,
        name=who.name,
        title=claim.title,
        sect=sect or None,
        colour=sect_colours.colour_of(troupe, sect),
    )


def editors_out(db: Session, who: maps.Viewer, area: MapArea) -> list[DomainEditorOut]:
    if not who.staff or area.kind != "claim":
        return []
    return [
        DomainEditorOut(
            character_id=c.id,
            name=c.name,
            kind=c.kind,
            level=g.level,  # type: ignore[arg-type]  # checked by the database
            ended_at=g.ended_at,
            ended_why=g.ended_why,
        )
        for g, c in domain_editors.editors_of(db, area)
    ]


def holder_out(db: Session, troupe: Troupe, territory: FeedingTerritory) -> TerritoryHolderOut:
    kind = territory.holder_kind
    return TerritoryHolderOut(
        kind=kind,  # type: ignore[arg-type]  # checked by the database
        clan=territory.holder_clan,
        character_id=uuid.UUID(territory.holder_ids[0])
        if kind == "character" and territory.holder_ids
        else None,
        words=territories.holder_words(db, territory),
        colour=clan_colours.COLOURS.of(troupe, territory.holder_clan) if kind == "clan" else None,
        held_by=territory.held_by if kind == "named" else "",
        holder_ids=[uuid.UUID(i) for i in territory.holder_ids] if kind == "named" else [],
    )


def territory_facts(
    db: Session, territory: FeedingTerritory, feeders: list[feeding.Feeder]
) -> TerritoryFactsOut:
    size = territories.SIZES[territory.size]
    return TerritoryFactsOut(
        size=territory.size,  # type: ignore[arg-type]  # checked by the database
        size_name=size.name,
        vessels=size.vessels,
        area=territory.area,
        feeders=[
            TerritoryFeederOut(
                character_id=f.character_id,
                name=f.name,
                may_feed=not feeding.poaches(db, territory, f.character_id, anywhere=f.anywhere),
            )
            for f in feeders
        ]
        if territory.archived_at is None
        else [],
    )


class DatesOut(TypedDict):
    starts_on: date | None
    ends_on: date | None
    when: map_dates.When
    fade_days: int | None
    faded: float


def dates_out(who: maps.Viewer, thing: map_dates.Dated, *, claim: bool = False) -> DatesOut:
    """When something on the map is there (#1637). A player is told its end only once it
    is fading, which they can see: staff may know that a place is to burn down. A claim's
    has always been told."""
    faded = map_dates.fade(thing.ends_on, thing.fade_days, who.today)
    return DatesOut(
        starts_on=thing.starts_on,
        ends_on=thing.ends_on if who.staff or claim or faded else None,
        when=map_dates.when(thing, who.today),
        fade_days=thing.fade_days if who.staff else None,
        faded=round(faded, 3),
    )


def area_out(
    db: Session,
    who: maps.Viewer,
    troupe: Troupe,
    area: MapArea,
    territory: FeedingTerritory | None,
    claims: set[uuid.UUID] | None = None,
    feeders: list[feeding.Feeder] | None = None,
) -> MapAreaOut:
    """The area as `who` sees it; a territory's domain only if it is among the `claims`
    they see, and where their own characters, the `feeders`, may feed."""
    domain = area.domain_id if area.domain_id in (claims or set()) else None
    return MapAreaOut(
        id=area.id,
        kind=area.kind,  # type: ignore[arg-type]
        name=area.name or (territory.name if territory else ""),
        points=[(p[0], p[1]) for p in area.points],
        claimant=claimant_out(db, troupe, area),
        public=area.public,
        **dates_out(who, area, claim=area.kind == "claim"),
        current=area.kind == "claim" and maps.current(area, who.today),
        territory_id=area.territory_id,
        territory_archived=territory is not None and territory.archived_at is not None,
        territory=territory_facts(db, territory, feeders or []) if territory is not None else None,
        holder=holder_out(db, troupe, territory) if territory is not None else None,
        domain_id=domain,
        notes=area.notes if who.staff else "",
        editors=editors_out(db, who, area),
    )


def control_out(
    who: maps.Viewer, troupe: Troupe, control: map_control.Control | None
) -> PinControlOut | None:
    """Who controls a location, for who may be told (horatio.maps.sees_control)."""
    if control is None or not maps.sees_control(who):
        return None
    called = clan_names.troupe_name(troupe)
    return PinControlOut(
        by=[
            PinControllerOut(
                character_id=c.person.id,
                name=c.person.name,
                clan=clan_names.shown(c.clan, called) if c.clan else None,
                colour=clan_colours.COLOURS.of(troupe, c.clan) if c.clan else None,
            )
            for c in control.by
        ],
        since=control.since,
    )


def pin_out(
    who: maps.Viewer,
    troupe: Troupe,
    the_map: Map,
    pin: MapPin,
    location: Location | None,
    control: map_control.Control | None = None,
    quests: Sequence[Quest] = (),
) -> MapPinOut:
    """A pin `who` sees (horatio.maps.seen), so a private one's are staff's; a location's
    description and picture only where `who` sees those too, and who controls it and the
    quests under way there only where they are told those."""
    mine = location is not None and who.owns(location)
    if location is None:
        description = pin.description
        picture = pictures.pin_picture_url(the_map.id, pin.id, pin.picture_id)
    elif maps.sees_details(who, location):
        description = location.description
        picture = location_pictures.url(location.id, location.picture_id)
    else:
        description, picture = "", None
    return MapPinOut(
        id=pin.id,
        layer=maps.layer(who, location),
        location_id=pin.location_id,
        name=location.name if location else pin.label,
        x=pin.x,
        y=pin.y,
        venue=location is not None and location.id in who.venues,
        mine=mine,
        public=pin.public,
        auto=pin.auto,
        placed_from=pin.placed_from if who.staff or mine else "",
        locked=pin.locked,
        movable=maps.may_move(who, the_map, pin, location),
        notes=pin.notes if who.staff else "",
        pin_type=location.pin_type if location else pin.pin_type,  # type: ignore[arg-type]
        description=description,
        picture=picture,
        details_shown=who.staff and location is not None and location.details_shown,
        control=control_out(who, troupe, control),
        quests=[PinQuestOut(id=q.id, name=q.name) for q in quests]
        if maps.sees_control(who)
        else [],
        **dates_out(who, location or pin),
    )


def story_out(who: maps.Viewer, story: map_news.Story) -> MapStoryOut:
    return MapStoryOut(
        id=story.post.id,
        title=story.post.title,
        agency=story.agency.name,
        colour=story.agency.colour,
        x=story.place.x,
        y=story.place.y,
        **dates_out(who, story.dates),
    )


def map_out(db: Session, who: maps.Viewer, the_map: Map) -> MapOut:
    """The map as `who` sees it: through horatio.maps.seen, as every read of one is."""
    shown = maps.seen(db, who, the_map)
    view = None
    if (
        the_map.centre_lat is not None
        and the_map.centre_lon is not None
        and the_map.zoom is not None
    ):
        view = WorldView(lat=the_map.centre_lat, lon=the_map.centre_lon, zoom=the_map.zoom)
    bounds = the_map.bounds
    tiles = db.get(MapTileArea, the_map.tile_area_id) if the_map.tile_area_id else None
    troupe = db.get_one(Troupe, the_map.troupe_id)
    claims = {a.id for a, _ in shown.areas if a.kind == "claim"}
    # The viewer's own characters, while territories are played and one is on the map.
    feeds = who.territories and any(t is not None for _, t in shown.areas)
    feeders = feeding.feeders(db, troupe, who.characters) if feeds else []
    # Not so much as looked up for anyone who isn't told (#1655).
    held = [loc for _, loc in shown.pins if loc] if maps.sees_control(who) else []
    controlled = map_control.now(db, troupe, held)
    quests = map_control.under_way(db, troupe, held)
    return MapOut(
        **summary_out(the_map).model_dump(),
        view=view,
        bounds=(bounds[0], bounds[1], bounds[2], bounds[3]) if bounds else None,
        tile_area=tiles_out(tiles) if tiles else None,
        claims_shown=the_map.claims_shown,
        areas=[area_out(db, who, troupe, a, t, claims, feeders) for a, t in shown.areas],
        pins=[
            pin_out(
                who,
                troupe,
                the_map,
                p,
                loc,
                controlled.get(loc.id) if loc else None,
                quests.get(loc.id, ()) if loc else (),
            )
            for p, loc in shown.pins
        ],
        stories=[story_out(who, s) for s in shown.stories],
        placeable=[
            PlaceableOut(
                location_id=loc.id,
                name=loc.name,
                layer=maps.layer(who, loc),
                ended=map_dates.ended(loc, who.today),
            )
            for loc in maps.placeable(db, who, the_map)
        ],
        can_edit=who.staff,
        looks_back=maps.may_look_back(who),
        editing=[
            DomainEditingOut(domain_id=d, level=level)  # type: ignore[arg-type]
            for d, level in sorted(who.domains)
            if d in {a.id for a, _ in shown.areas}
        ],
    )


def troupe_of(db: Session, troupe_id: uuid.UUID) -> Troupe:
    troupe = db.get(Troupe, troupe_id)
    if troupe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such troupe.")
    return troupe


def looking(db: Session, user: User, troupe: Troupe, missing: str) -> maps.Viewer:
    """How `user` sees the troupe's maps; to a non-member, they aren't there."""
    who = maps.viewer(db, user, troupe)
    if who is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, missing)
    return who


def read_map(db: Session, user: User, map_id: uuid.UUID) -> tuple[Map, Troupe, maps.Viewer]:
    the_map = db.get(Map, map_id)
    if the_map is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such map.")
    troupe = db.get_one(Troupe, the_map.troupe_id)
    return the_map, troupe, looking(db, user, troupe, "No such map.")


def kept_map(db: Session, user: User, map_id: uuid.UUID) -> tuple[Map, Troupe, maps.Viewer]:
    """The map, for its troupe's running staff: 403 to its other members."""
    the_map, troupe, who = read_map(db, user, map_id)
    require_troupe_action(db, user, troupe, TroupeAction.MANAGE_MAPS)
    return the_map, troupe, who


@router.get("/troupes/{troupe_id}/maps")
def list_maps(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> list[MapSummaryOut]:
    """The troupe's maps, in their order, for its members."""
    troupe = troupe_of(db, troupe_id)
    looking(db, user, troupe, "No such troupe.")
    return [summary_out(m) for m in maps.listed(db, troupe)]


@router.get("/maps/{map_id}")
def read_one(map_id: uuid.UUID, db: DbSession, user: CurrentUser) -> MapOut:
    """A map with what the reader may see on it: all of it for running staff; for
    everyone else, the layers horatio.maps.seen gives them."""
    the_map, _, who = read_map(db, user, map_id)
    return map_out(db, who, the_map)


@router.get("/troupes/{troupe_id}/maps/members")
def list_members(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> list[MapMemberOut]:
    """Whose view of the troupe's maps its running staff can take (#1625)."""
    troupe = troupe_of(db, troupe_id)
    looking(db, user, troupe, "No such troupe.")
    require_troupe_action(db, user, troupe, TroupeAction.MANAGE_MAPS)
    return [
        MapMemberOut(
            user_id=m.user.id,
            name=m.user.display_name,
            handle=m.user.handle,
            role=m.role,
            keeps_maps=allows(m.role, TroupeAction.MANAGE_MAPS),
            characters=[
                MapMemberCharacterOut(id=c.id, name=c.name, home=c.home_troupe_id == troupe.id)
                for c in m.characters
            ],
        )
        for m in maps.members(db, troupe)
    ]


@router.get("/maps/{map_id}/as/{user_id}")
def read_as_player(
    map_id: uuid.UUID, user_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> MapOut:
    """The map as one of the troupe's members sees it as a player (#1625), for its
    running staff: the answer that member's own request gets, flags and all. Only to
    look at: every change is asked of staff as themselves."""
    the_map, troupe, _ = kept_map(db, user, map_id)
    member = db.get(User, user_id)
    who = maps.as_player(db, member, troupe) if member else None
    if who is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such member of this troupe.")
    return map_out(db, who, the_map)


@router.get("/maps/{map_id}/images/{image_id}/{name}", response_class=FileResponse)
def image_file(
    map_id: uuid.UUID, image_id: uuid.UUID, name: str, db: DbSession, user: CurrentUser
) -> FileResponse:
    """One of a map's picture's files, for its troupe's members, while it is the map's."""
    the_map, troupe, _ = read_map(db, user, map_id)
    root = pictures.upload_dir()
    path = (
        pictures.map_image_file(root, troupe.id, image_id, name)
        if root is not None and the_map.image_id == image_id
        else None
    )
    return image_response(path)


# --- keeping the maps -------------------------------------------------------------------


def view_of(body: WorldView | None) -> maps.View | None:
    return maps.View(body.lat, body.lon, body.zoom) if body else None


@router.post("/troupes/{troupe_id}/maps", status_code=status.HTTP_201_CREATED)
def add_map(troupe_id: uuid.UUID, body: MapIn, db: DbSession, user: CurrentUser) -> MapOut:
    """A new map, last in the troupe's order: a picture map, its picture uploaded next,
    or a real-world map, with where it opens. The troupe's first is its main map."""
    troupe = troupe_of(db, troupe_id)
    who = looking(db, user, troupe, "No such troupe.")
    require_troupe_action(db, user, troupe, TroupeAction.MANAGE_MAPS)
    made = maps.add(
        db,
        user,
        troupe,
        name=body.name,
        kind=body.kind,
        view=view_of(body.view),
        bounds=body.bounds,
        tile_area_id=body.tile_area_id,
    )
    # Its players' Havens and locations, placed from their addresses (#1523).
    map_placement.set_up(db, made)
    db.commit()
    return map_out(db, who, made)


@router.put("/troupes/{troupe_id}/maps/order")
def order_maps(
    troupe_id: uuid.UUID, body: MapOrderIn, db: DbSession, user: CurrentUser
) -> list[MapSummaryOut]:
    troupe = troupe_of(db, troupe_id)
    looking(db, user, troupe, "No such troupe.")
    require_troupe_action(db, user, troupe, TroupeAction.MANAGE_MAPS)
    found = maps.reorder(db, troupe, body.ids)
    db.commit()
    return [summary_out(m) for m in found]


@router.patch("/maps/{map_id}")
def change_map(map_id: uuid.UUID, body: MapChange, db: DbSession, user: CurrentUser) -> MapOut:
    """Rename a map, move a real-world map's view or area, show or hide its claims to
    players, or make it the troupe's main map."""
    the_map, troupe, who = kept_map(db, user, map_id)
    given = body.model_fields_set
    maps.change(
        db,
        user,
        troupe,
        the_map,
        name=body.name,
        view=view_of(body.view),
        bounds=body.bounds,
        clear_bounds="bounds" in given and body.bounds is None,
        tile_area_id=body.tile_area_id,
        clear_tiles="tile_area_id" in given and body.tile_area_id is None,
        claims_shown=body.claims_shown,
    )
    if body.main:
        maps.make_main(db, user, troupe, the_map)
    db.commit()
    return map_out(db, who, the_map)


@router.delete("/maps/{map_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_map(map_id: uuid.UUID, db: DbSession, user: CurrentUser) -> Response:
    """Delete a map with everything drawn on it; the next is main if it was. The
    locations and territories on it stay."""
    the_map, troupe, _ = kept_map(db, user, map_id)
    pins = maps.pin_pictures(db, the_map)
    image = maps.remove(db, user, troupe, the_map)
    db.commit()
    root = pictures.upload_dir()
    if image is not None and root is not None:
        pictures.remove(pictures.map_image_dir(root, troupe.id, image))
    for picture in pins:
        drop_pin_picture(troupe, picture)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/maps/{map_id}/image")
def upload_image(
    map_id: uuid.UUID,
    file: Annotated[UploadFile, File(description="JPEG, PNG, WebP or HEIC, up to 10 MB.")],
    db: DbSession,
    user: CurrentUser,
) -> MapOut:
    """A picture map's picture, new or replacing the one before, whose files go once
    this is saved. Kept whole up to 4096 px, transparency and all."""
    the_map, troupe, who = kept_map(db, user, map_id)
    if the_map.kind != "image":
        raise HTTPException(status.HTTP_409_CONFLICT, "Only a picture map has a picture.")
    root = uploads()
    image = read_upload(file)
    new = uuid.uuid4()
    directory = pictures.map_image_dir(root, troupe.id, new)
    with pictures.writing(directory):
        size = pictures.write_map_image(directory, image)
        old = maps.set_image(db, user, troupe, the_map, new, size)
        db.commit()
    if old is not None:
        pictures.remove(pictures.map_image_dir(root, troupe.id, old))
    return map_out(db, who, the_map)


# --- drawing on a map -------------------------------------------------------------------

# What a change can clear with null; null for anything else leaves it as it is.
AREA_NULLABLE = {
    "claimant",
    "claimant_id",
    "starts_on",
    "ends_on",
    "fade_days",
    "territory_id",
    "domain_id",
}
PIN_NULLABLE = {"location_id", "pin_type", "starts_on", "ends_on", "fade_days"}
# A territory's, which are its territory's and not the shape's.
TERRITORY_FIELDS = {"new_territory", "territory", "holder", "revoked"}


def changes(body: BaseModel, nullable: set[str]) -> dict[str, Any]:
    """The fields a change gives: null only for those that can be cleared."""
    return {
        k: v
        for k, v in body.model_dump(exclude_unset=True).items()
        if v is not None or k in nullable
    }


def area_of(db: Session, the_map: Map, area_id: uuid.UUID) -> MapArea:
    area = db.get(MapArea, area_id)
    if area is None or area.map_id != the_map.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such area on this map.")
    return area


def pin_of(db: Session, the_map: Map, pin_id: uuid.UUID) -> MapPin:
    pin = db.get(MapPin, pin_id)
    if pin is None or pin.map_id != the_map.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such pin on this map.")
    return pin


def claimant_given(
    db: Session, troupe: Troupe, area: MapArea, body: BorderPeriodIn, public: bool
) -> tuple[tuple[place_history.Person, ...], place_history.Claim]:
    """Who claimed a domain in an older period, as staff say it, ready to keep."""
    title = " ".join(body.claimant_title.split())
    sect = " ".join(body.claimant_sect.split())
    if body.claimant == "character":
        if body.claimant_id is None:
            raise unprocessable("Choose the character who claimed it.")
        asked = [place_history.Person(body.claimant_id, body.claimant_name)]
        people = place_history.checked_people(db, troupe, area, asked)
        # A character deleted since is a name.
        kind = "named" if any(p.id is None for p in people) else "character"
        return people, place_history.Claim(kind, title, sect, public)
    if body.claimant == "unclaimed" or body.claimant is None:
        return (), place_history.Claim("unclaimed", public=public)
    name = " ".join(body.claimant_name.split())
    if not name:
        raise unprocessable("Name the claimant.")
    if body.claimant == "sect":
        sect = ""
    return (place_history.Person(None, name),), place_history.Claim(
        body.claimant, title, sect, public
    )


def border_given(
    db: Session,
    troupe: Troupe,
    the_map: Map,
    area: MapArea,
    body: BorderPeriodIn,
    was: place_history.State | None = None,
) -> place_history.Given:
    """The border staff give, with what they leave out as it `was`, or for a new one, as the
    claim is now."""
    state = was or place_history.now_held(db, area)
    if state is None or state.claim is None:
        raise unprocessable("Only a domain claim has a border through time.")
    points = maps.checked_points(the_map, body.points) if body.points is not None else state.points
    public = state.claim.public if body.public is None else body.public
    people, claim = state.people, replace(state.claim, public=public)
    if body.claimant is not None:
        people, claim = claimant_given(db, troupe, area, body, public)
    given = place_history.State("border", people, points=points, claim=claim)
    return place_history.Given(body.starts_on, body.ends_on, given)


def told(db: Session, user: User, troupe: Troupe, the_map: Map, area: MapArea, change: str) -> None:
    """An editor's change to their domain, its border or a territory in it: logged, and
    told to staff (#1542)."""
    domain = area if area.kind == "claim" else db.get(MapArea, area.domain_id)
    if domain is None:
        return
    held = domain_editors.held(db, user, troupe)
    domain_editors.edited(db, user, troupe, the_map, domain, held, change)


def changed_words(db: Session, area: MapArea, given: dict[str, Any]) -> str:
    """What an editor changed, in a few words: "moved its border", "assigned the Rose
    Quarter to the Toreador"."""
    if area.kind == "claim":
        return "moved its border"
    territory = db.get_one(FeedingTerritory, area.territory_id)
    name = territory.name
    words: list[str] = []
    if "points" in given:
        words.append(f"moved {name}")
    if "domain_id" in given:
        words.append(f"moved {name} to another of its domains")
    if "holder" in given:
        held = territories.holder_words(db, territory)
        words.append(f"assigned {name} to {held}" if held else f"assigned {name} to no one")
    if given.get("revoked") is True:
        words.append(f"revoked {name}")
    elif given.get("revoked") is False:
        words.append(f"put {name} back on the list")
    return ", ".join(words) or f"changed {name}"


def holder_spec(
    db: Session, territory: FeedingTerritory, holder: TerritoryHolderIn
) -> territories.Spec:
    """The territory's spec with its new holder; its name and size as they are."""
    spec = territories.spec_of(territory)
    spec.holder_kind, spec.holder_clan = holder.kind, holder.clan
    if holder.kind == "character":
        spec.holder_ids = [holder.character_id] if holder.character_id else []
    elif holder.kind == "named":
        spec.held_by, spec.holder_ids = holder.held_by, holder.holder_ids
    return spec


def change_territory(
    db: Session,
    user: User,
    troupe: Troupe,
    territory_id: uuid.UUID,
    holder: TerritoryHolderIn | None,
    details: TerritoryDetailsIn | None = None,
) -> None:
    """Assign the territory, change its name, size and area, or both together: it changes
    on the list, on every map, and in feeding."""
    territory = territories.territory_of(db, troupe, territory_id)
    spec = holder_spec(db, territory, holder) if holder else territories.spec_of(territory)
    if details is not None:
        spec.name, spec.size, spec.area = details.name, details.size, details.area
    territories.save(db, user, troupe, spec, territory)


@router.post("/maps/{map_id}/areas", status_code=status.HTTP_201_CREATED)
def add_area(map_id: uuid.UUID, body: MapAreaIn, db: DbSession, user: CurrentUser) -> MapOut:
    """Draw a district, a domain claim or a feeding territory's shape: a territory on
    the list, or a new one, in a domain or none, and assigned as staff choose (#1543).
    A domain's editor (#1542) draws a new one in their domain, its size left to staff."""
    the_map, troupe, who = read_map(db, user, map_id)
    if not who.staff:
        given = {
            k
            for k in body.model_fields_set
            if getattr(body, k) != MapAreaIn.model_fields[k].default
        }
        holder = body.holder.kind if body.holder else None
        new = body.new_territory
        if not maps.may_draw_area(who, body.kind, body.domain_id, given, holder) or (
            new is not None and new.size != "small"
        ):
            require_troupe_action(db, user, troupe, TroupeAction.MANAGE_MAPS)
    fields = body.model_dump(exclude={*TERRITORY_FIELDS, "borders"})
    spec = maps.AreaSpec(**{**fields, "points": [list(p) for p in body.points]})
    # All of it or none: a new territory goes with its shape.
    with db.begin_nested():
        if body.kind == "territory" and body.new_territory is not None:
            if not territories.on(troupe):
                raise HTTPException(
                    status.HTTP_409_CONFLICT, "This troupe doesn't play feeding territories."
                )
            new = body.new_territory
            made = territories.save(
                db, user, troupe, territories.Spec(new.name, new.size, "", "", []), None
            )
            spec.territory_id = made.id
        area = maps.save_area(db, user, troupe, the_map, spec, None)
        if body.kind == "claim" and body.borders:
            borders = [border_given(db, troupe, the_map, area, b) for b in body.borders]
            place_history.put_back(db, user, troupe, area, borders)
        if body.kind == "territory" and body.holder is not None and spec.territory_id:
            change_territory(db, user, troupe, spec.territory_id, body.holder)
        if not who.staff and spec.territory_id is not None:
            drawn = db.scalars(
                select(MapArea).where(
                    MapArea.map_id == the_map.id, MapArea.territory_id == spec.territory_id
                )
            ).one()
            territory = db.get_one(FeedingTerritory, spec.territory_id)
            held = territories.holder_words(db, territory)
            told(
                db,
                user,
                troupe,
                the_map,
                drawn,
                f"drew {territory.name}, held by {held}" if held else f"drew {territory.name}",
            )
    db.commit()
    return map_out(db, who, the_map)


@router.patch("/maps/{map_id}/areas/{area_id}")
def change_area(
    map_id: uuid.UUID, area_id: uuid.UUID, body: MapAreaChange, db: DbSession, user: CurrentUser
) -> MapOut:
    """Change an area: its shape, or what it is. Ending a claim keeps it, as history. A
    territory's shape is assigned, moved to another domain, or revoked here too (#1543),
    and its name, size and area changed (#1622); these, who holds a territory, and whether
    it is on the list, are the same on every map. A domain's editor (#1542) changes a
    territory in their domain, but not its name, size or area, and at the borders level,
    their domain's border."""
    the_map, troupe, who = read_map(db, user, map_id)
    area = area_of(db, the_map, area_id)
    given = changes(body, AREA_NULLABLE)
    holder = body.holder.kind if body.holder else None
    if not maps.may_change_area(who, area, given, domain_to=body.domain_id, holder_kind=holder):
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_MAPS)
    spec = maps.spec_of(area)
    for key, value in given.items():
        if key not in TERRITORY_FIELDS:
            setattr(spec, key, [list(p) for p in value] if key == "points" else value)
    territory_fields = body.model_fields_set & TERRITORY_FIELDS
    if territory_fields and area.kind != "territory":
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Only a territory has a holder.")
    changes_territory = body.holder is not None or body.territory is not None
    # A Rack is checked against its domain, so one that stops being the Rack does so before
    # it moves to another domain, and one that becomes it does so after.
    first = body.holder is not None and body.holder.kind != "rack"
    with db.begin_nested():
        if body.revoked is False and area.territory_id is not None:
            territory = territories.territory_of(db, troupe, area.territory_id)
            territories.restore(db, user, troupe, territory)
        if changes_territory and first and spec.territory_id is not None:
            change_territory(db, user, troupe, spec.territory_id, body.holder, body.territory)
        maps.save_area(db, user, troupe, the_map, spec, area)
        if changes_territory and not first and area.territory_id is not None:
            change_territory(db, user, troupe, area.territory_id, body.holder, body.territory)
        if body.revoked and area.territory_id is not None:
            territory = territories.territory_of(db, troupe, area.territory_id)
            territories.archive(db, user, troupe, territory)
        if not who.staff:
            told(db, user, troupe, the_map, area, changed_words(db, area, given))
    db.commit()
    return map_out(db, who, the_map)


@router.delete("/maps/{map_id}/areas/{area_id}")
def remove_area(map_id: uuid.UUID, area_id: uuid.UUID, db: DbSession, user: CurrentUser) -> MapOut:
    """Rub an area out: a claim drawn by mistake, say. A claim that ended is ended,
    not rubbed out, to keep the domain's history."""
    the_map, troupe, who = kept_map(db, user, map_id)
    maps.remove_area(db, user, troupe, the_map, area_of(db, the_map, area_id))
    db.commit()
    return map_out(db, who, the_map)


@router.post("/maps/{map_id}/pins", status_code=status.HTTP_201_CREATED)
def add_pin(map_id: uuid.UUID, body: MapPinIn, db: DbSession, user: CurrentUser) -> MapOut:
    """Place a location's pin, a Haven's among them, or a plain labelled one. A player
    places their own by hand (#1523): their character's Haven, and on a real-world map
    a location their character controls, giving only where it goes."""
    the_map, troupe, who = read_map(db, user, map_id)
    location = db.get(Location, body.location_id) if body.location_id else None
    # Where it goes, and nothing a player has no say in.
    placing_only = not (
        body.label.strip()
        or body.public
        or body.locked
        or body.notes.strip()
        or body.description.strip()
        or body.pin_type
        or body.starts_on
        or body.ends_on
        or body.fade_days
    )
    if not (
        placing_only
        and location is not None
        and location.troupe_id == troupe.id
        and maps.may_place(who, the_map, location)
    ):
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_MAPS)
    maps.save_pin(db, user, troupe, the_map, maps.PinSpec(**body.model_dump()), None)
    db.commit()
    return map_out(db, who, the_map)


@router.patch("/maps/{map_id}/pins/{pin_id}")
def change_pin(
    map_id: uuid.UUID, pin_id: uuid.UUID, body: MapPinChange, db: DbSession, user: CurrentUser
) -> MapOut:
    """Move a pin, or change what it is. A player moves their own (horatio.maps.may_move,
    #1523), giving only where it goes, unless staff locked it; anything else is staff's."""
    the_map, troupe, who = read_map(db, user, map_id)
    pin = pin_of(db, the_map, pin_id)
    location = db.get(Location, pin.location_id) if pin.location_id else None
    given = changes(body, PIN_NULLABLE)
    moving_only = set(given) <= {"x", "y"}
    if not maps.sees_pin(who, pin, location):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such pin on this map.")
    if not (moving_only and maps.may_move(who, the_map, pin, location)):
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_MAPS)
    spec = maps.spec_of_pin(pin)
    for key, value in given.items():
        setattr(spec, key, value)
    picture = pin.picture_id
    maps.save_pin(db, user, troupe, the_map, spec, pin)
    db.commit()
    # Made a location's pin, it shows the location's, and its own picture goes.
    if picture is not None and pin.picture_id is None:
        drop_pin_picture(troupe, picture)
    return map_out(db, who, the_map)


@router.delete("/maps/{map_id}/pins/{pin_id}")
def remove_pin(map_id: uuid.UUID, pin_id: uuid.UUID, db: DbSession, user: CurrentUser) -> MapOut:
    """Take a pin off the map, and its picture with it."""
    the_map, troupe, who = kept_map(db, user, map_id)
    picture = maps.remove_pin(db, pin_of(db, the_map, pin_id))
    db.commit()
    drop_pin_picture(troupe, picture)
    return map_out(db, who, the_map)


# --- a labelled pin's picture (#1549) -----------------------------------------------------


def drop_pin_picture(troupe: Troupe, picture_id: uuid.UUID | None) -> None:
    root = pictures.upload_dir()
    if root is not None and picture_id is not None:
        pictures.remove(pictures.pin_picture_dir(root, troupe.id, picture_id))


@router.post("/maps/{map_id}/pins/{pin_id}/picture")
def upload_pin_picture(
    map_id: uuid.UUID,
    pin_id: uuid.UUID,
    file: Annotated[UploadFile, File(description="JPEG, PNG, WebP or HEIC, up to 10 MB.")],
    db: DbSession,
    user: CurrentUser,
) -> MapOut:
    """A labelled pin's picture, new or replacing the one before, whose files go once
    this is saved. Kept as a post's is, 1200 and 600 px wide."""
    the_map, troupe, who = kept_map(db, user, map_id)
    pin = pin_of(db, the_map, pin_id)
    if pin.location_id is not None:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "A location's pin shows its location: only a labelled pin has a picture.",
        )
    root = uploads()
    image = read_upload(file)
    new = uuid.uuid4()
    directory = pictures.pin_picture_dir(root, troupe.id, new)
    with pictures.writing(directory):
        pictures.write_post_picture(directory, image)
        old = maps.set_pin_picture(pin, new)
        db.commit()
    drop_pin_picture(troupe, old)
    return map_out(db, who, the_map)


@router.delete("/maps/{map_id}/pins/{pin_id}/picture")
def remove_pin_picture(
    map_id: uuid.UUID, pin_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> MapOut:
    """Take a labelled pin's picture away, its files with it."""
    the_map, troupe, who = kept_map(db, user, map_id)
    pin = pin_of(db, the_map, pin_id)
    old = maps.set_pin_picture(pin, None)
    db.commit()
    drop_pin_picture(troupe, old)
    return map_out(db, who, the_map)


@router.get(
    "/maps/{map_id}/pins/{pin_id}/pictures/{picture_id}/{name}", response_class=FileResponse
)
def pin_picture_file(
    map_id: uuid.UUID,
    pin_id: uuid.UUID,
    picture_id: uuid.UUID,
    name: str,
    db: DbSession,
    user: CurrentUser,
) -> FileResponse:
    """One of a labelled pin's picture's files, for whoever sees the pin (horatio.maps
    .sees_pin), while it is the pin's: a private pin's is staff's alone."""
    the_map, troupe, who = read_map(db, user, map_id)
    pin = db.get(MapPin, pin_id)
    root = pictures.upload_dir()
    path = (
        pictures.pin_picture_file(root, troupe.id, picture_id, name)
        if root is not None
        and pin is not None
        and pin.map_id == the_map.id
        and pin.location_id is None
        and pin.picture_id == picture_id
        and maps.sees_pin(who, pin, None)
        else None
    )
    return image_response(path)


# --- domain editors ---------------------------------------------------------------------


def domain_on(db: Session, the_map: Map, area_id: uuid.UUID) -> MapArea:
    area = area_of(db, the_map, area_id)
    if not maps.is_domain(area):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such domain on this map.")
    return area


@router.put("/maps/{map_id}/areas/{area_id}/editors/{character_id}")
def grant_editor(
    map_id: uuid.UUID,
    area_id: uuid.UUID,
    character_id: uuid.UUID,
    body: DomainEditorIn,
    db: DbSession,
    user: CurrentUser,
) -> MapOut:
    """Let a character, a PC or an NPC, edit a domain (#1542): its feeding grounds, or
    its borders too. Its player gets the tools; an NPC's, those it is assigned to."""
    the_map, troupe, who = kept_map(db, user, map_id)
    domain = domain_on(db, the_map, area_id)
    domain_editors.grant(db, user, troupe, the_map, domain, character_id, body.level)
    db.commit()
    return map_out(db, who, the_map)


@router.delete("/maps/{map_id}/areas/{area_id}/editors/{character_id}")
def remove_editor(
    map_id: uuid.UUID, area_id: uuid.UUID, character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> MapOut:
    """Take a domain's tools from a character. What it recorded stays as it is."""
    the_map, troupe, who = kept_map(db, user, map_id)
    domain = domain_on(db, the_map, area_id)
    domain_editors.remove(db, user, troupe, the_map, domain, character_id)
    db.commit()
    return map_out(db, who, the_map)


@router.get("/maps/{map_id}/characters")
def character_names(map_id: uuid.UUID, db: DbSession, user: CurrentUser) -> list[CharacterNameOut]:
    """The troupe's characters a domain's editor may give a personal domain to (#1542):
    those at home on its Who's Who, its PCs and the NPCs players know of, by name and
    nothing else. For staff, and for those who edit a domain on the map."""
    the_map, troupe, who = read_map(db, user, map_id)
    if not who.staff:
        on_map = set(db.scalars(select(MapArea.id).where(MapArea.map_id == the_map.id)))
        if not any(d in on_map for d, _ in who.domains):
            require_troupe_action(db, user, troupe, TroupeAction.MANAGE_MAPS)
    found = whos_who.members(db, troupe, whos_who.titles_held(db, troupe))
    return [
        CharacterNameOut(id=c.id, name=c.name, kind=c.kind)
        for c in found
        # At home here, as a personal domain's holder is; no NPC staff archived.
        if troupe.id in (c.home_troupe_id, c.owner_troupe_id) and c.archived_at is None
    ]


# --- clan colours -----------------------------------------------------------------------


def colours_out(db: Session, user: User, troupe: Troupe) -> ClanColoursOut:
    who = looking(db, user, troupe, "No such troupe.")
    return ClanColoursOut(
        clans=[
            ClanColourOut(clan=c.name, colour=c.colour, default=c.default, changed=c.changed)
            for c in clan_colours.COLOURS.palette(db, troupe)
        ],
        can_edit=who.staff and troupe.archived_at is None,
    )


@router.get("/troupes/{troupe_id}/clan-colours")
def read_clan_colours(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> ClanColoursOut:
    """The colours the troupe's maps show the clans' territories in, for its members."""
    return colours_out(db, user, troupe_of(db, troupe_id))


@router.put("/troupes/{troupe_id}/clan-colours")
def change_clan_colour(
    troupe_id: uuid.UUID, body: ClanColourIn, db: DbSession, user: CurrentUser
) -> ClanColoursOut:
    """Show a clan's territories in a colour of the troupe's own, or in Horatio's again."""
    troupe = troupe_of(db, troupe_id)
    looking(db, user, troupe, "No such troupe.")
    require_troupe_action(db, user, troupe, TroupeAction.MANAGE_MAPS)
    clan_colours.COLOURS.change(db, user, troupe, body.clan, body.colour)
    db.commit()
    return colours_out(db, user, troupe)


# --- sect colours -----------------------------------------------------------------------


def sect_colours_out(db: Session, user: User, troupe: Troupe) -> SectColoursOut:
    who = looking(db, user, troupe, "No such troupe.")
    return SectColoursOut(
        sects=[
            SectColourOut(sect=c.name, colour=c.colour, default=c.default, changed=c.changed)
            for c in sect_colours.COLOURS.palette(db, troupe)
        ],
        can_edit=who.staff and troupe.archived_at is None,
    )


@router.get("/troupes/{troupe_id}/sect-colours")
def read_sect_colours(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> SectColoursOut:
    """The colours the troupe's maps show the sects' domains in, for its members."""
    return sect_colours_out(db, user, troupe_of(db, troupe_id))


@router.put("/troupes/{troupe_id}/sect-colours")
def change_sect_colour(
    troupe_id: uuid.UUID, body: SectColourIn, db: DbSession, user: CurrentUser
) -> SectColoursOut:
    """Show a sect's domains in a colour of the troupe's own, or in Horatio's again."""
    troupe = troupe_of(db, troupe_id)
    looking(db, user, troupe, "No such troupe.")
    require_troupe_action(db, user, troupe, TroupeAction.MANAGE_MAPS)
    sect_colours.COLOURS.change(db, user, troupe, body.sect, body.colour)
    db.commit()
    return sect_colours_out(db, user, troupe)
