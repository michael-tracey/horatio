"""NPCs: characters a troupe's staff make and keep for the troupe (CONTEXT.md: NPC).

An NPC belongs to its troupe: it is approved there from the start, plays by
the troupe's house rules, needs no approval and takes part in downtimes
only while it is assigned to someone (horatio.downtime_players). Staff can
build one through the creation wizard, or quickly by setting ratings
directly; either way no experience is spent, and a running tally shows what
the build would be worth under the troupe's rules.

Every NPC has a kind (horatio.rules.npc_kinds), such as a vampire, a mortal or a
werewolf, all on the Vampire rule set, and a form: sheeted, with a full sheet as
above, or stock, with only an NPC rating and specializations (horatio.rules.stock).
"""

import uuid
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, select
from sqlalchemy.orm import Session

from horatio import audit, creation_xp, npc_picks, sect_status, specializations
from horatio.creation import grant_starting_traits
from horatio.models import (
    Character,
    CharacterTrait,
    EquipmentItem,
    StockNpc,
    Troupe,
    TroupeMembership,
    User,
)
from horatio.rules import stock
from horatio.rules.grants import raised_by
from horatio.rules.model import TroupeRules
from horatio.rules.npc_kinds import NpcKind, Resource, custom_kind, kinds_for, vol2_variants
from horatio.rules.npc_numbers import Own, to_sheet, with_own
from horatio.rules.pricing import NotAllowed, PricingError, trait_cost
from horatio.rules.store import read_troupe_rules
from horatio.sheets import (
    NPC_RATING_MAX,
    SheetRow,
    chosen,
    conflict,
    ensure_offered,
    find_definition,
    held_at,
    held_beyond_limit,
    held_points,
    highest_rating,
    rename_detail,
    replace_choice,
    rules_for,
    sheet_effects,
    sheet_rows,
    sheet_violations,
    unprocessable,
)

Form = Literal["sheeted", "stock"]


def resolve_kind(key: str, custom: Mapping[str, Any] | None, vol2: Collection[str] = ()) -> NpcKind:
    """The kind with `key`, and for the custom kind, as `custom` sets it up:
    {"name", "nature", "resource": {"name", "size", "per_turn", "regains"?}}. Volume 2's
    rewrite of it for a troupe that plays the kinds in `vol2` by Volume 2 (#1382)."""
    kind = kinds_for(vol2).get(key)
    if kind is None:
        raise unprocessable(f"There is no NPC kind {key!r}.")
    if not kind.custom:
        if custom is not None:
            raise unprocessable(f"Only a custom kind is set up by hand, not {kind.name}.")
        return kind
    if custom is None:
        raise unprocessable(
            "A custom kind needs a name, whether it is mortal, and its resource's name and size."
        )
    return custom_kind(kind, custom["name"], custom["nature"], Resource(**custom["resource"]))


def kind_of(npc: Character, vol2: Collection[str] = ()) -> NpcKind:
    """The NPC's kind, with a custom kind as staff set it up for it."""
    if npc.npc_kind is None:
        raise conflict("Only an NPC has a kind.")
    return resolve_kind(npc.npc_kind, npc.npc_custom_kind, vol2)


def troupe_of(db: Session, npc: Character) -> Troupe | None:
    return db.get(Troupe, npc.owner_troupe_id) if npc.owner_troupe_id else None


def vol2_of(troupe: Troupe | None) -> list[str]:
    """The NPC kinds a troupe plays by Volume 2's rewrite of them (#1382)."""
    return list(troupe.vol2_npc_kinds) if troupe is not None else []


def troupe_kind(db: Session, npc: Character) -> NpcKind:
    """The NPC's kind as its troupe plays it: the core book's, or Volume 2's."""
    return kind_of(npc, vol2_of(troupe_of(db, npc)))


def set_stock_options(
    db: Session, user: User, troupe: Troupe, epic: bool, vol2: Collection[str]
) -> None:
    """Whether the troupe plays Epic Stock NPCs (Vol. 2 p. 315), and the NPC kinds it
    plays by Volume 2's rewrite of them (#1382). An NPC rated above what it now allows
    keeps its rating until it is changed; one of a kind switched between books plays
    by the other book's from now on."""
    variants = vol2_variants()
    unknown = [k for k in vol2 if k not in variants]
    if unknown:
        raise unprocessable(f"Volume 2 doesn't rewrite the NPC kind {unknown[0]!r}.")
    chosen = [k for k in variants if k in vol2]
    if troupe.stock_epic == epic and list(troupe.vol2_npc_kinds) == chosen:
        return
    troupe.stock_epic = epic
    troupe.vol2_npc_kinds = chosen
    audit.record(
        db,
        user,
        "house.stock_npcs",
        troupe_id=troupe.id,
        epic="on" if epic else "off",
        vol2=", ".join(variants[k].name for k in chosen) or "none",
    )


def elder_powers(db: Session, npc: Character) -> dict[str, list[str]]:
    """Each discipline's elder powers in the NPC's troupe's rule set, by discipline:
    "Potence": ["Potence: Force", ...], for the elder specialisation (Issue 1 p. 113)."""
    rule_set = read_troupe_rules(db, "vampire", npc.owner_troupe_id).rule_set
    found: dict[str, list[str]] = {}
    for category, name in rule_set.traits:
        if category == "elder_disciplines" and ": " in name:
            found.setdefault(name.split(": ", 1)[0], []).append(name)
    return found


def splat_for(kind: str) -> str:
    """The rule set an NPC of `kind` is built on: a ghoul's, for a ghoul; the
    Vampire rule set for every other kind (MET: VTM p. 490)."""
    return "ghoul" if kind == "ghoul" else "vampire"


def create_npc(
    db: Session,
    staff: User,
    troupe: Troupe,
    splat: str,
    name: str,
    wizard: bool,
    npc_kind: str = "vampire",
    npc_form: Form = "sheeted",
    custom: Mapping[str, Any] | None = None,
) -> Character:
    """A new NPC in `troupe`. A sheeted one, with `wizard`, starts in character
    creation; without, it is ready for its ratings to be set directly. A Stock NPC
    starts at rating 1 with no specializations, for `set_stock` to fill in."""
    resolve_kind(npc_kind, custom)
    if npc_form == "stock" and wizard:
        raise unprocessable("A Stock NPC has no sheet to build step by step.")
    npc = Character(
        player_id=staff.id,
        splat=splat,
        name=name,
        kind="npc",
        npc_kind=npc_kind,
        npc_form=npc_form,
        npc_custom_kind=dict(custom) if custom is not None else None,
        owner_troupe_id=troupe.id,
        home_troupe_id=troupe.id,
        creation_completed_at=None if wizard else datetime.now(UTC),
        # Built without the wizard, its creation picks are fitted to its sheet (#527).
        fits_picks=npc_form == "sheeted" and not wizard,
    )
    db.add(npc)
    db.flush()
    db.add(TroupeMembership(troupe_id=troupe.id, character_id=npc.id))
    if npc_form == "stock":
        db.add(StockNpc(character_id=npc.id, rating=1))
    else:
        grant_starting_traits(
            db, rules_for(db, npc), npc, skip=no_panels(resolve_kind(npc_kind, custom))
        )
    db.flush()
    audit.record(
        db,
        staff,
        "npc.created",
        troupe_id=troupe.id,
        character_id=npc.id,
        npc_kind=npc_kind,
        npc_form=npc_form,
    )
    return npc


def no_panels(kind: NpcKind) -> tuple[str, ...]:
    """The sheet categories a kind has no use for, so its NPCs start without them:
    no Humanity for one that has no Morality."""
    return () if kind.panels.morality else ("paths",)


def stock_of(db: Session, npc: Character) -> StockNpc:
    found = db.scalar(select(StockNpc).where(StockNpc.character_id == npc.id))
    if npc.npc_form != "stock" or found is None:
        raise conflict(f"{npc.name} is not a Stock NPC.")
    return found


def specializations_of(row: StockNpc) -> list[stock.Specialization]:
    return [stock.Specialization(s["type"], s["name"]) for s in row.specializations]


def own_numbers(npc: Character) -> Own:
    """The numbers staff set on the NPC in place of Horatio's (#1691). What it has with
    them is horatio.play.numbers, for any NPC."""
    return Own.read(npc.npc_numbers)


def stat_block(db: Session, npc: Character) -> tuple[StockNpc, stock.StatBlock]:
    """Its row and its stat block, with the numbers staff set on it in place of the book's."""
    row, block = book_block(db, npc)
    return row, with_own(block, own_numbers(npc))


def book_block(db: Session, npc: Character) -> tuple[StockNpc, stock.StatBlock]:
    """Its row and its stat block as the book works it out, whatever staff set on it."""
    row = stock_of(db, npc)
    specializations = specializations_of(row)
    elder = stock.Specialization("power", stock.ELDER) in specializations
    return row, stock.stat_block(
        troupe_kind(db, npc),
        row.rating,
        specializations,
        elder_powers(db, npc) if elder else None,
        row.size,
    )


def set_stock(
    db: Session,
    staff: User,
    npc: Character,
    npc_kind: str,
    custom: Mapping[str, Any] | None,
    rating: int,
    specializations: Sequence[stock.Specialization],
    notes: str,
    count: int = 1,
    size: str | None = None,
) -> None:
    """Change a Stock NPC: its kind, rating, specializations and notes, as the
    Stock NPC rules allow them (horatio.rules.stock), how many it stands for
    (issue #1056), and a giant monster's size (#1382). Its skills, disciplines and
    paths are the Vampire rule set's, under its troupe's house rules, and its kind
    and rating as its troupe plays them: Volume 2's hunters, and Epic Stock NPCs.
    Items a member gone from a smaller group carried are the group's."""
    row = stock_of(db, npc)
    if not 1 <= count <= stock.GROUP_MAX:
        raise unprocessable(f"A group of Stock NPCs has 1 to {stock.GROUP_MAX} members.")
    troupe = troupe_of(db, npc)
    kind = resolve_kind(npc_kind, custom, vol2_of(troupe))
    rule_set = read_troupe_rules(db, "vampire", npc.owner_troupe_id).rule_set
    names = {
        category: {name for (c, name) in rule_set.traits if c == category}
        for category in ("skills", "disciplines")
    }
    epic = troupe is not None and troupe.stock_epic
    try:
        stock.check(
            kind, rating, specializations, names["skills"], names["disciplines"], epic, size
        )
    except stock.StockError as error:
        raise unprocessable(str(error)) from error
    held = sheet_rows(db, npc) if splat_for(npc_kind) != npc.splat else []
    npc.npc_kind = npc_kind
    npc.npc_custom_kind = dict(custom) if custom is not None else None
    npc.splat = splat_for(npc_kind)
    if held:
        db.flush()
        carry_traits(db, staff, npc, held)
    row.rating = rating
    row.specializations = [{"type": s.type, "name": s.name} for s in specializations]
    row.notes = notes
    row.count = count
    row.size = size
    row.item_members = {k: n for k, n in row.item_members.items() if n <= count}
    own = own_numbers(npc)
    if own.members:
        # A single one has its own name, and a member gone takes theirs.
        named = {n: name for n, name in own.members.items() if count > 1 and n <= count}
        npc.npc_numbers = replace(own, members=named).kept()
    db.flush()
    audit.record(db, staff, "npc.stock_changed", troupe_id=npc.owner_troupe_id, character_id=npc.id)


def carry_traits(db: Session, staff: User, npc: Character, held: Sequence[SheetRow]) -> None:
    """A Stock NPC changed between ghoul and vampire holds its traits (its sect, the
    one it has) by its new rule set's of the same name, not the old one's (#1291).
    One its new rule set lacks goes, and the status of a sect it no longer has."""
    for row in held:
        try:
            definition, _ = find_definition(db, npc, row.category.key, row.definition.name)
        except HTTPException:
            db.delete(row.trait)
            continue
        row.trait.trait_definition_id = definition.id
    db.flush()
    if any(r.category.key == "sect" for r in held) and chosen(db, npc, "sect") is None:
        sect_status.clear(db, staff, npc, None)


# A Stock NPC's kind's pool on the Play View, as a tracker of its own (#1382):
# "pool:Minor Miracles".
POOL = "pool:"


def pool_key(name: str) -> str:
    return POOL + name


# An extra track staff gave an NPC (#1691), as a tracker: "track:<id>".
TRACK = "track:"


def track_key(track_id: str) -> str:
    return TRACK + track_id


def member_name(number: int) -> str:
    """A member of a group of Stock NPCs with no name of its own (`Own.member_name`)."""
    return f"Member {number}"


def item_members(db: Session, npc: Character, row: StockNpc) -> dict[str, int]:
    """Which member of a group carries each item it holds now, by the item's id;
    an item not here is the group's. Empty for a single Stock NPC."""
    if row.count < 2:
        return {}
    held = {str(i) for i in db.scalars(select(EquipmentItem.id).where(held_by(npc)))}
    return {k: n for k, n in row.item_members.items() if k in held and n <= row.count}


def held_by(npc: Character) -> ColumnElement[bool]:
    return (EquipmentItem.character_id == npc.id) & (EquipmentItem.status == "held")


def set_item_member(
    db: Session, staff: User, npc: Character, item_id: uuid.UUID, member: int | None
) -> None:
    """Say which member of a group of Stock NPCs carries one of its items, or None
    for the group as a whole (issue #1056)."""
    row = stock_of(db, npc)
    item = db.scalar(select(EquipmentItem).where(EquipmentItem.id == item_id, held_by(npc)))
    if item is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"{npc.name} doesn't hold that item.")
    if member is not None and not 1 <= member <= row.count:
        raise unprocessable(
            f"{npc.name} has {row.count} member{'s' if row.count != 1 else ''}: no member {member}."
        )
    found = {k: n for k, n in row.item_members.items() if k != str(item_id)}
    if member is not None:
        found[str(item_id)] = member
    row.item_members = found
    db.flush()
    audit.record(
        db,
        staff,
        "npc.stock_item_member",
        troupe_id=npc.owner_troupe_id,
        character_id=npc.id,
        item=item.name,
        member=own_numbers(npc).member_name(member) if member is not None else "the whole group",
    )


def set_rating(
    db: Session,
    staff: User,
    npc: Character,
    category_key: str,
    name: str,
    detail: str,
    rating: int | None,
) -> None:
    """Set an NPC's trait straight to `rating` (0 removes it), with no experience spent.
    Unrated traits replace the category's choice, and so does a new trait in a
    category that holds one (a focus, or its Morality): the new one takes the old
    one's place, starting dots and all. A Stock NPC has no sheet, only its sect, which
    its titles need (#1243)."""
    if npc.kind != "npc":
        raise conflict("Only an NPC's ratings can be set directly.")
    if npc.npc_form == "stock" and category_key != "sect":
        raise conflict("A Stock NPC has no sheet: change its rating and specialisations instead.")
    definition, category = find_definition(db, npc, category_key, name)
    if not category.rated:
        if rating is not None:
            raise unprocessable(f"{category.name} has no rating.")
        sect = chosen(db, npc, "sect")
        replace_choice(db, npc, definition, category, detail)
        db.flush()
        if category.key == "sect" and name != sect:
            sect_status.clear(db, staff, npc, name)
            sect_status.sect_changed(db, staff, npc, sect, name)
        return
    if rating is None or rating < 0:
        raise unprocessable(f"{category.name} needs a rating.")
    # Past the category's highest is allowed and only warned of (#1411), to a point.
    highest = highest_rating(npc, category)
    if highest is not None and rating > highest:
        raise unprocessable(f"{category.name} cannot go above {highest}.")
    fixed = held_at(db, npc, category.key, definition.name)
    if fixed is not None and rating not in (0, fixed):
        raise unprocessable(f"{name} is always rated {fixed}.")

    trait = db.scalar(
        select(CharacterTrait).where(
            CharacterTrait.character_id == npc.id,
            CharacterTrait.trait_definition_id == definition.id,
            CharacterTrait.detail == detail,
        )
    )
    if rating == 0:
        if trait is not None:
            db.delete(trait)
        db.flush()
        return
    if trait is None or not trait.rating:
        ensure_offered(db, npc, category.key, definition.name)
        # A specialisation from the troupe's list, where its NPCs are held to it (#1360).
        specializations.check_choice(db, npc, category, definition.name, detail)
    if trait is None and category.max_held == 1:
        # A choice such as a focus or a Path: the new one takes the place of the one
        # chosen before, as a PC's swap does (one a merit grants stays).
        held = [
            r.trait
            for r in sheet_rows(db, npc)
            if r.category.key == category.key and not r.trait.granted_rating
        ]
        for extra in held[1:]:
            db.delete(extra)
        if held:
            trait = held[0]
            trait.trait_definition_id = definition.id
            trait.detail = detail
        db.flush()
    if trait is None:
        trait = CharacterTrait(
            character_id=npc.id, trait_definition_id=definition.id, detail=detail
        )
        db.add(trait)
    npc_picks.set_straight(trait, rating)
    db.flush()


def set_detail(
    db: Session,
    staff: User,
    npc: Character,
    category_key: str,
    name: str,
    detail: str,
    to: str,
) -> None:
    """Change the detail of a trait the NPC holds: a merit's choice (Thaumaturgic
    Expertise's path), a skill's field or a background's name. The trait keeps its
    rating, its creation pick and any pick staff placed by hand, and its grants follow
    the new detail (horatio.sheets.checked)."""
    if npc.kind != "npc":
        raise conflict("Only an NPC's details can be set directly.")
    if npc.npc_form == "stock":
        raise conflict("A Stock NPC has no sheet: change its rating and specialisations instead.")
    definition, category = find_definition(db, npc, category_key, name)
    trait = db.scalar(
        select(CharacterTrait).where(
            CharacterTrait.character_id == npc.id,
            CharacterTrait.trait_definition_id == definition.id,
            CharacterTrait.detail == detail,
        )
    )
    if trait is None:
        raise conflict(f"The NPC does not have {shown(definition.name, detail)}.")
    if to == detail:
        return
    specializations.check_choice(db, npc, category, definition.name, to)
    clash = db.scalar(
        select(CharacterTrait.id).where(
            CharacterTrait.character_id == npc.id,
            CharacterTrait.trait_definition_id == definition.id,
            CharacterTrait.detail == to,
        )
    )
    if clash is not None:
        raise conflict(f"The NPC already has {shown(definition.name, to)}.")
    rename_detail(db, staff, npc, definition, trait, to)


def shown(name: str, detail: str) -> str:
    return f"{name}: {detail}" if detail else name


@dataclass
class TallyLine:
    category: str
    name: str
    detail: str
    rating: int
    cost: int | None  # None: this troupe's rules do not allow it
    note: str = ""


def tally(db: Session, npc: Character) -> tuple[int, list[TallyLine]]:
    """What the NPC's sheet would cost in experience under its troupe's rules, trait
    by trait. Starting traits and creation picks count as free, as for a PC: on an NPC
    built without the wizard, the picks fitted to its sheet (horatio.npc_picks). But
    merits and flaws taken as picks cost and give XP, as a PC's do (horatio.creation_xp)."""
    rules = rules_for(db, npc)
    rows = sheet_rows(db, npc)
    sheet = [r.as_rules_trait() for r in rows]
    taken = {(line.definition_id, line.detail): line for line in creation_xp.due(db, npc)}
    # Dots no XP buys but creation gives as points (a ghoul's 5 discipline dots,
    # MET: VtM core p. 296): free up to the points, by category.
    points = {r.category: r.points for r in rules.creation_rules() if r.points is not None}
    # Less what creation picks already hold, so no dot counts twice.
    for row in rows:
        if row.category.key in points and row.trait.creation_pick:
            points[row.category.key] -= row.trait.creation_pick
    lines: list[TallyLine] = []
    for row in rows:
        if not row.category.rated or not row.trait.rating:
            continue
        line = TallyLine(
            row.category.key, row.definition.name, row.trait.detail, row.trait.rating, None
        )
        given = taken.get((row.definition.id, row.trait.detail))
        if given is not None:
            line.cost = -given.worth
            line.note = "taken in creation"
            if row.category.key == "flaws" and given.worth < (row.trait.creation_pick or 0):
                line.note += f": flaws give at most {given.budget} XP"
            lines.append(line)
            continue
        try:
            line.cost = trait_cost(rules, sheet, row.as_rules_trait(), capped=False).cost
            if row.trait.creation_pick is not None:
                line.note = "starting dots"
        except NotAllowed:
            left = points.get(row.category.key, 0)
            if row.trait.rating <= left:
                points[row.category.key] = left - row.trait.rating
                line.cost = 0
                line.note = "starting dots"
            else:
                line.note = "not allowed in this troupe"
        except PricingError as error:
            line.note = str(error)
        lines.append(line)
    return sum(line.cost or 0 for line in lines), lines


@dataclass(frozen=True)
class Broken:
    """A rule an NPC's sheet breaks. Its staff are warned of it, never stopped as a
    player would be (#1411)."""

    category: str
    name: str
    detail: str
    message: str


def broken_rules(db: Session, npc: Character, lines: Sequence[TallyLine]) -> list[Broken]:
    """Every rule the NPC's sheet breaks that would refuse a player's character: its
    checks (prerequisites, clan and sect limits, forbidden combinations), ratings past
    the most the rules allow, points past a category's limit, and, from its `tally`,
    the traits its troupe's costs don't sell."""
    rules = rules_for(db, npc)
    found = [
        Broken(v.subject.category, v.subject.name, v.subject.detail, v.on_sheet)
        for v in sheet_violations(db, npc)
    ]
    effects = sheet_effects(db, npc)
    for row in sheet_rows(db, npc):
        rating = row.trait.rating or 0
        category = row.category
        if not category.rated or not rating or row.trait.granted_rating >= rating:
            continue
        highest = category.max_rating
        if category.usual_max is not None:
            raised = raised_by(effects, category.key, row.definition.name, row.trait.detail)
            highest = min(category.usual_max + raised, highest or NPC_RATING_MAX)
        if highest is not None and rating > highest:
            found.append(
                Broken(
                    category.key,
                    row.definition.name,
                    row.trait.detail,
                    f"{shown(row.definition.name, row.trait.detail)} is rated {rating};"
                    f" the rules allow at most {highest}.",
                )
            )
    for key, count in held_beyond_limit(db, npc).items():
        category = rules.rule_set.categories[key]
        found.append(
            Broken(
                key,
                "",
                "",
                f"It holds {count} {category.name.lower()}; a character holds"
                f" {category.max_held}, and only merits grant more.",
            )
        )
    for category in rules.rule_set.categories.values():
        if category.points_limit is None or pays_out(rules, category.key):
            continue
        used = held_points(db, npc, category.key)
        if used > category.points_limit:
            found.append(
                Broken(
                    category.key,
                    "",
                    "",
                    f"Its {category.name.lower()} come to {used} points; a character holds"
                    f" at most {category.points_limit}.",
                )
            )
    found += [
        Broken(
            line.category, line.name, line.detail, f"{shown(line.name, line.detail)}: {line.note}."
        )
        for line in lines
        if line.cost is None
    ]
    return found


def pays_out(rules: TroupeRules, category: str) -> bool:
    """Whether a category's traits give XP rather than cost it (flaws): its points
    limit is only the most it pays, and holding more breaks no rule (p. 106)."""
    return any(
        r.category == category and r.trait is None and (r.rate or 0) < 0
        for r in rules.rule_set.cost_rules
    )


# A converted Stock NPC's attributes: Physical, Social and Mental each at its pool,
# the rating times two (MET: VTM p. 489), and never above this.
ATTRIBUTES = ("Physical", "Social", "Mental")
ATTRIBUTE_MAX = 10
# Skills and disciplines come across at the rating, as far as this (p. 490).
DOTS_MAX = 5


@dataclass(frozen=True)
class Conversion:
    """What a Stock NPC becomes as a sheet: the ratings to set, and the specializations
    and powers that have no trait in the Vampire rule set to carry them."""

    ratings: tuple[tuple[str, str, int], ...]
    left_out: tuple[str, ...]


def conversion(
    block: stock.StatBlock,
    specializations: Sequence[stock.Specialization],
    traits: Collection[tuple[str, str]],
) -> Conversion:
    """The sheet a Stock NPC starts as, in the Stock NPC rules' own terms:
    - each attribute at the pool (rating × 2), up to 10;
    - each skill specialization as that skill at the NPC rating, up to 5;
    - each discipline or path in its stat block (a discipline specialization, or one
      its kind gives) at the dots the block reaches, up to 5.
    What the rule set has no trait for (True Faith, Feral Claws) is left out."""
    ratings: list[tuple[str, str, int]] = [
        ("attributes", name, min(block.pool, ATTRIBUTE_MAX)) for name in ATTRIBUTES
    ]
    left_out: list[str] = []
    for s in specializations:
        if s.type == "skill":
            ratings.append(("skills", s.name, min(block.rating, DOTS_MAX)))
    for name, dots in block.powers:
        if ("disciplines", name) in traits:
            ratings.append(("disciplines", name, min(dots, DOTS_MAX)))
        else:
            left_out.append(name)
    left_out += [p.name for p in block.built_in]
    return Conversion(tuple(ratings), tuple(left_out))


def make_sheeted(db: Session, staff: User, npc: Character) -> Conversion:
    """Turn a Stock NPC into a sheeted one. It keeps its name, kind, picture and
    memberships; its sheet starts with the kind's starting traits and what
    `conversion` makes of its rating and specializations. Its Stock row goes, as
    a sheeted NPC has no use for it, and its notes, rating and specializations are
    kept in the log entry. Numbers staff set on it stay, its health levels shared out
    over the sheet's three (#1691). It cannot be turned back."""
    row, block = stat_block(db, npc)
    if row.count > 1:
        raise conflict(
            f"{npc.name} is a group of {row.count}: make it one Stock NPC before giving it a sheet."
        )
    kind = troupe_kind(db, npc)
    specializations = specializations_of(row)
    rules = rules_for(db, npc)
    made = conversion(block, specializations, set(rules.rule_set.traits))
    notes, rating = row.notes, row.rating
    npc.npc_form = "sheeted"
    npc.npc_numbers = to_sheet(own_numbers(npc)).kept()
    npc.creation_completed_at = npc.creation_completed_at or datetime.now(UTC)
    # Its ratings are set straight, so its creation picks are fitted to them (#527).
    npc.fits_picks = True
    db.delete(row)
    db.flush()
    grant_starting_traits(db, rules, npc, skip=no_panels(kind))
    left_out = list(made.left_out)
    for category, name, dots in made.ratings:
        try:
            set_rating(db, staff, npc, category, name, "", dots)
        except HTTPException:
            left_out.append(name)
    audit.record(
        db,
        staff,
        "npc.made_sheeted",
        troupe_id=npc.owner_troupe_id,
        character_id=npc.id,
        npc_kind=kind.label,
        rating=rating,
        specializations=", ".join(s.name for s in specializations) or "none",
        left_out=", ".join(left_out) or "none",
        notes=notes,
    )
    return Conversion(made.ratings, tuple(left_out))
