"""A troupe's domain maps (#1518, #1519; CONTEXT.md: Map, District, Domain Claim, Map
Pin): what the troupe already records in lists, drawn where it is in the city.

A map is an uploaded picture, whose shapes and pins are kept as fractions of its width
and height (0 to 1, from the top left), or a real-world map, kept in longitude and
latitude (as [x, y] = [lon, lat]). A troupe has any number, and one is its main map.
On a map are:

- **areas**, each a shape: a **district**, a name for finding one's way; a **domain
  claim**, a part of the city claimed by a sect, a character (one holding a title,
  say), someone named in words (an NPC group) or declared unclaimed, public or secret,
  from one day to another; or a **feeding territory's** shape, one of the troupe's
  territories (horatio.territories) drawn on the map;
- **pins**: one of the troupe's locations, Havens included (horatio.locations), or a
  plain point staff label. A pin says who put it where it is, and whether Horatio
  placed it from the location's address (#1523).

Its running staff keep the maps and draw on them (TroupeAction.MANAGE_MAPS). Every
member of the troupe reads them, seeing only what `seen` lets them: it is the one
place that says so, and every read of a map comes through it. The map is another view
of the records, never a way round their rules:

- running staff, and the custodian with custodian access on, see everything,
  secret and ended claims and every location's pin among it;
- everyone else in the troupe, narrators too (a narrator sees what a player does, and
  their role lets them see no location), sees the districts; the public claims that
  are current, unless staff hide claims on that map; the feeding territories' shapes
  while the troupe plays territories and the territory is on its list, as its list is
  read; the pins of Elysiums and of the venue of a game not yet over (as members read
  a game's venue, horatio.venues); their own characters' Havens; and the locations
  their characters control, alone or jointly. That last is new with #1518: until then
  a controller's player learnt only their names (horatio.location_quests); and
  plain pins staff make public.

A labelled pin says more of itself with a description and a picture (#1549), seen with
the pin and by no one else: a private pin's, by staff alone, its picture's address too.

A location's pin says what its location does (#1608): its description and picture go to
staff, to a Haven's own player, and to anyone else who sees the pin only where staff let
players see them (`sees_details`; `Location.details_shown`, off to begin with). No one
else is told there are any. The picture's address asks the same (`sees_picture`). A pin's
type (horatio.pin_types) is seen with the pin.

Anything on a map can have a day it begins and a day it ends (#1637; horatio.map_dates):
a claim, a district, a feeding territory's shape, a labelled point, and a location, whose
pins go with it. Players are sent nothing that has ended or not yet begun, a location's
description and picture and their own Haven's pin among it; staff see it all still. One
can also fade as its end comes near (`map_dates.fade`).

Players' own pins (#1523; horatio.map_placement places them from addresses): a player
moves the pins of their own characters' Havens, and on a real-world map those of the
locations their characters control, unless staff lock one (`may_move`). With none yet,
they place one by hand where they may move it (`may_place`). Running staff move and
place any.

Domain editors (#1542; horatio.domain_editors): staff let a character edit a domain,
its feeding territories inside its border, or its border too (`may_edit_domain`,
`may_change_area`). Its player sees the map as a player does, but for that domain,
shown to them while it holds, though it is secret.

News stories (#1639; horatio.map_news) are on the map where they happened, on a layer of
their own, while the troupe has them there: only those published, which every member may
read, and to players only once their day has come and until they have faded (`sees_story`).

Looking back (#1640; horatio.map_past): a map on a day gone by, what was there then alone,
for staff, and for players where the troupe lets them (`may_look_back`), who are otherwise
sent nothing of it. `looking_back` is the viewer of such a day, asked of the same rules, by
which a player sees only what the whole troupe could: a claim public that day and still
public now (`saw_claim`), and none for being a domain's editor; a location for being an
Elysium that year, or one of their own now, and none for a game to come.

Who controls a location (#1655; horatio.map_control), with whoever shares it, since when,
their clans and the quests under way there, is told only to the staff who keep the troupe's
locations (`sees_control`): today and on any day gone by. Nobody else is told even that a
location is controlled, of one their own character controls either, but that it is theirs.

Staff see a map as one of the troupe's players sees it (#1625), to check it before a
game: `as_player` is that player's own Viewer, given to the same `seen`. It only ever
reads: what staff may change is asked of staff themselves.
"""

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field, replace
from datetime import date
from typing import Literal

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from horatio import (
    audit,
    domain_editors,
    map_dates,
    map_news,
    map_tiles,
    place_history,
    shapes,
    territories,
    troupe_zones,
)
from horatio.models import (
    Character,
    FeedingTerritory,
    Location,
    Map,
    MapArea,
    MapPin,
    MapTileArea,
    ScheduledGame,
    Troupe,
    TroupeMembership,
    TroupeStaff,
    User,
)
from horatio.permissions import (
    Role,
    TroupeAction,
    acting_as_custodian,
    is_member,
    may,
    member_troupe_ids,
    troupe_role,
)
from horatio.sheets import conflict, unprocessable

KINDS = ("image", "world")
AREA_KINDS = ("district", "claim", "territory")
CLAIMANTS = ("sect", "character", "named", "unclaimed")
# The most points a shape has, and the fewest.
MOST_POINTS = 2000
FEWEST_POINTS = 3

Point = tuple[float, float]
Layer = Literal["elysiums", "havens", "locations", "labels"]


# --- who sees what ----------------------------------------------------------------------


@dataclass(frozen=True)
class Viewer:
    """Someone in a troupe, looking at its maps: what they may see of them."""

    # Running staff, or the custodian with custodian access on: everything.
    staff: bool
    # They keep the troupe's locations too, and so are told who controls each
    # (`sees_control`).
    controllers: bool = False
    # Their own characters, active PCs: their Havens, and what they control.
    characters: frozenset[uuid.UUID] = field(default_factory=frozenset[uuid.UUID])
    # The troupe plays feeding territories (horatio.territories.on).
    territories: bool = False
    # The troupe's locations where a game not yet over is held.
    venues: frozenset[uuid.UUID] = field(default_factory=frozenset[uuid.UUID])
    # Today, on the troupe's clock: what has begun and not ended.
    today: date = date.min
    # The troupe has its news stories on its maps (#1639).
    news: bool = False
    # The troupe lets its players look back through its maps (#1640).
    past: bool = False
    # `today` is a day gone by, looked back at (`looking_back`).
    back: bool = False
    # The domains they edit (#1542; horatio.domain_editors), each at its highest level:
    # "feeding" or "borders". Never staff's, who edit every domain.
    domains: frozenset[tuple[uuid.UUID, str]] = field(
        default_factory=frozenset[tuple[uuid.UUID, str]]
    )

    def level(self, domain_id: uuid.UUID | None) -> str | None:
        """How far they edit the domain: "feeding", "borders", or None."""
        return next((lv for d, lv in self.domains if d == domain_id), None)

    def owns(self, location: Location) -> bool:
        """The location is one of their characters' Havens, or one they control."""
        return any(
            c in self.characters
            for c in (location.haven_of_id, location.controller_id, location.joint_id)
            if c is not None
        )

    def haven(self, location: Location) -> bool:
        """The location is one of their characters' Havens."""
        return location.haven_of_id is not None and location.haven_of_id in self.characters


def viewer(db: Session, user: User, troupe: Troupe) -> Viewer | None:
    """How `user` sees the troupe's maps; None if they are no member of it, to whom its
    maps aren't there. An archived troupe's are only the custodian's."""
    if not (is_member(db, user, troupe) or acting_as_custodian(user, troupe)):
        return None
    role = troupe_role(db, user, troupe)
    staff = may(user, role, TroupeAction.MANAGE_MAPS, troupe)
    who = _viewer(db, user, troupe, staff=staff)
    if staff and may(user, role, TroupeAction.MANAGE_LOCATIONS, troupe):
        return replace(who, controllers=True)
    return who


def as_player(db: Session, user: User, troupe: Troupe) -> Viewer | None:
    """How `user` sees the troupe's maps as a player, with all their characters (#1625):
    as `viewer` has it for anyone who doesn't keep the maps, and for running staff, what
    a player with their characters would see. None if they are no member of it: the
    custodian's powers make nobody one here."""
    if troupe.id not in member_troupe_ids(db, user):
        return None
    return _viewer(db, user, troupe, staff=False)


def _viewer(db: Session, user: User, troupe: Troupe, *, staff: bool) -> Viewer:
    characters = db.scalars(
        select(Character.id).where(
            Character.kind == "pc", Character.player_id == user.id, Character.status == "active"
        )
    )
    venues = db.scalars(
        select(ScheduledGame.location_id).where(
            ScheduledGame.troupe_id == troupe.id,
            ScheduledGame.location_id.is_not(None),
            ScheduledGame.ends_at > troupe_zones.now(),
        )
    )
    domains: dict[uuid.UUID, domain_editors.Level] = {}
    if not staff:
        domains = domain_editors.levels(domain_editors.held(db, user, troupe))
    return Viewer(
        staff=staff,
        characters=frozenset(characters),
        territories=territories.on(troupe),
        venues=frozenset(v for v in venues if v is not None),
        today=troupe_zones.rule_day(troupe),
        news=troupe.map_news,
        past=troupe.map_past,
        domains=frozenset(domains.items()),
    )


@dataclass(frozen=True)
class Member:
    """A member of a troupe, whose view of its maps staff can take (#1625)."""

    user: User
    # Their role on its staff, if any.
    role: Role | None
    # Their active characters in it, by name, home and visiting.
    characters: list[Character]


def members(db: Session, troupe: Troupe) -> list[Member]:
    """Everyone `as_player` answers for: the troupe's staff and its players, by name."""
    roles = {
        user_id: Role(role)
        for user_id, role in db.execute(
            select(TroupeStaff.user_id, TroupeStaff.role).where(TroupeStaff.troupe_id == troupe.id)
        )
    }
    roles[troupe.lead_user_id] = Role.LEAD_STORYTELLER
    playing: dict[uuid.UUID, list[Character]] = {}
    for character in db.scalars(
        select(Character)
        .join(TroupeMembership, TroupeMembership.character_id == Character.id)
        .where(
            TroupeMembership.troupe_id == troupe.id,
            TroupeMembership.left_at.is_(None),
            Character.kind == "pc",
            Character.status == "active",
            Character.player_id.is_not(None),
        )
        .order_by(Character.name, Character.id)
    ):
        if character.player_id is not None:
            playing.setdefault(character.player_id, []).append(character)
    people = db.scalars(
        select(User)
        .where(User.id.in_(roles.keys() | playing.keys()))
        .order_by(User.display_name, User.handle)
    )
    return [Member(u, roles.get(u.id), playing.get(u.id, [])) for u in people]


def current(area: MapArea, today: date) -> bool:
    """An area begun and not ended: it ends on its end date."""
    return map_dates.there(area, today)


def may_look_back(who: Viewer) -> bool:
    """Whether they may see the map on a day gone by (#1640): staff, always; a player, where
    the troupe lets its players."""
    return who.staff or who.past


def looking_back(who: Viewer, day: date) -> Viewer:
    """The viewer on a day gone by (#1640). What they are today gives them nothing of it: a
    game to come is of today, and a domain's editor sees what any player does."""
    return replace(who, today=day, back=True, venues=frozenset(), domains=frozenset())


def saw_claim(then: Viewer, the_map: Map, area: MapArea, claim: place_history.Claim | None) -> bool:
    """Whether they see the domain claim on a day gone by, as it was then (#1640): never
    where that isn't known. A player, one public that day, and public now: one made secret
    since is secret all through."""
    if claim is None or not current(area, then.today):
        return False
    return then.staff or (claim.public and sees_area(then, the_map, area, None))


def is_elysium(who: Viewer, location: Location) -> bool:
    """An Elysium; on a day gone by, from the year it has been one since."""
    since = location.elysium_since
    return since is not None and (not who.back or since <= who.today.year)


def sees_area(who: Viewer, the_map: Map, area: MapArea, territory: FeedingTerritory | None) -> bool:
    if who.staff:
        return True
    if not current(area, who.today):
        return False
    if area.kind == "district":
        return True
    if area.kind == "claim":
        # A domain they edit, while it holds, though it is secret (#1542).
        if who.level(area.id) is not None:
            return True
        return the_map.claims_shown and area.public
    if territory is None or not who.territories:
        return False
    # On its list; on a day gone by, whoever looks back has asked that of the day itself.
    return territory.archived_at is None or who.back


def sees_pin(who: Viewer, pin: MapPin, location: Location | None) -> bool:
    if who.staff:
        return True
    if location is None:
        return pin.public and map_dates.there(pin, who.today)
    return sees_location(who, location)


def sees_location(who: Viewer, location: Location) -> bool:
    """Whether they see the location where it is on a map."""
    if who.staff:
        return True
    if not map_dates.there(location, who.today):
        return False
    return is_elysium(who, location) or location.id in who.venues or who.owns(location)


def sees_control(who: Viewer) -> bool:
    """Whether they are told who controls the locations on a map, and of the quests under
    way there (#1655): only staff who keep the troupe's locations, as on their list."""
    return who.staff and who.controllers


def sees_story(who: Viewer, story: map_news.Story) -> bool:
    """Whether they see the news story on the map (#1639): on nobody's while the troupe's
    switch is off, or unless it is a published story, never an announcement; then staff,
    always, and everyone else from the day it counts from until it has faded."""
    if not who.news or story.post.kind != "news" or story.post.status != "published":
        return False
    return who.staff or map_dates.there(story.dates, who.today)


def sees_details(who: Viewer, location: Location) -> bool:
    """Whether they see the location's description and picture on a map (#1608): staff,
    always; its own player for a Haven, and anyone else where staff let players, while they
    see its pin."""
    if who.staff:
        return True
    return sees_location(who, location) and (who.haven(location) or location.details_shown)


def sees_picture(db: Session, user: User, location: Location) -> bool:
    """Whether they may have the location's picture, by its address: whoever keeps the
    troupe's locations; the player of the character whose Haven it is, who sees it on
    the character's sheet, retired or not; and whoever sees it on one of the troupe's
    maps, with its details. None of them but its keepers once it has ended (#1637)."""
    troupe = db.get_one(Troupe, location.troupe_id)
    if may(user, troupe_role(db, user, troupe), TroupeAction.MANAGE_LOCATIONS, troupe):
        return True
    if not map_dates.there(location, troupe_zones.rule_day(troupe)):
        return False
    owner = db.get(Character, location.haven_of_id) if location.haven_of_id else None
    if owner is not None and owner.kind == "pc" and owner.player_id == user.id:
        return True
    if not location.details_shown:
        return False
    who = viewer(db, user, troupe)
    if who is None or not sees_details(who, location):
        return False
    return (
        db.scalar(select(MapPin.id).where(MapPin.location_id == location.id).limit(1)) is not None
    )


def may_place(who: Viewer, the_map: Map, location: Location) -> bool:
    """Whether they may put the location's pin on the map by hand (#1523): staff, any;
    a player, their own Haven's, and on a real-world map the locations their characters
    control too. On a picture there are no streets to find an address on, and staff
    place the locations there, and any that has ended."""
    if who.staff:
        return True
    if not map_dates.there(location, who.today):
        return False
    return who.haven(location) or (the_map.kind == "world" and who.owns(location))


def may_move(who: Viewer, the_map: Map, pin: MapPin, location: Location | None) -> bool:
    """Whether they may move the pin: staff, any; a player, one they may place, unless
    staff lock it."""
    if who.staff:
        return True
    return location is not None and not pin.locked and may_place(who, the_map, location)


def may_edit_domain(who: Viewer, domain_id: uuid.UUID | None, level: str = "feeding") -> bool:
    """Whether they may edit the domain at `level` (#1542; horatio.domain_editors):
    staff, any; an editor, their own, as far as their grant goes."""
    if who.staff:
        return True
    return domain_id is not None and domain_editors.rank(who.level(domain_id)) >= (
        domain_editors.rank(level)
    )


# What an editor may change of their domain's border: its points, and nothing else.
BORDER_FIELDS = frozenset({"points"})
# What an editor gives drawing a feeding territory in their domain, a new one; and
# changing one there: its shape, who holds it, the domain (another of theirs), and
# whether it is revoked. Its name, size and area (`territory`, #1622) are staff's.
DRAWING_FIELDS = frozenset({"kind", "points", "domain_id", "new_territory", "holder"})
TERRITORY_CHANGES = frozenset({"points", "domain_id", "holder", "revoked"})
# Whom an editor assigns a territory to: a clan, a character as a personal domain, the
# Rack, or no one. Words for a pack are the Feeding territories list's, which is staff's.
EDITOR_HOLDERS = frozenset({"unassigned", "clan", "character", "rack"})


def may_draw_area(
    who: Viewer,
    kind: str,
    domain_id: uuid.UUID | None,
    fields: Iterable[str],
    holder_kind: str | None = None,
) -> bool:
    """Whether they may draw the area, giving these `fields`: staff, any; an editor, a
    new feeding territory in a domain they edit, assigned to a clan, a character, the
    Rack or no one."""
    if who.staff:
        return True
    given = set(fields)
    return (
        kind == "territory"
        and given <= DRAWING_FIELDS
        and "new_territory" in given
        and (holder_kind is None or holder_kind in EDITOR_HOLDERS)
        and may_edit_domain(who, domain_id)
    )


def may_change_area(
    who: Viewer,
    area: MapArea,
    fields: Iterable[str],
    *,
    domain_to: uuid.UUID | None = None,
    holder_kind: str | None = None,
) -> bool:
    """Whether they may make the change, giving these `fields`, to the area: staff, any;
    an editor at the borders level, the points of their own domain's border; and any
    editor, a feeding territory's shape in a domain they edit, kept in one they edit
    (`domain_to`, if it moves), and whom it is assigned to. Districts, pins, and claims
    for other sects and holders are staff's."""
    if who.staff:
        return True
    given = set(fields)
    if area.kind == "claim":
        return given <= BORDER_FIELDS and may_edit_domain(who, area.id, "borders")
    if area.kind == "territory":
        return (
            given <= TERRITORY_CHANGES
            and current(area, who.today)
            and may_edit_domain(who, area.domain_id)
            and ("domain_id" not in given or may_edit_domain(who, domain_to))
            and (holder_kind is None or holder_kind in EDITOR_HOLDERS)
        )
    return False


def placeable(db: Session, who: Viewer, the_map: Map) -> list[Location]:
    """The locations they may put on the map by hand that aren't on it yet: a player's
    own (`may_place`); for staff, any of the troupe's."""
    pinned = select(MapPin.location_id).where(
        MapPin.map_id == the_map.id, MapPin.location_id.is_not(None)
    )
    query = select(Location).where(
        Location.troupe_id == the_map.troupe_id, Location.id.not_in(pinned)
    )
    if not who.staff:
        if not who.characters:
            return []
        mine = list(who.characters)
        query = query.where(
            or_(
                Location.haven_of_id.in_(mine),
                Location.controller_id.in_(mine),
                Location.joint_id.in_(mine),
            )
        )
    found = db.scalars(query.order_by(Location.name, Location.id))
    return [loc for loc in found if may_place(who, the_map, loc)]


def layer(who: Viewer, location: Location | None) -> Layer:
    """Which of the map's layers a pin is on: Elysiums and the venue; Havens; other
    locations; or labels, a plain pin's."""
    if location is None:
        return "labels"
    if is_elysium(who, location) or location.id in who.venues:
        return "elysiums"
    if location.kind == "haven" or location.haven_of_id is not None:
        return "havens"
    return "locations"


@dataclass(frozen=True)
class Seen:
    """What of a map a viewer sees: its areas, each with its territory if it is one's
    shape, and its pins, each with its location if it is one's."""

    map: Map
    viewer: Viewer
    areas: list[tuple[MapArea, FeedingTerritory | None]]
    pins: list[tuple[MapPin, Location | None]]
    # The news stories that happened there, the newest first (#1639).
    stories: list[map_news.Story] = field(default_factory=list[map_news.Story])


def everything(db: Session, who: Viewer, the_map: Map) -> Seen:
    """All that is on the map, whoever may see it: for `seen` and horatio.map_past, which
    leave out what `who` may not. News stories only where the troupe has them there."""
    areas = db.execute(
        select(MapArea, FeedingTerritory)
        .outerjoin(FeedingTerritory, MapArea.territory_id == FeedingTerritory.id)
        .where(MapArea.map_id == the_map.id)
        .order_by(MapArea.kind, MapArea.name, MapArea.created_at, MapArea.id)
    ).all()
    pins = db.execute(
        select(MapPin, Location)
        .outerjoin(Location, MapPin.location_id == Location.id)
        .where(MapPin.map_id == the_map.id)
        .order_by(func.coalesce(Location.name, MapPin.label), MapPin.id)
    ).all()
    stories: list[map_news.Story] = []
    if who.news:
        stories = map_news.on_map(db, db.get_one(Troupe, the_map.troupe_id), the_map)
    return Seen(
        map=the_map,
        viewer=who,
        areas=[(a, t) for a, t in areas],
        pins=[(p, loc) for p, loc in pins],
        stories=stories,
    )


def seen(db: Session, who: Viewer, the_map: Map) -> Seen:
    """The map as `who` may see it: the one place that says, for every read of a map as it
    is today. horatio.map_past asks the same rules of the days before."""
    found = everything(db, who, the_map)
    return replace(
        found,
        areas=[(a, t) for a, t in found.areas if sees_area(who, the_map, a, t)],
        pins=[(p, loc) for p, loc in found.pins if sees_pin(who, p, loc)],
        stories=[s for s in found.stories if sees_story(who, s)],
    )


def drawable(db: Session, the_map: Map) -> bool:
    """Whether the map screen can draw it: a picture map with its picture, or a real-world
    map whose tiles are ready, where those are switched on (`drawable` in mapLayers.ts)."""
    if the_map.kind == "image":
        return the_map.image_id is not None
    tiles = db.get(MapTileArea, the_map.tile_area_id) if the_map.tile_area_id else None
    return map_tiles.available() and tiles is not None and tiles.state == "ready"


def territories_drawn(db: Session, who: Viewer, troupe: Troupe) -> dict[uuid.UUID, set[uuid.UUID]]:
    """The maps each of the troupe's feeding territories is drawn on, of the shapes `who`
    sees (`sees_area`); one with none is left out."""
    found: dict[uuid.UUID, set[uuid.UUID]] = {}
    rows = db.execute(
        select(MapArea, FeedingTerritory, Map)
        .join(FeedingTerritory, MapArea.territory_id == FeedingTerritory.id)
        .join(Map, MapArea.map_id == Map.id)
        .where(Map.troupe_id == troupe.id)
    )
    for area, territory, the_map in rows:
        if sees_area(who, the_map, area, territory):
            found.setdefault(territory.id, set()).add(the_map.id)
    return found


# --- maps -------------------------------------------------------------------------------


def listed(db: Session, troupe: Troupe) -> list[Map]:
    """The troupe's maps, in their order."""
    return list(
        db.scalars(
            select(Map)
            .where(Map.troupe_id == troupe.id)
            .order_by(Map.position, Map.created_at, Map.id)
        )
    )


@dataclass(frozen=True)
class View:
    """Where a world map opens: its centre and zoom."""

    lat: float
    lon: float
    zoom: float


def checked_bounds(bounds: Sequence[float] | None) -> list[float] | None:
    if bounds is None:
        return None
    west, south, east, north = bounds
    if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
        raise unprocessable("A map's area runs west to east and south to north.")
    return [west, south, east, north]


def checked_tiles(db: Session, tile_area_id: uuid.UUID | None) -> uuid.UUID | None:
    """One of the parts of the world Horatio keeps tiles for (horatio.map_tiles), which
    the map is to show: no longer unused, and kept from the upkeep till it is saved."""
    if tile_area_id is not None and not map_tiles.taken_up(db, tile_area_id):
        raise unprocessable("No such map area.")
    return tile_area_id


def clean_name(db: Session, troupe: Troupe, name: str, the_map: Map | None) -> str:
    name = " ".join(name.split())
    if not name:
        raise unprocessable("Give the map a name.")
    clash = db.scalar(select(Map.id).where(Map.troupe_id == troupe.id, Map.name == name))
    if clash is not None and (the_map is None or clash != the_map.id):
        raise conflict(f"The troupe already has a map called {name!r}.")
    return name


def add(
    db: Session,
    user: User,
    troupe: Troupe,
    *,
    name: str,
    kind: str,
    view: View | None,
    bounds: Sequence[float] | None,
    tile_area_id: uuid.UUID | None = None,
) -> Map:
    """A new map, last in the troupe's order; its first is its main map."""
    if kind not in KINDS:
        raise unprocessable("A map is a picture or a real-world map.")
    if kind == "world" and view is None:
        raise unprocessable("Say where a real-world map opens: its centre and zoom.")
    if kind == "image" and (view is not None or bounds is not None or tile_area_id is not None):
        raise unprocessable("Only a real-world map has a centre, a zoom and an area.")
    others = listed(db, troupe)
    found = Map(
        troupe_id=troupe.id,
        name=clean_name(db, troupe, name, None),
        kind=kind,
        main=not others,
        position=max((m.position for m in others), default=-1) + 1,
        bounds=checked_bounds(bounds),
        tile_area_id=checked_tiles(db, tile_area_id),
        created_by=user.id,
    )
    if view is not None:
        found.centre_lat, found.centre_lon, found.zoom = view.lat, view.lon, view.zoom
    db.add(found)
    db.flush()
    audit.record(db, user, "map.added", troupe_id=troupe.id, map=found.name, map_id=str(found.id))
    return found


def change(
    db: Session,
    user: User,
    troupe: Troupe,
    the_map: Map,
    *,
    name: str | None = None,
    view: View | None = None,
    bounds: Sequence[float] | None = None,
    clear_bounds: bool = False,
    tile_area_id: uuid.UUID | None = None,
    clear_tiles: bool = False,
    claims_shown: bool | None = None,
) -> None:
    """Rename a map, move a world map's view or area, or show or hide its claims."""
    changed: list[str] = []
    if name is not None:
        name = clean_name(db, troupe, name, the_map)
        if name != the_map.name:
            changed.append(f"renamed from {the_map.name}")
            the_map.name = name
    world = (view, bounds, tile_area_id)
    if (any(w is not None for w in world) or clear_bounds or clear_tiles) and (
        the_map.kind != "world"
    ):
        raise unprocessable("Only a real-world map has a centre, a zoom and an area.")
    if view is not None:
        the_map.centre_lat, the_map.centre_lon, the_map.zoom = view.lat, view.lon, view.zoom
        changed.append("where it opens")
    if bounds is not None or clear_bounds:
        the_map.bounds = checked_bounds(bounds)
        changed.append("its area")
    if (tile_area_id is not None or clear_tiles) and tile_area_id != the_map.tile_area_id:
        was = the_map.tile_area_id
        the_map.tile_area_id = checked_tiles(db, tile_area_id)
        map_tiles.left(db, was)
        changed.append("its tiles")
    if claims_shown is not None and claims_shown != the_map.claims_shown:
        the_map.claims_shown = claims_shown
        changed.append("claims shown to players" if claims_shown else "claims hidden from players")
    if changed:
        db.flush()
        audit.record(
            db,
            user,
            "map.changed",
            troupe_id=troupe.id,
            map=the_map.name,
            map_id=str(the_map.id),
            fields=", ".join(changed),
        )


def make_main(db: Session, user: User, troupe: Troupe, the_map: Map) -> None:
    if the_map.main:
        return
    for other in listed(db, troupe):
        if other.main:
            other.main = False
    db.flush()
    the_map.main = True
    db.flush()
    audit.record(db, user, "map.main", troupe_id=troupe.id, map=the_map.name)


def reorder(db: Session, troupe: Troupe, ids: Sequence[uuid.UUID]) -> list[Map]:
    """Put the troupe's maps in this order: every one of them, once."""
    found = {m.id: m for m in listed(db, troupe)}
    if len(ids) != len(set(ids)) or set(ids) != set(found):
        raise unprocessable("Give every one of the troupe's maps, once each.")
    for position, map_id in enumerate(ids):
        found[map_id].position = position
    db.flush()
    return listed(db, troupe)


def set_image(
    db: Session, user: User, troupe: Troupe, the_map: Map, image_id: uuid.UUID, size: Point
) -> uuid.UUID | None:
    """Point a picture map at its new picture; returns the one it replaces, whose files
    can go once this is saved. Its shapes and pins stay where they were, as fractions."""
    if the_map.kind != "image":
        raise conflict("Only a picture map has a picture.")
    old = the_map.image_id
    the_map.image_id = image_id
    the_map.image_width, the_map.image_height = int(size[0]), int(size[1])
    db.flush()
    audit.record(db, user, "map.image", troupe_id=troupe.id, map=the_map.name)
    return old


def remove(db: Session, user: User, troupe: Troupe, the_map: Map) -> uuid.UUID | None:
    """Delete a map with its shapes and pins; the next becomes main if it was. Returns
    its picture, whose files can go once this is saved."""
    was_main, image, tiles = the_map.main, the_map.image_id, the_map.tile_area_id
    audit.record(db, user, "map.removed", troupe_id=troupe.id, map=the_map.name)
    db.delete(the_map)
    db.flush()
    map_tiles.left(db, tiles)
    rest = listed(db, troupe)
    if was_main and rest:
        rest[0].main = True
        db.flush()
    return image


# --- areas ------------------------------------------------------------------------------


def checked_points(the_map: Map, points: Sequence[Sequence[float]]) -> list[list[float]]:
    if not FEWEST_POINTS <= len(points) <= MOST_POINTS:
        raise unprocessable(f"A shape has {FEWEST_POINTS} to {MOST_POINTS} points.")
    return [list(checked_point(the_map, p[0], p[1])) for p in points]


def checked_point(the_map: Map, x: float, y: float) -> Point:
    if the_map.kind == "image":
        if not (0 <= x <= 1 and 0 <= y <= 1):
            raise unprocessable("A point on a picture map is on the picture.")
    elif not (-180 <= x <= 180 and -90 <= y <= 90):
        raise unprocessable("A point on a real-world map is a longitude and latitude.")
    return (x, y)


@dataclass
class AreaSpec:
    """An area's fields, as staff give them; those its kind has no use for are cleared."""

    kind: str
    points: list[list[float]]
    name: str = ""
    claimant: str | None = None
    claimant_id: uuid.UUID | None = None
    claimant_name: str = ""
    claimant_title: str = ""
    # The sect a character's claim, or one by someone named, is for, as staff say it.
    claimant_sect: str = ""
    public: bool = True
    starts_on: date | None = None
    ends_on: date | None = None
    fade_days: int | None = None
    territory_id: uuid.UUID | None = None
    # A territory's shape: the domain claim, on the same map, whose border holds it.
    domain_id: uuid.UUID | None = None
    notes: str = ""


def spec_of(area: MapArea) -> AreaSpec:
    return AreaSpec(
        kind=area.kind,
        points=area.points,
        name=area.name,
        claimant=area.claimant,
        claimant_id=area.claimant_id,
        claimant_name=area.claimant_name,
        claimant_title=area.claimant_title,
        claimant_sect=area.claimant_sect,
        public=area.public,
        starts_on=area.starts_on,
        ends_on=area.ends_on,
        fade_days=area.fade_days,
        territory_id=area.territory_id,
        domain_id=area.domain_id,
        notes=area.notes,
    )


def in_troupe(db: Session, troupe: Troupe, character_id: uuid.UUID) -> bool:
    """One of the troupe's NPCs, or a character playing in it now, home or visiting."""
    return (
        db.scalar(
            select(Character.id).where(
                Character.id == character_id,
                or_(
                    Character.owner_troupe_id == troupe.id,
                    Character.id.in_(
                        select(TroupeMembership.character_id).where(
                            TroupeMembership.troupe_id == troupe.id,
                            TroupeMembership.left_at.is_(None),
                        )
                    ),
                ),
            )
        )
        is not None
    )


def check_area(
    db: Session, troupe: Troupe, the_map: Map, spec: AreaSpec, area: MapArea | None
) -> AreaSpec:
    """The spec made ready to save, or refused with the reason."""
    if spec.kind not in AREA_KINDS:
        raise unprocessable("An area is a district, a domain claim or a feeding territory.")
    if area is not None and spec.kind != area.kind:
        raise unprocessable("An area stays the kind it was drawn as.")
    clean = AreaSpec(
        kind=spec.kind,
        points=checked_points(the_map, spec.points),
        name=" ".join(spec.name.split()),
        starts_on=spec.starts_on,
        ends_on=spec.ends_on,
        fade_days=spec.fade_days,
        notes=spec.notes.strip(),
    )
    what = "A claim" if spec.kind == "claim" else "It"
    if reason := map_dates.problem(spec.starts_on, spec.ends_on, spec.fade_days, what):
        raise unprocessable(reason)
    if spec.kind == "district" and not clean.name:
        raise unprocessable("Give the district a name.")
    if spec.kind == "claim":
        if spec.claimant not in CLAIMANTS:
            raise unprocessable("Say who claims it: a sect, a character, someone named, or no one.")
        clean.claimant = spec.claimant
        clean.claimant_title = " ".join(spec.claimant_title.split())
        clean.public = spec.public
        if spec.claimant == "character":
            if spec.claimant_id is None or not in_troupe(db, troupe, spec.claimant_id):
                raise unprocessable("The claimant is one of the troupe's characters.")
            clean.claimant_id = spec.claimant_id
        elif spec.claimant in ("sect", "named"):
            clean.claimant_name = " ".join(spec.claimant_name.split())
            if not clean.claimant_name:
                raise unprocessable("Name the claimant.")
        if spec.claimant in ("character", "named"):
            clean.claimant_sect = " ".join(spec.claimant_sect.split())
    if spec.kind == "territory":
        if spec.territory_id is None:
            raise unprocessable("Say which feeding territory it is.")
        territories.territory_of(db, troupe, spec.territory_id)
        clash = db.scalar(
            select(MapArea.id).where(
                MapArea.map_id == the_map.id, MapArea.territory_id == spec.territory_id
            )
        )
        if clash is not None and (area is None or clash != area.id):
            raise conflict("That territory is already drawn on this map.")
        clean.territory_id = spec.territory_id
        if spec.domain_id is not None:
            domain = domain_of(db, the_map, spec.domain_id)
            if not shapes.inside(clean.points, domain.points):
                raise unprocessable(
                    f"The territory reaches outside the border of {domain_words(db, domain)}."
                    " Draw it inside the border."
                )
            clean.domain_id = domain.id
    if spec.kind == "claim" and area is not None:
        check_border(db, area, clean)
    return clean


# --- domains ----------------------------------------------------------------------------


def is_domain(area: MapArea) -> bool:
    """A domain (#1543): a domain claim held by a sect, a character or someone named,
    whose border holds feeding territories. Land declared unclaimed is no one's."""
    return area.kind == "claim" and area.claimant not in (None, "unclaimed")


def domain_of(db: Session, the_map: Map, domain_id: uuid.UUID) -> MapArea:
    found = db.get(MapArea, domain_id)
    if found is None or found.map_id != the_map.id or not is_domain(found):
        raise unprocessable("A territory's domain is a domain claim on the same map.")
    return found


def domain_words(db: Session, domain: MapArea) -> str:
    """A domain by its name, or by who claims it: "the Barony of the Docks", "the
    Camarilla", "Baron Jacques"."""
    return domain.name or claimant_words(db, domain)


def territories_in(db: Session, domain: MapArea) -> list[tuple[MapArea, FeedingTerritory]]:
    """The territories' shapes in the domain, by name."""
    return [
        (a, t)
        for a, t in db.execute(
            select(MapArea, FeedingTerritory)
            .join(FeedingTerritory, MapArea.territory_id == FeedingTerritory.id)
            .where(MapArea.domain_id == domain.id)
            .order_by(FeedingTerritory.name, MapArea.id)
        )
    ]


def check_border(db: Session, domain: MapArea, clean: AreaSpec) -> None:
    """A domain's border, moved or redrawn, still holds its territories; and land
    declared unclaimed holds none."""
    held = territories_in(db, domain)
    if not held:
        return
    if clean.claimant == "unclaimed":
        raise unprocessable(
            f"{domain_words(db, domain)} holds feeding territories: "
            f"{', '.join(t.name for _, t in held)}. Move them out of it first."
        )
    outside = [t.name for a, t in held if not shapes.inside(a.points, clean.points)]
    if outside:
        raise unprocessable(
            f"That border would leave {', '.join(outside)} outside "
            f"{domain_words(db, domain)}. Move the territory first."
        )


def claimant_words(db: Session, area: MapArea) -> str:
    """Who claims it, in words: "Baron Jacques", "the Camarilla", "no one"."""
    if area.claimant == "unclaimed":
        return "no one"
    if area.claimant == "character" and area.claimant_id is not None:
        who = db.get_one(Character, area.claimant_id).name
    else:
        who = area.claimant_name
    return f"{area.claimant_title} {who}" if area.claimant_title else who


def claim_words(db: Session, area: MapArea) -> str:
    named = f"{area.name}, " if area.name else ""
    sect = f" ({area.claimant_sect})" if area.claimant_sect else ""
    secret = "" if area.public else " (secret)"
    return f"{named}claimed by {claimant_words(db, area)}{sect}{secret}"


def save_area(
    db: Session, user: User, troupe: Troupe, the_map: Map, spec: AreaSpec, area: MapArea | None
) -> MapArea:
    """Draw an area, or change one. A claim's changes go in the troupe's log, as the
    domain's history: ending it, above all."""
    clean = check_area(db, troupe, the_map, spec, area)
    found = area or MapArea(map_id=the_map.id, created_by=user.id)
    ended = (
        area is not None
        and area.kind == "claim"
        and area.ends_on is None
        and clean.ends_on is not None
    )
    for key, value in vars(clean).items():
        setattr(found, key, value)
    if area is None:
        db.add(found)
    db.flush()
    if found.territory_id is not None:
        territories.check_rack(db, db.get_one(FeedingTerritory, found.territory_id))
    if found.kind == "claim":
        place_history.record(db, troupe, found)
        action = "map.claim_added" if area is None else "map.claim_changed"
        if ended:
            action = "map.claim_ended"
        audit.record(
            db,
            user,
            action,
            troupe_id=troupe.id,
            map=the_map.name,
            claim=claim_words(db, found),
            ends_on=found.ends_on.isoformat() if found.ends_on else None,
        )
    return found


def remove_area(db: Session, user: User, troupe: Troupe, the_map: Map, area: MapArea) -> None:
    if area.kind == "claim":
        audit.record(
            db,
            user,
            "map.claim_removed",
            troupe_id=troupe.id,
            map=the_map.name,
            claim=claim_words(db, area),
        )
    db.delete(area)
    db.flush()


# --- pins -------------------------------------------------------------------------------


@dataclass
class PinSpec:
    x: float
    y: float
    location_id: uuid.UUID | None = None
    label: str = ""
    public: bool = False
    locked: bool = False
    notes: str = ""
    description: str = ""
    pin_type: str | None = None
    # A labelled pin's; a location's are its location's.
    starts_on: date | None = None
    ends_on: date | None = None
    fade_days: int | None = None


def spec_of_pin(pin: MapPin) -> PinSpec:
    return PinSpec(
        x=pin.x,
        y=pin.y,
        location_id=pin.location_id,
        label=pin.label,
        public=pin.public,
        locked=pin.locked,
        notes=pin.notes,
        description=pin.description,
        pin_type=pin.pin_type,
        starts_on=pin.starts_on,
        ends_on=pin.ends_on,
        fade_days=pin.fade_days,
    )


def save_pin(
    db: Session, user: User, troupe: Troupe, the_map: Map, spec: PinSpec, pin: MapPin | None
) -> MapPin:
    """Place a pin, or change one. One placed or moved by hand no longer follows its
    location's address (#1523), but remembers the address it had then, so a new one
    can be offered (horatio.map_placement). A labelled pin has a description, a picture
    (#1549), a type (#1608) and dates (#1637); a location's pin has its location's, and made
    one loses its own: its picture's files can go once this is saved."""
    x, y = checked_point(the_map, spec.x, spec.y)
    label = " ".join(spec.label.split())
    location = None
    if spec.location_id is not None:
        location = db.get(Location, spec.location_id)
        if location is None or location.troupe_id != troupe.id:
            raise unprocessable("No such location in this troupe.")
        clash = db.scalar(
            select(MapPin.id).where(
                MapPin.map_id == the_map.id, MapPin.location_id == spec.location_id
            )
        )
        if clash is not None and (pin is None or clash != pin.id):
            raise conflict(f"{location.name} already has a pin on this map.")
        # A location's pin is called by its name, and seen as it is.
        label, public = "", False
        description, picture_id, pin_type = "", None, None
        starts_on, ends_on, fade_days = None, None, None
    else:
        if not label:
            raise unprocessable("Give the pin a label.")
        public = spec.public
        description, picture_id = spec.description.strip(), pin.picture_id if pin else None
        pin_type = spec.pin_type
        starts_on, ends_on, fade_days = spec.starts_on, spec.ends_on, spec.fade_days
        if reason := map_dates.problem(starts_on, ends_on, fade_days):
            raise unprocessable(reason)
    found = pin or MapPin(map_id=the_map.id)
    if pin is None or (x, y) != (pin.x, pin.y) or spec.location_id != pin.location_id:
        found.placed_by, found.auto = user.id, False
        found.placed_from = " ".join(location.address.split()) if location else ""
    found.x, found.y = x, y
    found.location_id = spec.location_id
    found.label, found.public = label, public
    found.locked, found.notes = spec.locked, spec.notes.strip()
    found.description, found.picture_id, found.pin_type = description, picture_id, pin_type
    found.starts_on, found.ends_on, found.fade_days = starts_on, ends_on, fade_days
    if pin is None:
        db.add(found)
    db.flush()
    return found


def set_pin_picture(pin: MapPin, picture_id: uuid.UUID | None) -> uuid.UUID | None:
    """Give a labelled pin its new picture, or none (#1549); returns the one it replaces,
    whose files can go once this is saved."""
    if pin.location_id is not None:
        raise conflict("A location's pin shows its location: only a labelled pin has a picture.")
    old, pin.picture_id = pin.picture_id, picture_id
    return old


def pin_pictures(db: Session, the_map: Map) -> list[uuid.UUID]:
    """The pictures of the map's pins, whose files go with the map."""
    return [
        p
        for p in db.scalars(
            select(MapPin.picture_id).where(
                MapPin.map_id == the_map.id, MapPin.picture_id.is_not(None)
            )
        )
        if p is not None
    ]


def remove_pin(db: Session, pin: MapPin) -> uuid.UUID | None:
    """Take a pin off its map; returns its picture, whose files can go once this is saved."""
    picture = pin.picture_id
    db.delete(pin)
    db.flush()
    return picture
