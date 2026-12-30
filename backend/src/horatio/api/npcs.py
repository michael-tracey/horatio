"""NPCs: a troupe's own characters, built quickly by its storytellers and assistants.
Each has a kind and a form: sheeted, or a Stock NPC (horatio.rules.stock)."""

import uuid
from dataclasses import asdict
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from horatio import (
    leaving,
    npc_carrying,
    npc_copies,
    npc_numbers,
    npc_picks,
    npcs,
    play,
    quick_npcs,
    sheets,
)
from horatio.api.characters import CharacterOut, character_out, characters_out
from horatio.api.downtimes import staff_troupe
from horatio.api.routing import APIRouter
from horatio.api.sheets import players_character
from horatio.auth.deps import CurrentUser, DbSession
from horatio.character_backup import Imported
from horatio.models import Character, NpcClaim, RuleSet, Scene, StockNpc, Troupe, User
from horatio.permissions import TroupeAction, assigned_only, playable_character, visible_character
from horatio.rules import npc_numbers as npc_numbers_rules
from horatio.rules import stock
from horatio.rules.npc_kinds import (
    Amount,
    BuiltInPower,
    KindPool,
    NpcKind,
    Pool,
    Resource,
    kind_name,
    kinds_for,
    vol2_variants,
)

router = APIRouter(tags=["npcs"])


class ResourceIn(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    size: int = Field(ge=1, le=50)
    # The most it can spend in a turn; 0 for none.
    per_turn: int = Field(ge=0, le=10)
    regains: str = Field(default="", max_length=200)


class CustomKind(BaseModel):
    """A custom kind, for one the book does not cover: its name, whether it is
    mortal or supernatural, and its resource."""

    name: str = Field(min_length=1, max_length=60)
    nature: Literal["mortal", "supernatural"]
    resource: ResourceIn


class Specialization(BaseModel):
    # A skill, or a discipline, path or numina the NPC's kind allows.
    type: Literal["skill", "power"]
    name: str = Field(min_length=1, max_length=200)


class StockFields(BaseModel):
    """What a Stock NPC has in place of a sheet (MET: VTM pp. 489–490)."""

    rating: int = Field(ge=1, le=20)
    specializations: list[Specialization] = Field(default=[], max_length=20)
    notes: str = Field(default="", max_length=10000)


class NewStock(StockFields):
    # How many it stands for (issue #1056): 1 for a single Stock NPC, more for a group
    # of identical ones, each with its own health and resource.
    count: int = Field(default=1, ge=1, le=stock.GROUP_MAX)


Size = Literal["alpha", "beta", "delta", "omega"]


class StockIn(StockFields):
    npc_kind: str
    custom_kind: CustomKind | None = None
    # How many it stands for (issue #1056); left out, it stays as it is.
    count: int | None = Field(default=None, ge=1, le=stock.GROUP_MAX)
    # A giant monster's size (Issue 1 p. 113, #1382), or "" for a human's; left out,
    # it stays as it is.
    size: Size | Literal[""] | None = None


class NewNpc(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    # The rule set, for an NPC made without a kind: "ghoul" makes a ghoul, anything
    # else a vampire. With a kind, the kind decides.
    splat: str = "vampire"
    # Build through the creation wizard rather than setting ratings directly.
    wizard: bool = False
    # What it is (GET /npc-kinds), and the custom kind's set-up for "custom".
    npc_kind: str | None = None
    custom_kind: CustomKind | None = None
    npc_form: Literal["sheeted", "stock"] = "sheeted"
    # A Stock NPC's rating, specializations and count; rating 1, none and one if left out.
    stock: NewStock | None = None


class NpcOut(CharacterOut):
    # A Stock NPC's rating, and how many it stands for; None for a sheeted one.
    stock_rating: int | None
    stock_count: int | None = None
    # Staff list it on the troupe's Who's Who though it holds no title there.
    on_whos_who: bool
    # When its open claim link expires (horatio.npc_gifts), if it has one.
    claim_expires_at: datetime | None = None


class QuickNpcOut(BaseModel):
    """One of the troupe's Quick NPCs (horatio.quick_npcs), under Quick NPCs on the
    roster's NPCs."""

    character_id: uuid.UUID
    name: str
    # active, or retired with its scene.
    status: str
    npc_kind_name: str | None
    rating: int
    count: int
    # The scene it goes with; None once retired with it.
    scene_id: uuid.UUID | None
    scene_name: str | None


class ResourceOut(BaseModel):
    # "" for a kind with none, such as a drone (size 0).
    name: str
    size: int
    per_turn: int
    regains: str
    # A kind's resource sized by the NPC's rating ("twice_rating"), its size then 0;
    # None for a fixed size, and always on a stat block, which has it worked out.
    sized: Amount | None = None


class KindPoolOut(BaseModel):
    """A counter of a kind's own beside its resource (#1382)."""

    name: str
    most: Amount
    # The specializations, any of which gives it; empty for none needed.
    needs: list[str]
    from_rating: int | None
    per_turn: int | None
    regains: str
    note: str
    page: int | None


class StockPoolOut(BaseModel):
    """A kind's counter as a Stock NPC has it: kept on its Play View as `key`."""

    key: str
    name: str
    most: int
    per_turn: int | None
    regains: str
    note: str
    page: int | None


class StockSizeOut(BaseModel):
    """A giant monster's size (Issue 1 p. 113)."""

    key: Size
    name: str
    like: str
    # The Physical attacks it can take a round; None for any number.
    attacks: int | None


class BuiltInPowerOut(BaseModel):
    name: str
    # Dots of the discipline `name`: a number, or "rating"; None for one power.
    dots: int | Literal["rating"] | None
    discipline: str | None
    category: str | None
    from_rating: int | None
    note: str


class NuminaOut(BaseModel):
    name: str
    page: int
    levels: list[str]
    # The dots a specialization in it gives: the rating, or half of it rounded up.
    dots: Literal["rating", "half_rating"] = "rating"


class PanelsOut(BaseModel):
    """The panels of the sheet and Play View a kind has (horatio.rules.npc_kinds)."""

    beast: bool
    frenzy: bool
    morality: bool
    generation: bool
    feed: bool


class VariantOut(BaseModel):
    """Volume 2's rewrite of a kind (#1382): what it is called there, and its pages."""

    name: str
    page: int
    to_page: int | None


class NpcKindOut(BaseModel):
    key: str
    name: str
    group: str
    nature: Literal["mortal", "partly_mortal", "supernatural"]
    page: int
    to_page: int | None
    resource: ResourceOut
    # Any discipline or path may be a specialization; else only `specializations`
    # ("Thaumaturgy: *" for any Thaumaturgy path) and its numina.
    any_discipline: bool
    specializations: list[str]
    specialization_label: str
    numina: list[NuminaOut]
    powers: list[BuiltInPowerOut]
    health_per_rating: int
    # Its ratings as the troupe plays it: to 10 with Epic Stock NPCs (#1382).
    rating_max: int
    rating_min: int = 1
    notes: list[str]
    # The storyteller names it and sets it up on each NPC.
    custom: bool
    # What a sheeted NPC of this kind has of the Vampire sheet and Play View.
    panels: PanelsOut
    # The book its pages are in: "" for the core book, or "Vol. 2" (#1382).
    book: str = ""
    pools: list[KindPoolOut] = []
    # The most discipline or path specializations it takes, if it has a limit.
    paths_max: int | None = None
    # Volume 2 rewrites this kind, and a troupe chooses which it plays (#1382).
    has_vol2: bool = False
    vol2: VariantOut | None = None
    # It may take the elder specialisation: supernatural, in a troupe playing Epic
    # Stock NPCs (Issue 1 p. 113).
    elder: bool = False


class SkillPool(BaseModel):
    name: str
    pool: int


class PowerDots(BaseModel):
    name: str
    dots: int


class StatBlockOut(BaseModel):
    """What the book prints for a Stock NPC (MET: VTM p. 490)."""

    rating: int
    # The test pool in most challenges.
    pool: int
    skill_pools: list[SkillPool]
    powers: list[PowerDots]
    built_in: list[BuiltInPowerOut]
    health: int
    resource: ResourceOut
    # An Epic Stock NPC's, equal to its rating (Vol. 2 p. 315); 0 for the rest.
    willpower: int
    retests: bool
    # What a Stock NPC has and hasn't (p. 490), as its rating and specializations make it.
    rules: list[str]
    # Its kind's counters beside its resource, kept on the Play View (#1382).
    pools: list[StockPoolOut] = []
    # A giant monster's size, or None for a human's, and the Physical attacks it can
    # take a round: None for any number (Issue 1 p. 113).
    size: StockSizeOut | None = None
    attacks: int | None = stock.HUMAN_ATTACKS


class NumberOut(BaseModel):
    """One of an NPC's numbers (#1691)."""

    # What it has: what staff set, or else Horatio's.
    now: int
    # What Horatio works out.
    book: int
    # What staff set in its place; None for nothing.
    own: int | None


class HealthNumberOut(NumberOut):
    # "Health levels" for a Stock NPC; "Healthy", "Injured" and "Incapacitated" for a
    # sheeted one.
    name: str


class TrackOut(BaseModel):
    """An extra track staff gave an NPC: armour, an animal companion's health."""

    # Tapped as "track:<id>", or in a group as "member:<n>/track:<id>".
    id: str
    name: str
    boxes: int


class NpcNumbersOut(BaseModel):
    """What an NPC has, with Horatio's own numbers beside those its staff set (#1691).
    A group of Stock NPCs' are each member's."""

    health: list[HealthNumberOut]
    willpower: NumberOut
    # Its resource: Blood, Rage; "" for a kind with nothing to spend.
    resource_name: str
    resource_size: NumberOut
    resource_per_turn: NumberOut
    tracks: list[TrackOut]
    # Beside its health: "1 normal a round", "ignores 2 damage".
    heals: str
    resists: str
    # In a group, the members with a name of their own, by number.
    members: dict[int, str]


class TrackIn(BaseModel):
    # The track's id, to keep what is marked on it; left out for a new one.
    id: str = Field(default="", max_length=40)
    name: str = Field(min_length=1, max_length=npc_numbers_rules.NAME_MAX)
    boxes: int = Field(ge=1, le=npc_numbers_rules.BOXES_MAX)


Boxes = Annotated[int, Field(ge=0, le=npc_numbers_rules.BOXES_MAX)]


class NpcNumbersIn(BaseModel):
    """An NPC's own numbers, all of them: one left out goes back to Horatio's."""

    # By the names in `NpcNumbersOut.health`; a part left out is Horatio's.
    health: dict[str, Boxes] = Field(default={}, max_length=3)
    willpower: Boxes | None = None
    resource_size: Boxes | None = None
    resource_per_turn: Boxes | None = None
    tracks: list[TrackIn] = Field(default=[], max_length=npc_numbers_rules.TRACKS_MAX)
    heals: str = Field(default="", max_length=npc_numbers_rules.NOTE_MAX)
    resists: str = Field(default="", max_length=npc_numbers_rules.NOTE_MAX)
    members: dict[int, Annotated[str, Field(max_length=npc_numbers_rules.NAME_MAX)]] = Field(
        default={}, max_length=stock.GROUP_MAX
    )


class StockNpcOut(BaseModel):
    character_id: uuid.UUID
    # The troupe it belongs to, whose NPCs tab has its builder.
    troupe_id: uuid.UUID | None
    npc_kind: str
    kind: NpcKindOut
    custom_kind: CustomKind | None
    rating: int
    specializations: list[Specialization]
    notes: str
    # With the numbers its staff set in place of the book's, which `numbers` has beside them.
    stats: StatBlockOut
    numbers: NpcNumbersOut
    # How many it stands for (issue #1056): 1 for a single Stock NPC.
    count: int = 1
    # In a group, the member who carries each of its items, by the item's id; an item
    # not here is carried by the group as a whole.
    item_members: dict[str, int] = {}
    # Its sect, the one trait it holds (#1243): a title of a sect goes only to one of it.
    sect: str | None = None


def numbers_out(found: npc_numbers_rules.Numbers) -> NpcNumbersOut:
    own = found.own
    return NpcNumbersOut(
        health=[
            HealthNumberOut(name=x.name, now=x.boxes, book=x.book, own=own.health.get(x.name))
            for x in found.health
        ],
        willpower=NumberOut(now=found.willpower, book=found.willpower_book, own=own.willpower),
        resource_name=found.resource_name,
        resource_size=NumberOut(
            now=found.resource_size, book=found.resource_size_book, own=own.resource_size
        ),
        resource_per_turn=NumberOut(
            now=found.resource_per_turn,
            book=found.resource_per_turn_book,
            own=own.resource_per_turn,
        ),
        tracks=[TrackOut(id=t.id, name=t.name, boxes=t.boxes) for t in found.tracks],
        heals=found.heals,
        resists=found.resists,
        members=dict(own.members),
    )


def resource_out(resource: Resource) -> ResourceOut:
    return ResourceOut(
        name=resource.name,
        size=resource.size,
        per_turn=resource.per_turn,
        regains=resource.regains,
        sized=resource.sized,
    )


def kind_pool_out(pool: KindPool) -> KindPoolOut:
    return KindPoolOut(
        name=pool.name,
        most=pool.most,
        needs=list(pool.needs),
        from_rating=pool.from_rating,
        per_turn=pool.per_turn,
        regains=pool.regains,
        note=pool.note,
        page=pool.page,
    )


def pool_out(pool: Pool) -> StockPoolOut:
    return StockPoolOut(
        key=npcs.pool_key(pool.name),
        name=pool.name,
        most=pool.most,
        per_turn=pool.per_turn,
        regains=pool.regains,
        note=pool.note,
        page=pool.page,
    )


def size_out(key: str | None) -> StockSizeOut | None:
    if key is None:
        return None
    size = stock.SIZES[key]
    return StockSizeOut(key=key, name=size.name, like=size.like, attacks=size.attacks)  # type: ignore[arg-type]  # a key of SIZES


def power_out(power: BuiltInPower) -> BuiltInPowerOut:
    return BuiltInPowerOut(
        name=power.name,
        dots=power.dots,
        discipline=power.discipline,
        category=power.category,
        from_rating=power.from_rating,
        note=power.note,
    )


def variant_out(kind: NpcKind | None) -> VariantOut | None:
    if kind is None:
        return None
    return VariantOut(name=kind.name, page=kind.page, to_page=kind.to_page)


def kind_out(kind: NpcKind, epic: bool = False) -> NpcKindOut:
    """A kind, with its ratings as a troupe that does or doesn't play Epic Stock NPCs
    has them."""
    return NpcKindOut(
        key=kind.key,
        name=kind.label,
        group=kind.group,
        nature=kind.nature,
        page=kind.page,
        to_page=kind.to_page,
        resource=resource_out(kind.resource),
        any_discipline=kind.specializations == "any",
        specializations=[] if kind.specializations == "any" else list(kind.specializations),
        specialization_label=kind.specialization_label,
        numina=[
            NuminaOut(name=n.name, page=n.page, levels=list(n.levels), dots=n.dots)
            for n in kind.numina
        ],
        powers=[power_out(p) for p in kind.powers],
        health_per_rating=kind.health_per_rating,
        rating_max=stock.rating_max(kind, epic),
        rating_min=kind.rating_min,
        notes=list(kind.notes),
        custom=kind.custom,
        panels=PanelsOut(**asdict(kind.panels)),
        book=kind.book,
        pools=[kind_pool_out(p) for p in kind.pools],
        paths_max=kind.paths_max,
        has_vol2=kind.key in vol2_variants(),
        vol2=variant_out(vol2_variants().get(kind.key)),
        elder=epic and kind.nature == "supernatural",
    )


def stock_out(db: DbSession, npc: Character) -> StockNpcOut:
    row, book = npcs.book_block(db, npc)
    own = npcs.own_numbers(npc)
    stats = npc_numbers_rules.with_own(book, own)
    assert npc.npc_kind is not None
    troupe = npcs.troupe_of(db, npc)
    return StockNpcOut(
        character_id=npc.id,
        troupe_id=npc.owner_troupe_id,
        npc_kind=npc.npc_kind,
        kind=kind_out(npcs.troupe_kind(db, npc), troupe is not None and troupe.stock_epic),
        custom_kind=CustomKind.model_validate(npc.npc_custom_kind) if npc.npc_custom_kind else None,
        rating=row.rating,
        specializations=[Specialization.model_validate(s) for s in row.specializations],
        notes=row.notes,
        numbers=numbers_out(npc_numbers_rules.stock_numbers(own, book)),
        count=row.count,
        item_members=npcs.item_members(db, npc, row),
        sect=sheets.chosen(db, npc, "sect"),
        stats=StatBlockOut(
            rating=stats.rating,
            pool=stats.pool,
            skill_pools=[SkillPool(name=n, pool=p) for n, p in stats.skill_pools],
            powers=[PowerDots(name=n, dots=d) for n, d in stats.powers],
            built_in=[power_out(p) for p in stats.built_in],
            health=stats.health,
            resource=resource_out(stats.resource),
            willpower=stats.willpower,
            retests=stats.retests,
            rules=list(stats.rules),
            pools=[pool_out(p) for p in stats.pools],
            size=size_out(stats.size),
            attacks=stats.attacks,
        ),
    )


def custom_dict(custom: CustomKind | None) -> dict[str, Any] | None:
    return custom.model_dump() if custom is not None else None


class Rating(BaseModel):
    category: str
    name: str
    detail: str = Field(default="", max_length=200)
    # Null for an unrated choice such as a clan; 0 removes a rated trait.
    rating: int | None = Field(default=None, ge=0)


class TallyLineOut(BaseModel):
    category: str
    name: str
    detail: str
    rating: int
    cost: int | None
    note: str


class BrokenOut(BaseModel):
    """A rule the NPC breaks, which would refuse a player's character (#1411)."""

    category: str
    # The trait that breaks it; "" for a whole category's (its merits' points).
    name: str
    detail: str
    message: str


class Tally(BaseModel):
    total: int
    lines: list[TallyLineOut]
    # Every rule it breaks: its staff are warned, never stopped.
    broken: list[BrokenOut] = []


@router.get("/npc-kinds")
def list_npc_kinds(
    user: CurrentUser, db: DbSession, troupe_id: uuid.UUID | None = None
) -> list[NpcKindOut]:
    """Every kind an NPC can be, from the rules data (MET: VTM pp. 489–505), as the core
    book has them; or, for a troupe's staff, as the troupe plays them: Volume 2's
    hunters where it chooses them, and to rating 10 with Epic Stock NPCs (#1382)."""
    if troupe_id is None:
        return [kind_out(kind) for kind in kinds_for().values()]
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_NPCS)
    return [kind_out(kind, troupe.stock_epic) for kind in kinds_for(npcs.vol2_of(troupe)).values()]


@router.get("/troupes/{troupe_id}/npcs")
def list_npcs(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> list[NpcOut]:
    staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_NPCS)
    found = list(
        db.scalars(
            select(Character)
            .where(
                Character.kind == "npc",
                Character.owner_troupe_id == troupe_id,
                quick_npcs.listed(),
            )
            .order_by(Character.name)
        )
    )
    rows = {
        row.character_id: row
        for row in db.scalars(
            select(StockNpc).where(StockNpc.character_id.in_([c.id for c in found]))
        )
    }
    listed = {c.id for c in found if c.on_whos_who}
    claims = {
        row.character_id: row.expires_at
        for row in db.scalars(
            select(NpcClaim).where(
                NpcClaim.character_id.in_([c.id for c in found]),
                NpcClaim.expires_at > datetime.now(UTC),
            )
        )
    }
    return [
        NpcOut(
            **out.model_dump(),
            stock_rating=rows[out.id].rating if out.id in rows else None,
            stock_count=rows[out.id].count if out.id in rows else None,
            on_whos_who=out.id in listed,
            claim_expires_at=claims.get(out.id),
        )
        for out in characters_out(db, found)
    ]


@router.get("/troupes/{troupe_id}/quick-npcs")
def list_quick_npcs(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> list[QuickNpcOut]:
    """The troupe's Quick NPCs, made straight from its scenes and left out of its other
    lists: those in play first, then those retired with their scenes."""
    staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_NPCS)
    found = quick_npcs.of_troupe(db, troupe_id)
    rows = {
        row.character_id: row
        for row in db.scalars(
            select(StockNpc).where(StockNpc.character_id.in_([c.id for c in found]))
        )
    }
    scenes = {
        scene.id: scene.name
        for scene in db.scalars(
            select(Scene).where(Scene.id.in_({c.quick_scene_id for c in found} - {None}))
        )
    }
    return [
        QuickNpcOut(
            character_id=c.id,
            name=c.name,
            status=c.status,
            npc_kind_name=kind_name(c.npc_kind, c.npc_custom_kind),
            rating=rows[c.id].rating if c.id in rows else 1,
            count=rows[c.id].count if c.id in rows else 1,
            scene_id=c.quick_scene_id,
            scene_name=scenes.get(c.quick_scene_id) if c.quick_scene_id else None,
        )
        for c in found
    ]


@router.post("/troupes/{troupe_id}/quick-npcs/{character_id}/keep")
def keep_quick_npc(
    troupe_id: uuid.UUID, character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> CharacterOut:
    """Keep a Quick NPC: it becomes one of the troupe's NPCs like any other, in its
    lists, and no longer goes with a scene."""
    staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_NPCS)
    npc = db.get(Character, character_id)
    if npc is None or npc.kind != "npc" or npc.owner_troupe_id != troupe_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such NPC in this troupe.")
    if not npc.quick_npc:
        raise HTTPException(status.HTTP_409_CONFLICT, f"{npc.name} is one of the troupe's NPCs.")
    quick_npcs.keep(db, user, npc)
    db.commit()
    return character_out(db, npc)


@router.post("/troupes/{troupe_id}/npcs", status_code=status.HTTP_201_CREATED)
def create_npc(
    troupe_id: uuid.UUID, body: NewNpc, db: DbSession, user: CurrentUser
) -> CharacterOut:
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_NPCS)
    npc_kind = body.npc_kind or ("ghoul" if body.splat == "ghoul" else "vampire")
    splat = npcs.splat_for(npc_kind)
    if db.scalar(select(RuleSet.id).where(RuleSet.splat == splat)) is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"No rules for {splat!r}.")
    if body.stock is not None and body.npc_form != "stock":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Only a Stock NPC has a rating of its own."
        )
    custom = custom_dict(body.custom_kind)
    npc = npcs.create_npc(
        db, user, troupe, splat, body.name, body.wizard, npc_kind, body.npc_form, custom
    )
    if body.stock is not None:
        set_stock_fields(db, user, npc, npc_kind, custom, body.stock, body.stock.count)
    db.commit()
    return character_out(db, npc)


def set_stock_fields(
    db: DbSession,
    user: CurrentUser,
    npc: Character,
    npc_kind: str,
    custom: dict[str, Any] | None,
    fields: StockFields,
    count: int,
    size: str | None = None,
) -> None:
    npcs.set_stock(
        db,
        user,
        npc,
        npc_kind,
        custom,
        fields.rating,
        [stock.Specialization(s.type, s.name) for s in fields.specializations],
        fields.notes,
        count,
        size,
    )


@router.get("/characters/{character_id}/npc/stock")
def read_stock(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> StockNpcOut:
    """A Stock NPC's rating, specializations and notes, and the stat block they make. The
    person it is assigned to (#1341) sees it all but staff's notes."""
    npc = playable_character(db, user, character_id)
    if assigned_only(db, user, npc):
        return stock_out(db, npc).model_copy(update={"notes": ""})
    return stock_out(db, players_character(db, user, character_id))


@router.put("/characters/{character_id}/npc/stock")
def set_stock(
    character_id: uuid.UUID, body: StockIn, db: DbSession, user: CurrentUser
) -> StockNpcOut:
    """Change a Stock NPC's kind, rating, specializations and notes, and how many it
    stands for."""
    npc = players_character(db, user, character_id)
    row = npcs.stock_of(db, npc)
    count = body.count if body.count is not None else row.count
    size = row.size if body.size is None else (body.size or None)
    set_stock_fields(db, user, npc, body.npc_kind, custom_dict(body.custom_kind), body, count, size)
    db.commit()
    return stock_out(db, npc)


@router.get("/characters/{character_id}/npc/numbers")
def read_numbers(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> NpcNumbersOut:
    """An NPC's health levels, Willpower, resource and extra tracks (#1691), for its
    staff and the person it is assigned to."""
    return numbers_out(play.numbers(db, playable_character(db, user, character_id)))


@router.put("/characters/{character_id}/npc/numbers")
def set_numbers(
    character_id: uuid.UUID, body: NpcNumbersIn, db: DbSession, user: CurrentUser
) -> NpcNumbersOut:
    """Set an NPC's own numbers in place of what Horatio works out (#1691), all at once:
    one left out goes back to Horatio's. Never for a player's character."""
    npc = players_character(db, user, character_id)
    own = npc_numbers_rules.Own(
        health=body.health,
        willpower=body.willpower,
        resource_size=body.resource_size,
        resource_per_turn=body.resource_per_turn,
        tracks=tuple(npc_numbers_rules.Track(t.id, t.name, t.boxes) for t in body.tracks),
        heals=body.heals,
        resists=body.resists,
        members=body.members,
    )
    npc_numbers.set_numbers(db, user, npc, own)
    db.commit()
    return numbers_out(play.numbers(db, npc))


class ItemMemberIn(BaseModel):
    # The member who carries it, from 1; None for the group as a whole.
    member: int | None = Field(default=None, ge=1, le=stock.GROUP_MAX)


@router.put("/characters/{character_id}/npc/stock/items/{item_id}")
def set_item_member(
    character_id: uuid.UUID,
    item_id: uuid.UUID,
    body: ItemMemberIn,
    db: DbSession,
    user: CurrentUser,
) -> StockNpcOut:
    """Say which member of a group of Stock NPCs carries one of its items, or that
    the group as a whole does (issue #1056)."""
    npc = players_character(db, user, character_id)
    npcs.set_item_member(db, user, npc, item_id, body.member)
    db.commit()
    return stock_out(db, npc)


class SheetedOut(BaseModel):
    character: CharacterOut
    # What the sheet could not carry over: powers and numina the Vampire rule set
    # has no trait for.
    left_out: list[str]


@router.post("/characters/{character_id}/npc/sheeted")
def make_sheeted(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> SheetedOut:
    """Turn a Stock NPC into a sheeted one, its sheet starting from its rating and
    specializations (horatio.npcs.make_sheeted). There is no turning back."""
    npc = players_character(db, user, character_id)
    if npc.kind != "npc" or npc.npc_form != "stock":
        raise HTTPException(status.HTTP_409_CONFLICT, f"{npc.name} is not a Stock NPC.")
    with sheets.checked(db, npc, user):
        made = npcs.make_sheeted(db, user, npc)
    db.commit()
    return SheetedOut(character=character_out(db, npc), left_out=list(made.left_out))


class NpcCopyOut(BaseModel):
    # The new NPC, "[NPC] <name>".
    character: CharacterOut
    # What the copy could not carry over, by its label; empty for nothing.
    left_out: list[str]


class TakenIn(BaseModel):
    """What an NPC made of a character takes with it (horatio.npc_carrying): what is
    ticked moves to the NPC, and the rest stays."""

    titles: bool = False
    status: bool = False
    equipment: bool = False
    boons: bool = False
    bonds: bool = False


class RetireAsNpcIn(TakenIn):
    reason: leaving.Reason
    note: str = Field(default="", max_length=2000)
    listed: bool = False


class NpcCopyPreview(BaseModel):
    """What the character has that an NPC of it could take: its titles in its home
    troupe, and how many of the rest."""

    titles: list[str]
    status: int
    equipment: int
    boons: int
    bonds: int


def copied_character(
    db: DbSession, user: User, character_id: uuid.UUID
) -> tuple[Character, Troupe]:
    """The player character, and its home troupe, whose running staff `user` is."""
    character = visible_character(db, user, character_id)
    if character.kind != "pc":
        raise HTTPException(status.HTTP_409_CONFLICT, f"{character.name} is already an NPC.")
    if character.home_troupe_id is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"{character.name} has no home troupe to keep it as an NPC."
        )
    troupe: Troupe = staff_troupe(db, user, character.home_troupe_id, TroupeAction.MANAGE_NPCS)
    return character, troupe


@router.get("/characters/{character_id}/npc-copy")
def npc_copy_preview(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> NpcCopyPreview:
    """What an NPC made of the character could take with it, for the running staff of
    its home troupe (horatio.npc_carrying)."""
    character, troupe = copied_character(db, user, character_id)
    found = npc_carrying.held(db, character, troupe)
    return NpcCopyPreview(
        titles=found.titles,
        status=len(found.status),
        equipment=len(found.equipment),
        boons=len(found.boons),
        bonds=len(found.bonds),
    )


@router.post("/characters/{character_id}/npc-copy", status_code=status.HTTP_201_CREATED)
def copy_as_npc(
    character_id: uuid.UUID, db: DbSession, user: CurrentUser, body: TakenIn | None = None
) -> NpcCopyOut:
    """Copy a retired player character as a sheeted NPC of its home troupe
    (horatio.npc_copies, #764), for the troupe's running staff. What is ticked moves to
    the NPC; the rest stays with the original and its player, who isn't told."""
    character, troupe = copied_character(db, user, character_id)
    character = sheets.lock_character(db, character.id)
    ticked = npc_carrying.Ticked(**(body or TakenIn()).model_dump())
    found = npc_copies.copy_as_npc(db, user, character, troupe, ticked)
    db.commit()
    return npc_copy_out(db, found)


@router.post("/characters/{character_id}/retire-as-npc", status_code=status.HTTP_201_CREATED)
def retire_as_npc(
    character_id: uuid.UUID, body: RetireAsNpcIn, db: DbSession, user: CurrentUser
) -> NpcCopyOut:
    """Retire an active player character and make an NPC of it, in one step, for the
    running staff of its home troupe (horatio.npc_copies, #1712). Its player is told it
    was retired, by whom and why, and not of the NPC."""
    character, troupe = copied_character(db, user, character_id)
    character = sheets.lock_character(db, character.id)
    ticked = npc_carrying.Ticked(
        **body.model_dump(include={"titles", "status", "equipment", "boons", "bonds"})
    )
    found = npc_copies.retire_and_copy(
        db, user, character, troupe, ticked, body.reason, body.note, body.listed
    )
    db.commit()
    return npc_copy_out(db, found)


def npc_copy_out(db: DbSession, found: Imported) -> NpcCopyOut:
    return NpcCopyOut(
        character=character_out(db, found.character),
        left_out=[i.label for i in found.items if i.status == "cannot"],
    )


@router.put("/characters/{character_id}/npc/ratings")
def set_rating(character_id: uuid.UUID, body: Rating, db: DbSession, user: CurrentUser) -> Tally:
    """Set one of an NPC's traits straight to a rating, and get the new tally."""
    npc = players_character(db, user, character_id)
    with sheets.checked(db, npc, user):
        npcs.set_rating(db, user, npc, body.category, body.name, body.detail, body.rating)
    db.commit()
    return tally(character_id, db, user)


class DetailChange(BaseModel):
    category: str
    name: str
    # The detail the NPC holds the trait with now ("" for none), and the one it takes.
    detail: str = Field(default="", max_length=200)
    to: str = Field(max_length=200)


@router.put("/characters/{character_id}/npc/detail")
def set_detail(
    character_id: uuid.UUID, body: DetailChange, db: DbSession, user: CurrentUser
) -> Tally:
    """Change the detail of one of an NPC's traits in place, and get the new tally."""
    npc = players_character(db, user, character_id)
    with sheets.checked(db, npc, user):
        npcs.set_detail(db, user, npc, body.category, body.name, body.detail, body.to.strip())
    db.commit()
    return tally(character_id, db, user)


@router.get("/characters/{character_id}/npc/tally")
def tally(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> Tally:
    """What the NPC's sheet would be worth in experience under its troupe's rules, and
    every rule it breaks."""
    npc = players_character(db, user, character_id)
    if npc.kind != "npc":
        raise HTTPException(status.HTTP_409_CONFLICT, "Only NPCs have a tally.")
    total, lines = npcs.tally(db, npc)
    return Tally(
        total=total,
        lines=[
            TallyLineOut(
                category=line.category,
                name=line.name,
                detail=line.detail,
                rating=line.rating,
                cost=line.cost,
                note=line.note,
            )
            for line in lines
        ],
        broken=[
            BrokenOut(category=b.category, name=b.name, detail=b.detail, message=b.message)
            for b in npcs.broken_rules(db, npc, lines)
        ],
    )


class NpcPlacedOut(BaseModel):
    name: str
    detail: str
    # The pick's rating, or the points it takes from a budget.
    pick: int
    # "fit": placed by the fitting; "staff": placed by hand, which a refit keeps.
    by: Literal["fit", "staff"]


class NpcCandidateOut(BaseModel):
    name: str
    detail: str
    rating: int


class NpcPoolOut(BaseModel):
    category: str
    category_name: str
    kind: Literal["picks", "points"]
    # The pick's rating; 0 for a budget of points.
    rating: int
    allowed: int
    placed: list[NpcPlacedOut]
    # The traits a pick here could go on.
    candidates: list[NpcCandidateOut]
    # For the free dots a merit the NPC holds places (Ventrue Royalty's 4, 3 and 2,
    # or a Path merit's conversion): the grant's key, and the merit. Null for a
    # creation pick.
    grant: str | None
    merit: str | None


class NpcKeptOffOut(BaseModel):
    category: str
    name: str
    detail: str
    # What staff took off it: a creation pick, or a merit's place.
    kind: Literal["pick", "place"]


class NpcPicksOut(BaseModel):
    # Whether its picks are fitted to its sheet, and staff may move them; false for
    # an NPC built in the wizard, whose picks are as staff placed them there.
    fitted: bool
    pools: list[NpcPoolOut]
    # The traits staff took a pick or place off, which the fitting leaves without one.
    kept_off: list[NpcKeptOffOut]


class NpcPickNamed(BaseModel):
    name: str
    detail: str = Field(default="", max_length=200)


class NpcPickIn(BaseModel):
    category: str
    name: str
    detail: str = Field(default="", max_length=200)
    # The pick's rating; left out for a budget of points, which takes the whole trait.
    rating: int | None = Field(default=None, ge=1)
    # The trait whose place in the list it takes.
    replacing: NpcPickNamed | None = None
    # A merit's place rather than a creation pick: its grant's key (NpcPoolOut.grant),
    # with `rating` the place.
    grant: str | None = Field(default=None, max_length=200)


class NpcPickOff(BaseModel):
    category: str
    name: str
    detail: str = Field(default="", max_length=200)
    # Take off a merit's place, not a creation pick: its grant's key.
    grant: str | None = Field(default=None, max_length=200)


def picks_out(db: DbSession, npc: Character) -> NpcPicksOut:
    found = npc_picks.view(db, npc)
    return NpcPicksOut(
        fitted=found.fitted,
        pools=[
            NpcPoolOut(
                category=p.category,
                category_name=p.category_name,
                kind="points" if p.kind == "points" else "picks",
                rating=p.rating,
                allowed=p.allowed,
                placed=[
                    NpcPlacedOut(
                        name=x.name,
                        detail=x.detail,
                        pick=x.pick,
                        by="fit" if x.by == "fit" else "staff",
                    )
                    for x in p.placed
                ],
                candidates=[NpcCandidateOut(**asdict(c)) for c in p.candidates],
                grant=p.grant,
                merit=p.merit,
            )
            for p in found.pools
        ],
        kept_off=[
            NpcKeptOffOut(
                category=k.category,
                name=k.name,
                detail=k.detail,
                kind="place" if k.kind == "place" else "pick",
            )
            for k in found.kept_off
        ],
    )


def sheeted_npc(db: DbSession, user: CurrentUser, character_id: uuid.UUID) -> Character:
    npc = players_character(db, user, character_id)
    if npc.kind != "npc" or npc.npc_form != "sheeted":
        raise HTTPException(status.HTTP_409_CONFLICT, f"{npc.name} has no sheet of creation picks.")
    return npc


@router.get("/characters/{character_id}/npc/picks")
def read_picks(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> NpcPicksOut:
    """The NPC's creation picks, and where each could go (horatio.npc_picks)."""
    return picks_out(db, sheeted_npc(db, user, character_id))


@router.put("/characters/{character_id}/npc/picks")
def place_pick(
    character_id: uuid.UUID, body: NpcPickIn, db: DbSession, user: CurrentUser
) -> NpcPicksOut:
    """Place a creation pick, or a merit's place, on a trait by hand; the rest are
    fitted around it."""
    npc = sheeted_npc(db, user, character_id)
    replacing = (body.replacing.name, body.replacing.detail) if body.replacing else None
    if body.grant is not None:
        npc_picks.pin_place(
            db,
            user,
            npc,
            body.grant,
            body.category,
            body.name,
            body.detail,
            body.rating,
            replacing,
        )
    else:
        npc_picks.pin(db, user, npc, body.category, body.name, body.detail, body.rating, replacing)
    db.commit()
    return picks_out(db, npc)


@router.post("/characters/{character_id}/npc/picks/off")
def take_pick_off(
    character_id: uuid.UUID, body: NpcPickOff, db: DbSession, user: CurrentUser
) -> NpcPicksOut:
    """Take the pick, or a merit's place, off a trait, and keep the fitting from
    giving it one."""
    npc = sheeted_npc(db, user, character_id)
    if body.grant is not None:
        npc_picks.take_place_off(db, user, npc, body.category, body.name, body.detail)
    else:
        npc_picks.take_off(db, user, npc, body.category, body.name, body.detail)
    db.commit()
    return picks_out(db, npc)


@router.post("/characters/{character_id}/npc/picks/refit")
def refit_picks(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> NpcPicksOut:
    """Forget the picks and places set or taken off by hand, and fit them all again."""
    npc = sheeted_npc(db, user, character_id)
    npc_picks.refit(db, user, npc)
    db.commit()
    return picks_out(db, npc)
