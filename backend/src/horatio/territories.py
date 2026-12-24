"""Feeding territories, an optional feeding rule (MET: VTM Vol. 2, pp. 304-307), as a
troupe plays it when it switches the rule on (Troupe.feeding_territories).

A territory is an area of the domain where only the vampires its Authority names may
feed, rated Small to Large by how many vessels it holds (p. 304). It starts
unassigned; the Authority assigns it by proclamation, to a clan, a pack, a character
or herself (p. 305). Staff keep the list as the Authority proclaims it, and the
domain knows it, so every member of the troupe can read it.

Who holds it (#1543, `holder_kind`): a clan, whose vampires at home in the troupe feed
there as they are now, joining or leaving the clan with no one to change the list; a
character, as their personal domain; the Rack, the domain's best feeding ground (pp.
298-303), where anyone may feed; someone named in words (a pack, the Authority's own
reserve), with the characters chosen to feed there; or no one yet. A territory drawn on
a map lies in a domain, a domain claim (horatio.maps), and a domain has one Rack at most.

Horatio runs feeding through downtimes, so:

- With book feeding, a character may feed in a territory once a cycle, which stands in
  for one feeding action without spending one. A territory holds as many characters
  a cycle as it has vessels; staff see when more than that feed there.
- With the Rack (horatio.rack), a territory's vessels are Feeding Cards set aside for
  it, which only its holders take, or a poacher. The Rack's own territory has none set
  aside: its vessels are the cards laid out on the Rack.
- Feeding in a territory the character does not hold is poaching. Its holders can
  spend downtime actions patrolling it; for each, staff test the poacher with a simple
  challenge, and a lost one means the patroller caught them (p. 305).
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from horatio import audit, place_history
from horatio.models import (
    Character,
    CharacterTrait,
    FeedingTerritory,
    MapArea,
    TraitCategory,
    TraitDefinition,
    Troupe,
    User,
)
from horatio.sheets import conflict, unprocessable

PAGES = "Vol. 2, pp. 304-307"


@dataclass(frozen=True)
class Size:
    key: str
    name: str
    # Feeding Cards, or vessels, it holds.
    vessels: int
    # How many vampires it usually serves (p. 304).
    usual: str


SIZES: dict[str, Size] = {
    s.key: s
    for s in (
        Size("small", "Small", 2, "1 to 2"),
        Size("moderate", "Moderate", 4, "2 to 3"),
        Size("notable", "Notable", 6, "4 to 5"),
        Size("significant", "Significant", 8, "5 to 7"),
        Size("large", "Large", 10, "6 to 8"),
    )
}


def on(troupe: Troupe | None) -> bool:
    """Feeding territories are played: switched on, with feeding tracked."""
    from horatio.feeding import tracked

    return troupe is not None and tracked(troupe) and troupe.feeding_territories


def listed(db: Session, troupe: Troupe, *, archived: bool = False) -> list[FeedingTerritory]:
    query = select(FeedingTerritory).where(FeedingTerritory.troupe_id == troupe.id)
    if not archived:
        query = query.where(FeedingTerritory.archived_at.is_(None))
    return list(db.scalars(query.order_by(FeedingTerritory.name)))


HOLDER_KINDS = ("unassigned", "clan", "character", "rack", "named")
# The Rack in words, as a territory's holder.
THE_RACK = "the Rack"


def clan_members(db: Session, troupe_id: uuid.UUID, clan: str) -> list[uuid.UUID]:
    """The vampires at home in the troupe, in play, of the clan or one of its bloodlines:
    those who feed in the clan's territories."""
    rows = db.execute(
        select(Character.id, TraitDefinition.name)
        .join(CharacterTrait, CharacterTrait.character_id == Character.id)
        .join(TraitDefinition, CharacterTrait.trait_definition_id == TraitDefinition.id)
        .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
        .where(
            Character.home_troupe_id == troupe_id,
            Character.status == "active",
            Character.splat == "vampire",
            TraitCategory.key == "clan",
            or_(CharacterTrait.rating.is_(None), CharacterTrait.rating != 0),
        )
        .order_by(Character.name, Character.id)
    )
    return list(dict.fromkeys(i for i, name in rows if family(name) == clan))


def family(clan: str) -> str:
    """A clan without its bloodline: "Toreador: Ishtarri" is the Toreador."""
    return clan.split(":")[0].strip()


def holder_ids(db: Session, territory: FeedingTerritory) -> list[uuid.UUID]:
    """The characters the territory is assigned to: its clan's vampires, its personal
    domain's character, or those chosen with the words that name its holder. None for
    the Rack, which is open to all, or one unassigned."""
    if territory.holder_kind == "clan":
        return clan_members(db, territory.troupe_id, territory.holder_clan)
    return [uuid.UUID(i) for i in territory.holder_ids]


def holds(db: Session, territory: FeedingTerritory, character_id: uuid.UUID) -> bool:
    """The character may feed there without poaching: any character on the Rack."""
    if territory.holder_kind == "rack":
        return True
    return character_id in holder_ids(db, territory)


def territory_of(db: Session, troupe: Troupe, territory_id: uuid.UUID) -> FeedingTerritory:
    found = db.get(FeedingTerritory, territory_id)
    if found is None or found.troupe_id != troupe.id:
        raise unprocessable("No such feeding territory in this troupe.")
    return found


def holder_names(db: Session, territory: FeedingTerritory) -> list[str]:
    ids = holder_ids(db, territory)
    if not ids:
        return []
    return list(
        db.scalars(select(Character.name).where(Character.id.in_(ids)).order_by(Character.name))
    )


def holder_words(db: Session, territory: FeedingTerritory) -> str:
    """Who holds it, in a few words: "the Toreador", "Kit", "the Rack", the words of its
    proclamation, or "" for no one yet. The Assamites as the troupe calls them."""
    kind = territory.holder_kind
    if kind == "clan":
        from horatio import clan_names

        called = clan_names.troupe_name(db.get(Troupe, territory.troupe_id))
        return clan_names.shown(f"the {territory.holder_clan}", called)
    if kind == "rack":
        return THE_RACK
    if kind == "character":
        return ", ".join(holder_names(db, territory))
    if kind == "named":
        return territory.held_by or ", ".join(holder_names(db, territory))
    return ""


@dataclass
class Spec:
    name: str
    size: str
    area: str
    held_by: str
    holder_ids: list[uuid.UUID]
    # Who it is assigned to (HOLDER_KINDS); None for someone named in words when
    # `held_by` or `holder_ids` say who, else no one.
    holder_kind: str | None = None
    # The clan, without its bloodline, for a clan's territory.
    holder_clan: str = ""


def spec_of(territory: FeedingTerritory) -> Spec:
    return Spec(
        name=territory.name,
        size=territory.size,
        area=territory.area,
        held_by=territory.held_by,
        holder_ids=[uuid.UUID(i) for i in territory.holder_ids],
        holder_kind=territory.holder_kind,
        holder_clan=territory.holder_clan,
    )


def clean_holder(db: Session, troupe: Troupe, spec: Spec) -> Spec:
    """The spec with only what its holder's kind keeps: words for one named, the
    character for a personal domain, the clan for a clan's."""
    named = spec.held_by.strip() or spec.holder_ids
    kind = spec.holder_kind or ("named" if named else "unassigned")
    if kind not in HOLDER_KINDS:
        raise unprocessable("A territory is assigned to a clan, a character, the Rack, or no one.")
    held_by, ids, clan = "", list(dict.fromkeys(spec.holder_ids)), ""
    if kind == "named":
        held_by = spec.held_by.strip()
    elif kind == "character":
        if len(ids) != 1:
            raise unprocessable("A personal domain is one character's.")
    elif kind == "clan":
        from horatio.clan_colours import clans

        clan = family(spec.holder_clan)
        if clan not in clans(db, troupe):
            raise unprocessable("Say which clan holds it.")
    if kind not in ("named", "character"):
        ids = []
    return Spec(spec.name, spec.size, spec.area, held_by, ids, kind, clan)


def check(db: Session, troupe: Troupe, spec: Spec, territory: FeedingTerritory | None) -> None:
    if not spec.name.strip():
        raise unprocessable("Give the territory a name.")
    if spec.size not in SIZES:
        raise unprocessable(f"A territory is one of {', '.join(SIZES)}.")
    clash = db.scalar(
        select(FeedingTerritory.id).where(
            FeedingTerritory.troupe_id == troupe.id,
            FeedingTerritory.name == spec.name.strip(),
            FeedingTerritory.archived_at.is_(None),
        )
    )
    if clash is not None and (territory is None or clash != territory.id):
        raise conflict(f"There is already a territory called {spec.name.strip()!r}.")
    if spec.holder_ids:
        home = set(
            db.scalars(
                select(Character.id).where(
                    Character.id.in_(spec.holder_ids), Character.home_troupe_id == troupe.id
                )
            )
        )
        if home != set(spec.holder_ids):
            raise unprocessable("A territory can only be assigned to characters at home here.")


def check_rack(db: Session, territory: FeedingTerritory) -> None:
    """A domain has one Rack at most: the territory, as the Rack, must be the only one
    in each domain its shapes are in (horatio.maps)."""
    if territory.holder_kind != "rack" or territory.archived_at is not None:
        return
    domains = select(MapArea.domain_id).where(
        MapArea.territory_id == territory.id, MapArea.domain_id.is_not(None)
    )
    other = db.execute(
        select(FeedingTerritory.name, MapArea.domain_id)
        .join(MapArea, MapArea.territory_id == FeedingTerritory.id)
        .where(
            MapArea.domain_id.in_(domains),
            FeedingTerritory.id != territory.id,
            FeedingTerritory.holder_kind == "rack",
            FeedingTerritory.archived_at.is_(None),
        )
    ).first()
    if other is not None:
        domain = db.get_one(MapArea, other[1])
        from horatio.maps import domain_words

        raise conflict(f"{domain_words(db, domain)} has its Rack already: {other[0]}.")


def save(
    db: Session, staff: User, troupe: Troupe, spec: Spec, territory: FeedingTerritory | None
) -> FeedingTerritory:
    """Add a territory, or change one: its size, where it is, and who it is assigned to."""
    spec = clean_holder(db, troupe, spec)
    check(db, troupe, spec, territory)
    found = territory or FeedingTerritory(troupe_id=troupe.id)
    found.name = spec.name.strip()
    found.size = spec.size
    found.area = spec.area.strip()
    found.held_by = spec.held_by
    found.holder_ids = [str(i) for i in spec.holder_ids]
    found.holder_kind = spec.holder_kind or "unassigned"
    found.holder_clan = spec.holder_clan
    if territory is None:
        db.add(found)
    db.flush()
    check_rack(db, found)
    place_history.record(db, troupe, found)
    audit.record(
        db,
        staff,
        "house.territory_saved" if territory is None else "house.territory_changed",
        troupe_id=troupe.id,
        name=found.name,
        size=SIZES[found.size].name,
        holders=holder_words(db, found) or "no one yet",
    )
    return found


def archive(db: Session, staff: User, troupe: Troupe, territory: FeedingTerritory) -> None:
    """Revoke a territory, or record it lost: it leaves the list, and is kept."""
    if territory.archived_at is not None:
        return
    territory.archived_at = datetime.now(UTC)
    db.flush()
    place_history.record(db, troupe, territory)
    audit.record(db, staff, "house.territory_archived", troupe_id=troupe.id, name=territory.name)


def restore(db: Session, staff: User, troupe: Troupe, territory: FeedingTerritory) -> None:
    """Put a revoked territory back on the list: an Undo, or a territory won back."""
    if territory.archived_at is None:
        return
    check(db, troupe, spec_of(territory), territory)
    territory.archived_at = None
    db.flush()
    check_rack(db, territory)
    place_history.record(db, troupe, territory)
    audit.record(db, staff, "house.territory_restored", troupe_id=troupe.id, name=territory.name)
