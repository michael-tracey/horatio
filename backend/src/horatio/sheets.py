"""Character sheets: traits, purchases and XP.

The sheet as it stands lives in `character_traits`, and its player edits it
freely. Every rated change is a purchase in the XP history, priced by the
character's troupe rules (its home troupe's, or the plain rule set before it
has one). When a troupe accepts the character as its home, the sheet is frozen
as a `sheet_version`: the player may lower ratings back down to that, undoing
purchases since, but taking away accepted dots is a storyteller's business.

Once the character has a home troupe, every discipline dot it buys waits on
that troupe's staff: the XP is spent at once and refunded if they decline.
A merit or flaw added or removed then is asked of them instead, and made only
when they approve (horatio.merit_requests).
Only a home troupe request locks the sheet, so the differences it settles stay
the differences there are.

A trait can also be held by exception (horatio.trait_exceptions): asked of the
home troupe's staff, or given by them, it sets aside the checks it names for
that trait alone, and `sheet_violations` leaves them out.
"""

import uuid
from collections.abc import Iterable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any, Literal

from fastapi import HTTPException, status
from sqlalchemy import delete, event, func, inspect, select, true
from sqlalchemy.orm import ORMExecuteState, Session, aliased

from horatio import audit, free_changes, notifications, repricing, request_cache, xp_range
from horatio.models import (
    AlternateIdentity,
    AppliedHouseTrait,
    Approval,
    Character,
    CharacterTrait,
    DisciplinePurchase,
    HeldStatus,
    Retainer,
    RuleSet,
    SheetVersion,
    TraitCategory,
    TraitDefinition,
    TraitException,
    Troupe,
    TroupeMembership,
    User,
    XpEntry,
)
from horatio.rules.checks import (
    SECT_KEY,
    Context,
    Violation,
    is_ban,
    matches,
    traits_in,
    violations,
    without_name,
)
from horatio.rules.conditions import describe as describe_condition
from horatio.rules.grants import (
    Effects,
    Opening,
    barred,
    choices,
    effects,
    opened,
    openers,
    opening,
    raised_by,
    set_aside,
)
from horatio.rules.house_effects import either
from horatio.rules.model import (
    DEFAULT_MAX_RATING,
    FreeChoice,
    RuleSetData,
    SheetTrait,
    TroupeRules,
)
from horatio.rules.pricing import (
    NotAllowed,
    PricingError,
    Quote,
    fixed_rating,
    points,
    purchase_cost,
    trait_cost,
)
from horatio.rules.splats import SPLATS
from horatio.rules.status import STATUS_CATEGORY
from horatio.rules.store import read_troupe_rules

if TYPE_CHECKING:
    from horatio.diablerie import Adjust

TraitKey = tuple[str, str, str]  # category, name, detail

# Categories whose every dot, once the character has a home troupe, waits on its staff.
NEEDS_HOME_APPROVAL = frozenset({"disciplines"})

# Approvals that hold dots on the sheet until decided: declining or withdrawing
# takes them back and refunds the XP.
HELD_KINDS = ("discipline", "review", "exception")

# Categories where, once a home troupe has accepted the character, every change is
# asked of its staff and made only when they approve (horatio.merit_requests).
ASKED_OF_HOME = frozenset({"merits", "flaws"})
ASKED_KIND = "merit_flaw"

# Approvals with a purchase (DisciplinePurchase) behind them.
PURCHASE_KINDS = (*HELD_KINDS, ASKED_KIND)

FINISH_CREATION_FIRST = (
    "Build the character in step-by-step creation first; "
    + "experience can be spent once it is finished."
)


def conflict(message: str) -> HTTPException:
    return HTTPException(status.HTTP_409_CONFLICT, message)


def unprocessable(message: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, message)


class Unpriced(HTTPException):
    """The rules give no price for a change: a trait that cannot be bought, say."""

    def __init__(self, message: str) -> None:
        super().__init__(status.HTTP_422_UNPROCESSABLE_CONTENT, message)


@dataclass
class SheetRow:
    trait: CharacterTrait
    definition: TraitDefinition
    category: TraitCategory

    @property
    def key(self) -> TraitKey:
        return (self.category.key, self.definition.name, self.trait.detail)

    def as_rules_trait(self) -> SheetTrait:
        return SheetTrait(
            category=self.category.key,
            name=self.definition.name,
            rating=self.trait.rating,
            free_rating=self.trait.free_rating,
            detail=self.trait.detail,
            granted_rating=self.trait.granted_rating,
            choices=tuple(FreeChoice(**c) for c in self.trait.choices),
        )

    def snapshot(self) -> dict[str, Any]:
        return {
            "category": self.category.key,
            "name": self.definition.name,
            "detail": self.trait.detail,
            "rating": self.trait.rating,
            "free_rating": self.trait.free_rating,
            "note": self.trait.note,
        }


def lock_character(db: Session, character_id: uuid.UUID) -> Character:
    """Lock the character's row for the rest of the transaction, so two purchases
    at once cannot both spend the same XP."""
    character = db.get(Character, character_id, with_for_update=True)
    assert character is not None
    return character


def rules_troupe(character: Character) -> uuid.UUID | None:
    """Whose rules the character plays by: its home troupe's, else the troupe it is
    being built for, else none (the plain rule set)."""
    return character.home_troupe_id or character.building_troupe_id


def rules_for(db: Session, character: Character) -> TroupeRules:
    return read_troupe_rules(db, character.splat, rules_troupe(character))


def rules_sects(db: Session, characters: Sequence[Character]) -> dict[uuid.UUID, str]:
    """Each NPC of a sect its troupe does not take, by its sect: its catalogue has that
    sect's traits beside the troupe's (a Sabbat NPC's Ritae in a Camarilla troupe,
    #1238). A player's character plays by its troupe's sects alone, and a troupe that
    takes every sect has every sect's traits already."""
    troupes = {
        c.id: troupe_id
        for c in characters
        if c.kind == "npc" and (troupe_id := rules_troupe(c)) is not None
    }
    if not troupes:
        return {}
    takes: dict[uuid.UUID, list[str]] = {
        troupe_id: sects
        for troupe_id, sects in db.execute(
            select(Troupe.id, Troupe.allowed_sects).where(Troupe.id.in_(set(troupes.values())))
        )
    }
    found: dict[uuid.UUID, str] = {}
    for character_id, sect in db.execute(
        select(CharacterTrait.character_id, TraitDefinition.name)
        .join(TraitDefinition, CharacterTrait.trait_definition_id == TraitDefinition.id)
        .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
        .where(CharacterTrait.character_id.in_(troupes), TraitCategory.key == "sect")
    ):
        allowed = takes.get(troupes[character_id], [])
        if allowed and sect not in allowed:
            found[character_id] = sect
    return found


def sync_fixed_ratings(db: Session, character: Character) -> None:
    """Hold each fixed-rating merit and flaw at its value under the character's
    rules, after those rules change: a troupe's new price for it, or a new home or
    building troupe. Nothing is refunded or charged; purchases keep what they cost."""
    rules = rules_for(db, character)
    rows = sheet_rows(db, character)
    sheet = [r.as_rules_trait() for r in rows]
    for row in rows:
        value = fixed_rating(rules, sheet, row.category.key, row.definition.name)
        trait = row.trait
        if value is None or not trait.rating or trait.rating == value:
            continue
        trait.rating = value
        trait.free_rating = min(trait.free_rating, value)
        trait.granted_rating = min(trait.granted_rating, value)
        if trait.creation_pick is not None:
            trait.creation_pick = min(trait.creation_pick, value)
    db.flush()
    # A merit or flaw taken in creation costs or gives its new value (horatio.creation_xp).
    from horatio import creation_xp  # imports this module

    creation_xp.sync(db, character)


def held_at(db: Session, character: Character, category: str, name: str) -> int | None:
    """The rating the character holds a merit or flaw at (pricing.fixed_rating)."""
    sheet = [r.as_rules_trait() for r in sheet_rows(db, character)]
    return fixed_rating(rules_for(db, character), sheet, category, name)


def playing_by(db: Session, troupe_id: uuid.UUID) -> list[Character]:
    """Every character playing by the troupe's rules (rules_troupe)."""
    return list(
        db.scalars(
            select(Character).where(
                (Character.home_troupe_id == troupe_id)
                | (Character.home_troupe_id.is_(None) & (Character.building_troupe_id == troupe_id))
            )
        )
    )


def sync_troupe_fixed_ratings(db: Session, troupe_id: uuid.UUID) -> None:
    """`sync_fixed_ratings` for every character playing by the troupe's rules."""
    for character in playing_by(db, troupe_id):
        sync_fixed_ratings(db, character)


SHEET_ROWS_CACHE = "horatio.sheet_rows"


def sheet_rows(db: Session, character: Character) -> list[SheetRow]:
    """The character's traits, in sheet order. Read once until the session changes
    something: one request asks for them dozens of times (a cart, a wizard step),
    and reading them was most of its time. Anything that could change what the
    query finds reads them afresh: changes not yet flushed, a flush, a rollback, a
    commit, a statement that writes, or the rows having been expired."""
    cache: dict[uuid.UUID, list[SheetRow]] = db.info.setdefault(SHEET_ROWS_CACHE, {})
    kept = cache.get(character.id)
    if (
        kept is not None
        and not (db.new or db.dirty or db.deleted)
        and not any(inspect(r.trait).expired_attributes for r in kept)
    ):
        return list(kept)
    # With every other character the request reads ahead for (horatio.request_cache)
    # whose rows aren't kept yet.
    ahead = [
        i for i in db.info.get(request_cache.AHEAD, ()) if i != character.id and i not in cache
    ]
    ids = [character.id, *ahead]
    found: dict[uuid.UUID, list[SheetRow]] = {i: [] for i in ids}
    for t, d, c in db.execute(
        select(CharacterTrait, TraitDefinition, TraitCategory)
        .join(TraitDefinition, CharacterTrait.trait_definition_id == TraitDefinition.id)
        .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
        .where(
            CharacterTrait.character_id.in_(ids)
            if ahead
            else CharacterTrait.character_id == character.id
        )
        .order_by(TraitCategory.position, TraitDefinition.name, CharacterTrait.detail)
    ):
        found[t.character_id].append(SheetRow(t, d, c))
    # Set after reading: the read may have flushed, which empties the cache.
    db.info.setdefault(SHEET_ROWS_CACHE, {}).update(found)
    return list(found[character.id])


@event.listens_for(Session, "after_flush")
@event.listens_for(Session, "after_soft_rollback")
@event.listens_for(Session, "after_commit")
def forget_sheet_rows(session: Session, *_: object) -> None:
    session.info.pop(SHEET_ROWS_CACHE, None)


@event.listens_for(Session, "do_orm_execute")
def forget_sheet_rows_on_write(state: ORMExecuteState) -> None:
    if not state.is_select:
        forget_sheet_rows(state.session)


def memberships(db: Session, character: Character) -> list[TroupeMembership]:
    """The troupes the character is in now."""

    def read(ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, tuple[TroupeMembership, ...]]:
        found: dict[uuid.UUID, list[TroupeMembership]] = {}
        for m in db.scalars(
            select(TroupeMembership)
            .where(TroupeMembership.character_id.in_(ids), TroupeMembership.left_at.is_(None))
            .order_by(TroupeMembership.joined_at, TroupeMembership.id)
        ):
            found.setdefault(m.character_id, []).append(m)
        return {k: tuple(v) for k, v in found.items()}

    return list(request_cache.per_character(db, "memberships", character.id, read, ()))


def membership(db: Session, character: Character, troupe_id: uuid.UUID) -> TroupeMembership | None:
    return next((m for m in memberships(db, character) if m.troupe_id == troupe_id), None)


def approved_snapshot(
    db: Session, character: Character, troupe_id: uuid.UUID | None
) -> list[dict[str, Any]]:
    """The sheet as `troupe_id` last approved it; empty if it never has."""
    found = membership(db, character, troupe_id) if troupe_id else None
    if found is None or found.approved_version_id is None:
        return []
    return db.get_one(SheetVersion, found.approved_version_id).snapshot


def approved_ratings(
    db: Session, character: Character, troupe_id: uuid.UUID | None
) -> dict[TraitKey, int | None]:
    return {
        (t["category"], t["name"], t["detail"]): t["rating"]
        for t in approved_snapshot(db, character, troupe_id)
    }


def accepted_ratings(db: Session, character: Character) -> dict[TraitKey, int]:
    """The lowest each trait can go: its rating when the home troupe accepted the
    character, or a discipline dot the home troupe has approved since, or a free
    change it has approved (horatio.free_changes)."""
    floor: dict[TraitKey, int] = {}
    if character.home_troupe_id is None:
        return floor
    for key, rating in approved_ratings(db, character, character.home_troupe_id).items():
        floor[key] = rating or 0
    found = membership(db, character, character.home_troupe_id)
    accepted_at = (
        db.get_one(SheetVersion, found.approved_version_id).approved_at
        if found is not None and found.approved_version_id is not None
        else None
    )
    query = (
        select(
            TraitCategory.key,
            TraitDefinition.name,
            DisciplinePurchase.detail,
            DisciplinePurchase.to_rating,
            DisciplinePurchase.free_change,
        )
        .join(Approval, DisciplinePurchase.approval_id == Approval.id)
        .join(TraitDefinition, DisciplinePurchase.trait_definition_id == TraitDefinition.id)
        .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
        .where(
            Approval.character_id == character.id,
            Approval.troupe_id == character.home_troupe_id,
            Approval.status == "approved",
        )
    )
    if accepted_at is not None:
        query = query.where(Approval.decided_at >= accepted_at)
    for category, name, detail, rating, lowered in db.execute(query.order_by(Approval.decided_at)):
        key = (category, name, detail)
        # A free change approved (horatio.free_changes) lowers it.
        floor[key] = min(floor.get(key, 0), rating) if lowered else max(floor.get(key, 0), rating)
    # A trait staff gave by exception, like dots they approved.
    for row, exception in held_by_exception(db, character):
        if exception.given_at is not None and (
            accepted_at is None or exception.given_at >= accepted_at
        ):
            floor[row.key] = max(floor.get(row.key, 0), exception.rating)
    return floor


def pending_purchases(
    db: Session, character: Character, kinds: Sequence[str] = PURCHASE_KINDS
) -> list[tuple[Approval, DisciplinePurchase]]:
    """Purchases waiting on the home troupe: dots held on the sheet, and merit and
    flaw changes asked for."""
    rows = db.execute(
        select(Approval, DisciplinePurchase)
        .join(DisciplinePurchase, DisciplinePurchase.approval_id == Approval.id)
        .where(
            Approval.character_id == character.id,
            Approval.status == "pending",
            Approval.kind.in_(kinds),
        )
        .order_by(Approval.id)
    )
    return [(a, d) for a, d in rows]


def pending_disciplines(
    db: Session, character: Character
) -> list[tuple[Approval, DisciplinePurchase]]:
    """Dots on the sheet still waiting on the home troupe."""
    return pending_purchases(db, character, HELD_KINDS)


def xp_balance(db: Session, character: Character) -> int:
    return (
        db.scalar(
            select(func.coalesce(func.sum(XpEntry.amount), 0)).where(
                XpEntry.character_id == character.id
            )
        )
        or 0
    )


def pending_approvals(db: Session, character: Character, kind: str | None = None) -> list[Approval]:
    query = select(Approval).where(
        Approval.character_id == character.id, Approval.status == "pending"
    )
    if kind is not None:
        query = query.where(Approval.kind == kind)
    return list(db.scalars(query.order_by(Approval.id)))


def ensure_unlocked(db: Session, character: Character) -> None:
    if character.status == "retired":
        raise conflict("This character is retired.")
    if pending_approvals(db, character, "home_troupe_change"):
        raise conflict("A home troupe request is waiting. Withdraw it to edit the sheet.")


def find_definition(
    db: Session, character: Character, category_key: str, name: str
) -> tuple[TraitDefinition, TraitCategory]:
    # The rule set's traits, and the house merits and flaws of the troupe whose
    # rules the character plays by (horatio.house_traits): never another troupe's.
    house = rules_troupe(character)
    # A cart's change looks its trait up three times before it writes anything.
    found = request_cache.remembered(
        db,
        ("find_definition", character.splat, house, category_key, name),
        lambda: db.execute(
            select(TraitDefinition, TraitCategory)
            .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
            .join(RuleSet, TraitCategory.rule_set_id == RuleSet.id)
            .where(
                RuleSet.splat == character.splat,
                TraitCategory.key == category_key,
                TraitDefinition.name == name,
                TraitDefinition.troupe_id.is_(None)
                | ((TraitDefinition.troupe_id == house) & TraitDefinition.retired.is_(False)),
            )
            .order_by(TraitDefinition.troupe_id.nulls_first())
        ).first(),
    )
    if found is None:
        raise unprocessable(f"There is no {category_key} trait called {name!r}.")
    return found[0], found[1]


def ensure_named(definition: TraitDefinition, detail: str) -> None:
    """A trait bought once for each of several, such as Retainers (p. 104), is
    named in its detail as each one is added. One held without a name from
    before they were stays as it is."""
    noun = definition.properties.get("instance")
    if noun and not detail.strip():
        raise unprocessable(f"Name each {noun}: each is bought on its own, with its own dots.")


def house_refusal(rules: TroupeRules, category: str, name: str, *, staff: bool) -> str | None:
    """Why a house merit or flaw cannot newly be taken (horatio.house_traits): it is
    archived, or (unless `staff` are putting it on) given by staff only."""
    own = rules.house_trait(category, name)
    if own is None:
        return None
    if own.archived:
        return f"{name} is archived: those who hold it keep it, but no one new takes it."
    if own.availability == "staff" and not staff:
        return f"{name} is given by {own.troupe_name}'s staff only."
    return None


# The most any trait of an NPC goes to. Past its category's highest only warns on an
# NPC (#1411), but a rating still has to end somewhere.
NPC_RATING_MAX = DEFAULT_MAX_RATING


def highest_rating(character: Character, category: TraitCategory) -> int | None:
    """The most a trait in `category` can go to on the character: the category's
    highest for a player's character; for an NPC, whose staff are only warned past
    it (#1411), NPC_RATING_MAX. None for no limit."""
    if category.max_rating is None or character.kind != "npc":
        return category.max_rating
    return max(category.max_rating, NPC_RATING_MAX)


def ensure_offered(db: Session, character: Character, category: str, name: str) -> None:
    """Refuse a new pick of a house merit or flaw the character cannot take. Staff
    building an NPC may take one given by staff only."""
    refused = house_refusal(rules_for(db, character), category, name, staff=character.kind == "npc")
    if refused is not None:
        raise conflict(refused)


def ensure_house_traits_fit(db: Session, character: Character, troupe_id: uuid.UUID | None) -> None:
    """A house merit or flaw belongs to its troupe: refuse to make another troupe
    the one the character plays by while the sheet holds one (horatio.house_traits)."""
    held = [
        r.definition
        for r in sheet_rows(db, character)
        if r.definition.troupe_id is not None and r.definition.troupe_id != troupe_id
    ]
    if not held:
        return
    assert held[0].troupe_id is not None
    owner = db.get_one(Troupe, held[0].troupe_id)
    one = len(held) == 1
    raise conflict(
        ", ".join(f"★ {d.name}" for d in held)
        + f" {'is' if one else 'are'} {owner.name}'s own and cannot go elsewhere; "
        + f"take {'it' if one else 'them'} off first (staff remove one they gave)."
    )


def staff_applied(db: Session, trait: CharacterTrait) -> AppliedHouseTrait | None:
    return db.scalar(
        select(AppliedHouseTrait).where(AppliedHouseTrait.character_trait_id == trait.id)
    )


@dataclass(frozen=True)
class Domitor:
    """What a ghoul's checks know of its linked domitor (horatio.domitors): its clan
    and bloodline, and the rating it holds each discipline at, by full name."""

    clan: str
    powers: Mapping[str, int]


def linked_domitor(db: Session, character: Character) -> Domitor | None:
    """The character's linked domitor as its checks see it; None for a vampire, or a
    ghoul whose domitor is only a name."""
    if character.domitor_id is None:
        return None
    return as_domitor(db, db.get_one(Character, character.domitor_id))


def as_domitor(db: Session, domitor: Character) -> Domitor:
    """A vampire as the checks of a ghoul bound to it see it."""
    rows = sheet_rows(db, domitor)
    return Domitor(
        clan=next((r.definition.name for r in rows if r.category.key == "clan"), ""),
        powers={
            r.as_rules_trait().full_name: r.trait.rating or 0
            for r in rows
            if r.category.key == "disciplines"
        },
    )


def check_context(
    db: Session,
    character: Character,
    sheet: Sequence[SheetTrait],
    priced: Iterable[tuple[str, str, str | None]] | None = None,
    domitor: Domitor | None | Literal["read"] = "read",
) -> Context:
    """What checks know beyond the sheet. `priced` is what the sheet's grants price
    as in-clan, and `domitor` the character's linked domitor, where the caller has
    them already."""
    from horatio import clan_weaknesses  # imports this module

    rules = rules_for(db, character)
    # Paths a merit prices as in-clan (Thaumaturgic Expertise) count as in-clan here.
    if priced is None:
        priced = effects(rules.rule_set.grants, sheet, rules.rule_set).in_clan_priced
    if domitor == "read":
        domitor = linked_domitor(db, character)
    native = frozenset(SPLATS[character.splat].in_clan(rules, sheet))
    return Context(
        accepted=character.home_troupe_id is not None,
        finished=character.creation_completed_at is not None,
        npc=character.kind == "npc",
        in_clan=native | {f"{name}: {detail}" if detail else name for _, name, detail in priced},
        native=native,
        primary=primary_set(character, native),
        kinds=rules.rule_set.kinds,
        tags=rules.rule_set.tags,
        weaknesses=clan_weaknesses.carries(rules.rule_set, sheet),
        domitor_clan=domitor.clan if domitor is not None else None,
        domitor_powers=domitor.powers if domitor is not None else None,
        generation=SPLATS[character.splat].panels.generation,
        points_limits=points_limits(rules, sheet),
    )


def points_limits(rules: TroupeRules, sheet: Sequence[SheetTrait]) -> dict[str, int]:
    """The most points a sheet may hold in each category that has a limit (merits,
    flaws): the creation budget of points where the troupe's rules give one, as the
    wizard has it (horatio.creation.pools_for: the last rule that holds), else the
    category's own limit."""
    limits = {
        key: c.points_limit
        for key, c in rules.rule_set.categories.items()
        if c.points_limit is not None
    }
    for rule in rules.creation_rules():
        if rule.points is None or rule.category not in limits:
            continue
        if rule.when and not matches(rule.when, sheet, SheetTrait(category="", name="")):
            continue
        limits[rule.category] = rule.points
    return limits


def primary_set(character: Character, native: frozenset[str]) -> frozenset[str]:
    """The paths that are primary: the ones the player named, and for each other
    discipline the clan's in-clan path, which is primary until another is named."""
    named = character.primary_paths
    return frozenset(named.values()) | {n for n in native if n.split(": ")[0] not in named}


def path_disciplines(rules: TroupeRules) -> list[str]:
    """Disciplines learned as paths with a primary path the others cannot go
    above, as the troupe's checks say: "Thaumaturgy"."""
    found: list[str] = []
    for check in rules.checks():
        for condition in (check.requires, check.forbids):
            test = (condition or {}).get("above_in_clan")
            if test and test.get("name_prefix"):
                found.append(test["name_prefix"].removesuffix(": ").strip())
    return sorted(set(found))


@dataclass(frozen=True)
class PrimaryPath:
    discipline: str
    # The primary path: the one the player named, else the clan's in-clan one.
    path: str | None
    # Whether that is the clan's in-clan path.
    native: bool
    # The clan's in-clan path of the discipline, if the character holds it.
    default: str | None
    # Where the player names it: the paths held, highest first.
    options: list[str]


def primary_paths(db: Session, character: Character) -> list[PrimaryPath]:
    """For each path discipline the character has paths in, which is primary."""
    rules = rules_for(db, character)
    rows = sheet_rows(db, character)
    sheet = [r.as_rules_trait() for r in rows]
    native = check_context(db, character, sheet).native
    found: list[PrimaryPath] = []
    for discipline in path_disciplines(rules):
        held = sorted(
            (
                t
                for t in sheet
                if t.category == "disciplines" and t.name.startswith(f"{discipline}: ")
            ),
            key=lambda t: (-(t.rating or 0), t.name),
        )
        held = [t for t in held if t.rating]
        if not held:
            continue
        in_clan_path = next((t.name for t in held if t.name in native), None)
        named = character.primary_paths.get(discipline)
        path = named if named in {t.name for t in held} else in_clan_path
        found.append(
            PrimaryPath(
                discipline,
                path,
                native=path is not None and path == in_clan_path,
                default=in_clan_path,
                options=[t.name for t in held],
            )
        )
    return found


def name_primary_path(
    db: Session, user: User, character: Character, discipline: str, path: str | None
) -> None:
    """Name the character's primary path of a discipline; None un-names it, and the
    clan's in-clan path, if any, is primary again. The primary is the first path to
    reach 2 dots, so no other path may be higher than it (MET: VTM p. 187); a clan's
    in-clan path is only the default (p. 172, p. 187)."""
    current = {p.discipline: p for p in primary_paths(db, character)}
    if discipline not in path_disciplines(rules_for(db, character)):
        raise unprocessable(f"{discipline} has no primary path.")
    chosen = current.get(discipline)
    if path is not None:
        if chosen is None or path not in chosen.options:
            raise unprocessable(f"Name a path of {discipline} the character has.")
        rating = {r.definition.name: r.trait.rating or 0 for r in sheet_rows(db, character)}
        higher = next((p for p in chosen.options if rating[p] > rating[path]), None)
        if higher is not None:
            raise conflict(
                f"{higher} is higher; no path can go above the primary path, "
                "so name the highest (p. 187)."
            )
    if chosen is not None and path == chosen.default:
        path = None
    named = {k: v for k, v in character.primary_paths.items() if k != discipline}
    character.primary_paths = {**named, discipline: path} if path else named
    db.flush()
    audit.record(
        db,
        user,
        "sheet.primary_path",
        troupe_id=character.home_troupe_id,
        character_id=character.id,
        discipline=discipline,
        path=path or "none",
    )


def held_by_exception(db: Session, character: Character) -> list[tuple[SheetRow, TraitException]]:
    """The character's traits held by exception, with their exceptions, oldest first."""
    rows = {r.trait.id: r for r in sheet_rows(db, character)}
    exceptions = request_cache.remembered(
        db,
        ("trait_exceptions", character.id),
        lambda: tuple(
            db.scalars(
                select(TraitException)
                .where(TraitException.character_id == character.id)
                .order_by(TraitException.created_at, TraitException.id)
            )
        ),
    )
    return [(rows[e.character_trait_id], e) for e in exceptions if e.character_trait_id in rows]


def excepted_checks(db: Session, character: Character) -> dict[tuple[str, str, str, str], int]:
    """The checks exceptions set aside, as violation keys (check, category, name,
    detail), each with the highest rating it is set aside up to; and those a merit
    sets aside for the power it opened past them (horatio.rules.grants, open_barred),
    at any rating."""
    found: dict[tuple[str, str, str, str], int] = {}
    for row, exception in held_by_exception(db, character):
        for check in exception.checks:
            key = (check["key"], *row.key)
            found[key] = max(found.get(key, 0), exception.rating)
    sheet = [r.as_rules_trait() for r in sheet_rows(db, character)]
    for key, rating in set_aside(rules_for(db, character), sheet).items():
        found[key] = max(found.get(key, 0), rating)
    return found


def sheet_violations(db: Session, character: Character) -> list[Violation]:
    """The checks the character's sheet breaks now, but for those an exception
    sets aside for its trait, at up to the rating it was given at, and those a
    merit sets aside for the power it opened."""
    sheet = [r.as_rules_trait() for r in sheet_rows(db, character)]
    context = check_context(db, character, sheet)
    found = violations(rules_for(db, character).checks(), sheet, context)
    excepted = excepted_checks(db, character)
    found = [v for v in found if (v.subject.rating or 0) > excepted.get(v.key, -1)]
    if any(v.check.buy_off for v in found):
        # A moot flaw whose buy-off is asked of the home troupe is settled while it
        # waits (horatio.moot_flaws).
        asked = buying_off(db, character)
        found = [v for v in found if not (v.check.buy_off and v.key[1:] in asked)]
    return found


def buying_off(db: Session, character: Character) -> set[TraitKey]:
    """The merits and flaws whose removal is asked of the home troupe, waiting."""
    found: set[TraitKey] = set()
    for _, purchase in pending_purchases(db, character, (ASKED_KIND,)):
        if purchase.to_rating == 0:
            definition = db.get(TraitDefinition, purchase.trait_definition_id)
            category = db.get(TraitCategory, definition.category_id) if definition else None
            if definition is not None and category is not None:
                found.add((category.key, definition.name, purchase.detail))
    return found


def blocking(violation: Violation, character: Character) -> bool:
    """Whether a broken check stops a change: refuse checks always; complete
    checks once the character's creation is finished."""
    strength = violation.check.strength
    return strength == "refuse" or (
        strength == "complete" and character.creation_completed_at is not None
    )


def not_offered(violation: Violation, character: Character) -> bool:
    """Whether a broken check keeps a trait out of what the character is offered: one
    that stops the change (`blocking`), and, while a player's character is built,
    another sect's merit or flaw (#765). A sect's check is only needed to finish
    creation, so a change of sect is not refused over the merits held; but the
    wizard does not offer what its sect leaves out, as it does not offer another
    clan's merit. A troupe that softens the check, or switches it off, has them
    offered again; staff building an NPC are offered them all."""
    check = violation.check
    return blocking(violation, character) or (
        check.key.startswith(SECT_KEY)
        and check.strength == "complete"
        and character.creation_completed_at is None
        and character.kind != "npc"
    )


# Stands in for the detail a player will give, when asking whether a trait can be taken.
FIELD_TO_BE_CHOSEN = "(to be chosen)"


@dataclass(frozen=True)
class Refusal:
    """Why a trait cannot be taken, and the traits held elsewhere on the sheet that
    the refusing check looks at, as (category, name): Archaic's Computer on Skills,
    or the clan a clan merit is not for. `general` is the message without the trait,
    the same for every trait refused alike, to count them by."""

    message: str
    general: str
    because: tuple[tuple[str, str], ...] = ()


def unavailable(
    db: Session,
    character: Character,
    category_key: str,
    as_if: str = "sheet",
    picks: Sequence[str] = (),
) -> dict[str, str]:
    """For each trait in a category the character does not hold, why it cannot be
    taken (`refusals`, by message alone)."""
    found = refusals(db, character, category_key, as_if, picks)
    return {name: refusal.message for name, refusal in found.items()}


def refusals(
    db: Session,
    character: Character,
    category_key: str,
    as_if: str = "sheet",
    picks: Sequence[str] = (),
    planned: Sequence[SheetTrait] | None = None,
    at: int | None = None,
) -> dict[str, Refusal]:
    """For each trait in a category the character does not hold, why a check would
    refuse it, or the troupe's costs say it cannot be bought, if either would. A
    merit or flaw is tried at its point value, a ritual at its level, anything else
    at 1 dot.

    `as_if` "picks" first puts `picks` in place of the category's creation picks (the
    wizard's ticks before they are saved); "empty" first takes everything in the
    category away, leaving what no choice there could make allowed. Neither looks
    at costs, as creation picks are free. `planned` is the sheet to judge in place
    of the saved one: as a cart's changes would leave it.

    With `at`, each trait of a rated category is tried at that rating, those held too
    (in place of what they are now): where a pick of that many dots clashes, such as
    Generation 3 for a Thin Blooded vampire."""
    rules = rules_for(db, character)
    rule_set = rules.rule_set
    rows = sheet_rows(db, character)
    sheet = [r.as_rules_trait() for r in rows] if planned is None else list(planned)
    if as_if == "empty":
        sheet = [t for t in sheet if t.category != category_key]
    elif as_if == "picks":
        picked = {
            r.definition.name
            for r in rows
            if r.category.key == category_key and r.trait.creation_pick is not None
        }
        sheet = [t for t in sheet if not (t.category == category_key and t.name in picked)]
        held_now = {t.name for t in sheet if t.category == category_key}
        sheet += [
            SheetTrait(
                category=category_key,
                name=name,
                rating=fixed_rating(rules, sheet, category_key, name) or 1,
                free_rating=0,
            )
            for name in dict.fromkeys(picks)
            if (category_key, name) in rule_set.traits and name not in held_now
        ]
    held = {t.name for t in sheet if t.category == category_key}
    checks = rules.checks()
    domitor = linked_domitor(db, character)
    context = check_context(db, character, sheet, domitor=domitor)
    # Trying a trait no grant gives from or looks at leaves the grants as they are,
    # so their answer for the sheet serves every such trial (grants are slow to redo).
    grants = rule_set.grants
    priced = effects(grants, sheet, rule_set).in_clan_priced
    moves_grants = {(g.source["category"], g.source["name"]) for g in grants} | {
        key for g in grants for key in traits_in(g.when)
    }
    before = {v.key for v in violations(checks, sheet, context)}
    # Nor can a trial break a check that neither is about the category nor looks at
    # it, unless it changes what is in-clan; so only these need trying again.
    touching = [
        c
        for c in checks
        if c.category == category_key or any(key[0] == category_key for key in c.looks_at)
    ]
    rated = rule_set.categories[category_key].rated
    # Where the trial only adds a trait, only the checks about it, or that look at
    # it or its whole category, can change; each by its place in `touching`, so
    # they are tried in the same order.
    about_any = [i for i, c in enumerate(touching) if c.name is None]
    about_named: dict[str, list[int]] = {}
    looking: dict[tuple[str, str | None], list[int]] = {}
    for i, check in enumerate(touching):
        if check.name is not None:
            about_named.setdefault(check.name, []).append(i)
        for key in check.looks_at:
            looking.setdefault(key, []).append(i)
    reasons: dict[str, Refusal] = {}

    def because(violation: Violation, name: str) -> tuple[tuple[str, str], ...]:
        looks = violation.check.looks_at
        subject = violation.subject
        found = [
            (t.category, t.full_name)
            for t in sheet
            if t.category != category_key
            and t.rating != 0
            and ((t.category, t.name) in looks or (t.category, None) in looks)
        ]
        # The trait the check is about, held elsewhere, bars this one too (Archaic bars
        # Computer): it is the cause, though the check does not look at it.
        if subject.name != name and any(
            t.category == subject.category and t.name == subject.name and t.category != category_key
            for t in sheet
        ):
            found.append((subject.category, subject.full_name))
        # Another sect's merit is refused for the sect the character is in, which the
        # check does not name (it names the sects the merit is for).
        if violation.check.key.startswith(SECT_KEY):
            found += [
                (t.category, t.full_name)
                for t in sheet
                if t.category == "sect" and t.category != category_key and t.rating != 0
            ]
        return tuple(dict.fromkeys(found))

    staff = character.kind == "npc"
    # A merit that opens a power past a check (Hard as Steel) sets the check aside for it.
    opens = bool(openers(rule_set, sheet))
    for category, name in rule_set.traits:
        # One held is not tried again, unless it may be taken again for another
        # particular (Thaumaturgic Expertise for another path, issue #1434).
        repeats = bool(rule_set.trait_properties(category, name).get("repeatable"))
        if category != category_key or (name in held and at is None and not repeats):
            continue
        refused_here = house_refusal(rules, category, name, staff=staff)
        if refused_here is not None:
            reasons[name] = Refusal(refused_here, without_name(refused_here, name))
            continue
        trying = touching
        if rated:
            places = {
                *about_any,
                *about_named.get(name, ()),
                *looking.get((category, name), ()),
                *looking.get((category, None), ()),
            }
            trying = [touching[i] for i in sorted(places)]
        rating = (at or fixed_rating(rules, sheet, category, name) or 1) if rated else None
        # The detail is chosen when the trait is added, so a trait refused only for
        # lacking one (Performance needs a field, p. 92) is tried again with one.
        new: list[Violation] = []
        bare: list[Violation] = []
        for detail in ("", FIELD_TO_BE_CHOSEN):
            candidate = SheetTrait(
                category=category, name=name, detail=detail, rating=rating, free_rating=0
            )
            trial = [
                t
                for t in sheet
                if (rated or t.category != category)
                and not (at is not None and t.category == category and t.name == name)
            ] + [candidate]
            trial_priced = priced
            if {(category, name), (category, None)} & moves_grants:
                # Tried holding what its grants give, as the cart would leave it: a
                # house merit's free Resources meet its own "needs Resources 1" (#1032).
                given = effects(grants, trial, rule_set)
                trial = [t for _, t in granted(rules, trial, given).values()]
                trial_priced = given.in_clan_priced
            trial_context = check_context(db, character, trial, trial_priced, domitor)
            same_clan = (
                trial_context.in_clan,
                trial_context.native,
                trial_context.weaknesses,
            ) == (context.in_clan, context.native, context.weaknesses)
            new = [
                v
                for v in violations(trying if same_clan else checks, trial, trial_context)
                if not_offered(v, character) and v.key not in before
            ]
            if new and opens:
                aside = set_aside(rules, trial, candidate)
                new = [v for v in new if v.key not in aside]
            if not new:
                break
            if not detail:
                bare = new
        # Refused with a detail too: said of the trait as named, not of "(to be chosen)".
        if new:
            again = {(n.check.key, n.subject.category, n.subject.name) for n in new}
            new = [
                v for v in bare if (v.check.key, v.subject.category, v.subject.name) in again
            ] or new
        if new:
            # The trait's own problem first: "Talisman is already…" when trying Spellslinger.
            own = [v for v in new if v.subject.name == name]
            first = (own or new)[0]
            # Every holder is named, not only the first check's: a Thin Blooded flaw for a
            # Brujah is refused for the Generation and for the clan.
            holders = dict.fromkeys(h for v in new for h in because(v, name))
            # One about another trait keeps its name, or "This" would be the wrong one.
            general = first.general if first.subject.name == name else first.message
            reasons[name] = Refusal(first.message, general, tuple(holders))
        elif as_if == "sheet" and rating is not None and at is None:
            refused = not_for_sale(rules, sheet, category, name, rating)
            if refused is not None:
                reasons[name] = Refusal(refused, refused)
    return reasons


def making_room(db: Session, character: Character, category_key: str, name: str) -> list[str]:
    """The traits chosen in a category that `name` could take the place of, where the
    rules refuse it as things stand (a Caitiff's fourth in-clan discipline, a second
    from Vestiges of Greatness' list). A swap makes room if the sheet with `name` in
    place of the other breaks no check, that stops a change, the sheet does not break
    now: as a cart swapping them is judged at the end. Every swap is tried on the
    sheet as read, in one go and saving nothing, where a cart for each would make
    dozens of queries apiece (#386). The swap is judged in full again when made."""
    rules = rules_for(db, character)
    if house_refusal(rules, category_key, name, staff=character.kind == "npc") is not None:
        return []
    rows = sheet_rows(db, character)
    sheet = [r.as_rules_trait() for r in rows]
    if any(t.category == category_key and t.name == name for t in sheet):
        return []
    # Those chosen, not those another trait gives (isGiven in the wizard's inClan.ts).
    chosen = [
        r.definition.name
        for r in rows
        if r.category.key == category_key and r.trait.granted_rating < (r.trait.rating or 0)
    ]
    checks = rules.checks()
    domitor = linked_domitor(db, character)
    excepted = excepted_checks(db, character)

    def broken(traits: list[SheetTrait]) -> list[Violation]:
        context = check_context(db, character, traits, domitor=domitor)
        return [
            v
            for v in violations(checks, traits, context)
            if (v.subject.rating or 0) > excepted.get(v.key, -1)
        ]

    before = {v.key for v in broken(sheet)}
    candidate = SheetTrait(category=category_key, name=name, rating=1, free_rating=0)
    room: list[str] = []
    for out in dict.fromkeys(chosen):
        trial = [t for t in sheet if not (t.category == category_key and t.name == out)]
        new = [v for v in broken([*trial, candidate]) if v.key not in before]
        if not any(blocking(v, character) for v in new):
            room.append(out)
    return room


def opened_here(
    db: Session,
    character: Character,
    category_key: str,
    planned: Sequence[SheetTrait] | None = None,
) -> dict[str, str]:
    """For each trait in a category the character does not hold that a merit would
    open past a check (horatio.rules.grants, open_barred), what it costs and why:
    "Hard as Steel: 20 XP". `planned` is the sheet to judge in place of the saved one."""
    rules = rules_for(db, character)
    sheet = [r.as_rules_trait() for r in sheet_rows(db, character)] if planned is None else planned
    if not openers(rules.rule_set, sheet):
        return {}
    held = {t.name for t in sheet if t.category == category_key and t.rating}
    found: dict[str, str] = {}
    for category, name in rules.rule_set.traits:
        if category != category_key or name in held:
            continue
        power = opening(rules, sheet, SheetTrait(category=category, name=name, rating=1))
        if power is not None:
            found[name] = power.because
    return found


def not_for_sale(
    rules: TroupeRules, sheet: Sequence[SheetTrait], category: str, name: str, rating: int
) -> str | None:
    """Why the troupe's costs say the character cannot buy this trait, if they do:
    a Luminary Discipline out-of-clan, say. Read from the rules that would let it
    be bought, where there is just one."""
    try:
        trait_cost(rules, sheet, SheetTrait(category=category, name=name, rating=rating))
    except NotAllowed:
        pass
    except PricingError:
        return None
    else:
        return None
    category_name = rules.rule_set.categories[category].name
    allowing = [
        r
        for r in [*rules.house_rules, *rules.rule_set.cost_rules]
        if r.category == category and r.trait in (None, name) and r.scheme != "not_allowed"
    ]
    words = (
        describe_condition(allowing[0].condition, SPLATS[rules.splat].fact_words)
        if len(allowing) == 1
        else None
    )
    if words:
        return f"{category_name} can be bought only {words}."
    return f"{category_name} cannot be bought by this character."


def sheet_effects(db: Session, character: Character) -> Effects:
    """What the sheet's grants do. A grant's condition sees the status the character
    holds (horatio.sect_status) as if on the sheet: Prestigious Sire gives nothing
    while it holds Disgraced."""
    rule_set = rules_for(db, character).rule_set
    sheet = [r.as_rules_trait() for r in sheet_rows(db, character)]
    return effects(rule_set.grants, sheet + held_status(db, character, rule_set, sheet), rule_set)


def choices_to_make(db: Session, character: Character) -> list[SheetTrait]:
    """The traits held whose own grant needs a choice the detail does not make:
    Thaumaturgic Expertise held with no path. A player makes the choice as the trait
    is taken; an NPC's staff can leave it till later (or an import can leave it out)."""
    seen: set[tuple[str, str, str]] = set()
    found: list[SheetTrait] = []
    for trait, _ in sheet_effects(db, character).unchosen:
        key = (trait.category, trait.name, trait.detail)
        if key not in seen and (trait.rating is None or trait.rating > 0):
            seen.add(key)
            found.append(trait)
    return found


def held_status(
    db: Session, character: Character, rule_set: RuleSetData, sheet: Sequence[SheetTrait]
) -> list[SheetTrait]:
    """The held status the rule set's grant conditions name, as sheet traits."""
    named = {
        name
        for g in rule_set.grants
        for category, name in traits_in(g.when)
        if category == STATUS_CATEGORY and name
    }
    on_sheet = {t.name for t in sheet if t.category == STATUS_CATEGORY and t.rating}
    wanted = named - on_sheet
    if not wanted:
        return []

    # Every status it holds, kept for the request: asked for at each check of a cart.
    def read(ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, tuple[str, ...]]:
        found: dict[uuid.UUID, list[str]] = {}
        for character_id, name in db.execute(
            select(HeldStatus.character_id, HeldStatus.name)
            .where(HeldStatus.character_id.in_(ids))
            .distinct()
            .order_by(HeldStatus.name)
        ):
            found.setdefault(character_id, []).append(name)
        return {k: tuple(v) for k, v in found.items()}

    held = request_cache.per_character(db, "held_status", character.id, read, ())
    return [
        SheetTrait(category=STATUS_CATEGORY, name=name, rating=1) for name in held if name in wanted
    ]


def convert(
    db: Session,
    character: Character,
    rules: TroupeRules,
    found: Effects,
    before: Mapping[tuple[str, str], str] | None = None,
) -> bool:
    """Bring conversions into line: a held Path merit turns Humanity into that
    Path, keeping its dots; without the merit the Path turns back into Humanity.
    Given what the grants wanted `before` a change (to an NPC, whose staff can
    choose its Path directly), only a conversion the change altered is made, and
    losing a merit turns back only the Path that merit gave. Says whether it
    converted anything."""
    targets: dict[tuple[str, str], set[str]] = {}
    for g in rules.rule_set.grants:
        if g.kind == "convert" and g.convert_from:
            possible = targets.setdefault(
                (g.convert_from["category"], g.convert_from["name"]), set()
            )
            possible.update(choices(g, rules.rule_set) or [g.target["name"]])
    changed = False
    rows = sheet_rows(db, character)
    for (category, origin), possible in targets.items():
        wanted = found.converts.get((category, origin), origin)
        current = next(
            (
                r
                for r in rows
                if r.category.key == category and r.definition.name in possible | {origin}
            ),
            None,
        )
        if current is None or current.definition.name == wanted:
            continue
        if before is not None:
            was = before.get((category, origin), origin)
            if wanted == was or (wanted == origin and current.definition.name != was):
                continue
        was = current.definition.name
        definition, _ = find_definition(db, character, category, wanted)
        current.trait.trait_definition_id = definition.id
        if character.kind == "pc" and character.creation_completed_at is None:
            restart_path(rules, current.trait, category, origin, was, wanted)
        changed = True
    db.flush()
    return changed


def path_start(rules: TroupeRules, category: str, origin: str) -> tuple[int, int] | None:
    """A character who takes a Path merit while being built starts on the Path lower
    than on `origin` (Humanity, 5): as (the Path's start, the origin's), or None if
    the rules say nothing of it (core p. 306)."""
    lower = rules.rule_set.trait_properties(category, origin).get("path_start")
    start = next(
        (s.rating for s in rules.starting_traits() if (s.category, s.name) == (category, origin)),
        None,
    )
    return None if lower is None or start is None else (lower, start)


def restart_path(
    rules: TroupeRules,
    trait: CharacterTrait,
    category: str,
    origin: str,
    was: str,
    now: str,
) -> None:
    """Taking a Path merit during creation lowers Morality's starting dots to the Path's
    start (4 instead of 5), and dropping it puts them back. Dots bought on top, or a
    Morality that was already moved, are left as they are."""
    starts = path_start(rules, category, origin)
    if starts is None or (was != origin) == (now != origin):
        return
    lower, usual = starts
    before, after = (usual, lower) if was == origin else (lower, usual)
    if trait.rating == before and trait.free_rating == before:
        trait.rating = trait.free_rating = after


# How many times granted traits may grant others in turn (Web of Knives gives
# the Path of Blood merit, which converts Humanity).
GRANT_DEPTH = 4


@dataclass(frozen=True)
class Regranted:
    """A trait held under the grants the sheet now holds (regrant)."""

    rating: int
    free_rating: int
    granted_rating: int
    # Dots bought that the free range now reaches, so are refunded.
    made_free: int


def regrant(
    rating: int, free_rating: int, granted_was: int, added: int, free_up_to: int
) -> Regranted:
    """A trait's dots once its grants give `added` dots and make it free up to
    `free_up_to`, where they gave `granted_was` before. Free dots are a trait's
    first, and the dots bought sit above them: those the free range now reaches
    are made free, and the rest stay bought, so a dot bought above what a grant
    gives (Resources 5 over Ventrue Royalty's 4) is kept (#575)."""
    base_free = free_rating - granted_was
    granted = added + max(0, free_up_to - base_free)
    made_free = max(0, min(rating, free_up_to) - free_rating)
    return Regranted(
        rating=max(0, rating - granted_was + granted - made_free),
        free_rating=max(0, base_free + granted),
        granted_rating=granted,
        made_free=made_free,
    )


def granted(
    rules: TroupeRules, sheet: Sequence[SheetTrait], found: Effects
) -> dict[tuple[str, str, str], tuple[int, SheetTrait]]:
    """Each trait as apply_grants would hold it under these grants, with how many
    dots bought there the grants would make free (and refund)."""
    held: dict[tuple[str, str, str], tuple[int, SheetTrait]] = {
        (t.category, t.name, t.detail): (0, t) for t in sheet
    }
    keys = (
        set(found.added)
        | set(found.free_up_to)
        | {k for k, (_, t) in held.items() if t.granted_rating}
    )
    for key in keys:
        trait = held[key][1] if key in held else SheetTrait(key[0], key[1], 0, 0, key[2])
        free_up_to = found.free_up_to.get(key, 0)
        # A merit is given whole, at its value.
        whole = fixed_rating(rules, sheet, key[0], key[1]) if free_up_to else None
        free_up_to = whole if whole is not None else free_up_to
        now = regrant(
            trait.rating or 0,
            trait.free_rating,
            trait.granted_rating,
            found.added.get(key, 0),
            free_up_to,
        )
        held[key] = (
            now.made_free,
            replace(
                trait,
                rating=now.rating,
                free_rating=now.free_rating,
                granted_rating=now.granted_rating,
            ),
        )
    return held


def apply_grants(
    db: Session,
    user: User,
    character: Character,
    converts_before: Mapping[tuple[str, str], str] | None = None,
) -> None:
    """Bring every granted trait into line with the grants the sheet now holds:
    add what new grants give, take back what lost grants gave (nothing refunded,
    MET: VTM p. 236), and refund dots a `free_up_to` grant now makes free. A
    merit or flaw is given whole, at its value. A granted trait can grant others,
    so this goes round until nothing changes."""
    for _ in range(GRANT_DEPTH):
        if not grant_once(db, user, character, converts_before):
            return


def grant_once(
    db: Session,
    user: User,
    character: Character,
    converts_before: Mapping[tuple[str, str], str] | None,
) -> bool:
    """One round of apply_grants. Says whether it changed anything."""
    rules = rules_for(db, character)
    changed = convert(db, character, rules, sheet_effects(db, character), converts_before)
    found = sheet_effects(db, character)
    sheet = [r.as_rules_trait() for r in sheet_rows(db, character)]
    for key in list(found.free_up_to):
        # A merit is held at its value, so giving it means giving all of it.
        whole = fixed_rating(rules, sheet, key[0], key[1])
        if whole is not None:
            found.free_up_to[key] = whole
    wanted: dict[TraitKey, tuple[int, int]] = {
        key: (amount, 0) for key, amount in found.added.items()
    }
    for key, amount in found.free_up_to.items():
        wanted[key] = (wanted.get(key, (0, 0))[0], amount)
    rows = {r.key: r for r in sheet_rows(db, character)}
    for key in set(wanted) | {k for k, r in rows.items() if r.trait.granted_rating}:
        added, free_up_to = wanted.get(key, (0, 0))
        row = rows.get(key)
        if row is None:
            if added <= 0 and free_up_to <= 0:
                continue
            definition, _ = find_definition(db, character, key[0], key[1])
            trait = CharacterTrait(
                character_id=character.id,
                trait_definition_id=definition.id,
                detail=key[2],
                rating=0,
                free_rating=0,
                granted_rating=0,
            )
            db.add(trait)
        else:
            trait = row.trait
        now = regrant(trait.rating or 0, trait.free_rating, trait.granted_rating, added, free_up_to)
        # Dots the player bought inside the newly free range are refunded.
        bought = now.made_free
        if bought:
            free = trait.free_rating
            refund = trait_cost(
                rules, [], SheetTrait(key[0], key[1], free + bought, free, key[2])
            ).cost
            definition, _ = find_definition(db, character, key[0], key[1])
            # An NPC's dots are set straight, never bought: nothing to refund.
            if refund and character.kind == "pc":
                db.add(
                    XpEntry(
                        character_id=character.id,
                        kind="purchase",
                        amount=refund,
                        reason=f"{key[1]}: dots now free ({', '.join(found.sources.get(key, []))})",
                        entered_by=user.id,
                        trait_definition_id=definition.id,
                        detail=key[2] or None,
                        from_rating=free + bought,
                        to_rating=free,
                        cost_basis={"grant": found.sources.get(key, [])},
                    )
                )
        if now.granted_rating == trait.granted_rating and not bought:
            continue
        changed = True
        trait.rating = now.rating
        trait.free_rating = now.free_rating
        trait.granted_rating = now.granted_rating
        if trait.rating == 0 and trait.free_rating == 0 and trait.creation_pick is None:
            db.delete(trait)
    db.flush()
    return changed


def held_beyond_limit(db: Session, character: Character) -> dict[str, int]:
    """Categories where the character holds more (ungranted) traits than allowed."""
    over: dict[str, int] = {}
    for row in sheet_rows(db, character):
        limit = row.category.max_held
        if limit is None or not row.trait.rating or row.trait.granted_rating >= row.trait.rating:
            continue
        over[row.category.key] = over.get(row.category.key, 0) + 1
    return {
        key: count
        for key, count in over.items()
        if count > (rules_for(db, character).rule_set.categories[key].max_held or 0)
    }


def hold_for_review(
    db: Session,
    user: User,
    character: Character,
    violation: Violation,
    ratings_before: Mapping[TraitKey, int],
    xp_before: set[uuid.UUID],
) -> bool:
    """A change that breaks a review check goes ahead but waits on the home troupe,
    like a discipline dot: declining takes the dots back and refunds the XP.
    Whether it now waits: not for a trait lowered, or already waiting."""
    subject = violation.subject
    key = (subject.category, subject.name, subject.detail)
    before, after = ratings_before.get(key, 0), subject.rating or 0
    definition, _ = find_definition(db, character, subject.category, subject.name)
    if after <= before or any(
        d.trait_definition_id == definition.id and d.detail == subject.detail
        for _, d in pending_disciplines(db, character)
    ):
        return False
    spent = -sum(
        db.scalars(
            select(XpEntry.amount).where(
                XpEntry.character_id == character.id,
                XpEntry.trait_definition_id == definition.id,
                XpEntry.id.not_in(xp_before) if xp_before else true(),
            )
        )
    )
    assert character.home_troupe_id is not None
    approval = Approval(
        character_id=character.id,
        troupe_id=character.home_troupe_id,
        kind="review",
        requested_by=user.id,
        player_note=violation.message,
    )
    db.add(approval)
    db.flush()
    db.add(
        DisciplinePurchase(
            approval_id=approval.id,
            trait_definition_id=definition.id,
            detail=subject.detail,
            from_rating=before,
            to_rating=after,
            cost=spent,
        )
    )
    db.flush()
    audit.record(
        db,
        user,
        "approval.request",
        troupe_id=approval.troupe_id,
        character_id=character.id,
        approval_id=approval.id,
        kind="review",
        name=subject.name,
        rating=after,
    )
    notifications.approval_waiting(db, approval)
    return True


def hold_free_change(
    db: Session,
    user: User,
    character: Character,
    definition: TraitDefinition,
    detail: str,
    before: int,
    after: int,
    cost: int,
) -> None:
    """A trait lowered below the accepted sheet in the character's free changes
    (horatio.free_changes) is refunded at once, and waits on the home troupe like a
    change held for review: declining puts the dots back and takes the XP back."""
    assert character.home_troupe_id is not None
    approval = Approval(
        character_id=character.id,
        troupe_id=character.home_troupe_id,
        kind="review",
        requested_by=user.id,
        player_note=free_changes.REVIEW_NOTE,
    )
    db.add(approval)
    db.flush()
    db.add(
        DisciplinePurchase(
            approval_id=approval.id,
            trait_definition_id=definition.id,
            detail=detail,
            from_rating=before,
            to_rating=after,
            cost=cost,
            free_change=True,
        )
    )
    db.flush()
    name = f"{definition.name}: {detail}" if detail else definition.name
    audit.record(
        db,
        user,
        "sheet.free_change",
        troupe_id=approval.troupe_id,
        character_id=character.id,
        name=name,
        from_rating=before,
        to_rating=after,
        refund=-cost,
    )
    audit.record(
        db,
        user,
        "approval.request",
        troupe_id=approval.troupe_id,
        character_id=character.id,
        approval_id=approval.id,
        kind="review",
        name=definition.name,
        rating=after,
    )
    notifications.approval_waiting(db, approval)


def selects(selector: Mapping[str, str], category: str, name: str) -> bool:
    """Whether a `creation_only` entry in the rules data is about this trait."""
    return (
        selector["category"] == category
        and (not selector.get("name") or selector["name"] == name)
        and name.startswith(selector.get("name_prefix", ""))
    )


def locks_at(
    rule_set: RuleSetData, category: str, name: str
) -> Literal["finished", "accepted"] | None:
    """When a trait chosen at creation only stops changing: once creation is
    "finished", or, for one marked `until = "accepted"`, once a first home troupe
    has "accepted" the character. None for any other trait."""
    found = [s for s in rule_set.creation_only if selects(s, category, name)]
    if not found:
        return None
    return "accepted" if all(s.get("until") == "accepted" for s in found) else "finished"


def fixed_once_accepted(name: str) -> str:
    return f"{name} can't change once a home troupe has accepted the character."


# When a trait chosen at creation only stops changing (`locks_at`).
Lock = Literal["finished", "accepted"]


def lock_message(lock: Lock, name: str) -> str:
    """Why a change to a locked trait is refused."""
    if lock == "accepted":
        return fixed_once_accepted(name)
    return f"{name} can only be chosen during character creation."


def lock_holds(locked: Lock | None, *, finished: bool, accepted: bool) -> Lock | None:
    """The lock that holds a trait now, if any: its creation is finished, or a home
    troupe has accepted the character."""
    if locked == "accepted" and accepted:
        return "accepted"
    if locked == "finished" and finished:
        return "finished"
    return None


def lock_on(db: Session, character: Character, key: TraitKey) -> Lock | None:
    """The lock that holds this trait of the character now, if any."""
    locked = locks_at(rules_for(db, character).rule_set, key[0], key[1])
    if locked is None:
        return None
    return lock_holds(
        locked,
        finished=character.creation_completed_at is not None,
        accepted=ever_accepted(db, character),
    )


def ever_accepted(db: Session, character: Character) -> bool:
    """Whether a home troupe has ever accepted the character: it has entered play.
    Leaving that troupe, or moving to another, changes nothing."""
    if character.home_troupe_id is not None:
        return True
    found = select(SheetVersion.id).where(SheetVersion.character_id == character.id).limit(1)
    return db.scalar(found) is not None


def open_until_accepted(db: Session, character: Character, category: str, name: str) -> bool:
    """A trait chosen at creation only, but open until acceptance, that the player
    can still change with XP: creation is finished and no troupe has accepted the
    character yet (MET: VTM p. 99, Generation)."""
    return (
        character.kind == "pc"
        and character.creation_completed_at is not None
        and locks_at(rules_for(db, character).rule_set, category, name) == "accepted"
        and not ever_accepted(db, character)
    )


def creation_only_traits(db: Session, character: Character) -> dict[TraitKey, int | None]:
    """The character's traits that are chosen at creation only, with their ratings."""
    selectors = rules_for(db, character).rule_set.creation_only
    return {
        r.key: r.trait.rating
        for r in sheet_rows(db, character)
        if any(selects(s, r.category.key, r.definition.name) for s in selectors)
    }


@dataclass(frozen=True)
class SheetState:
    """What a sheet breaks and holds, to judge changes to it against."""

    broken: set[tuple[str, str, str, str]]
    over: dict[str, int]
    fixed: dict[TraitKey, int | None]
    ratings: dict[TraitKey, int]
    xp: set[uuid.UUID]
    # Traits whose grant needs a choice their detail does not make.
    unchosen: set[tuple[str, str, str, str]]


def unchosen_keys(db: Session, character: Character) -> set[tuple[str, str, str, str]]:
    return {(t.category, t.name, t.detail, g.key) for t, g in sheet_effects(db, character).unchosen}


def sheet_state(db: Session, character: Character) -> SheetState:
    return SheetState(
        broken={v.key for v in sheet_violations(db, character)},
        over=held_beyond_limit(db, character),
        fixed=creation_only_traits(db, character),
        ratings={r.key: r.trait.rating or 0 for r in sheet_rows(db, character)},
        xp=set(db.scalars(select(XpEntry.id).where(XpEntry.character_id == character.id))),
        unchosen=unchosen_keys(db, character),
    )


@dataclass(frozen=True)
class Problem:
    """Why a sheet is refused or held for review, and what on it that is about:
    a trait, or (with no name) a category holding too many."""

    message: str
    category: str
    name: str | None = None
    detail: str = ""
    # The traits the broken check looks at, as (category, name), with no name
    # for a whole category: a technique's disciplines.
    looks_at: frozenset[tuple[str, str | None]] = frozenset()
    # An exception for its trait could set it aside: a check, or a lock on a trait
    # chosen at creation only. Not a category holding too many, nor a choice a
    # grant still needs.
    excusable: bool = True


def problem(violation: Violation) -> Problem:
    subject = violation.subject
    return Problem(
        violation.message,
        subject.category,
        subject.name,
        subject.detail,
        violation.check.looks_at,
    )


@dataclass(frozen=True)
class Judgement:
    """What a change to a sheet newly breaks (`broken_since`)."""

    # The problems that refuse it.
    refused: list[Problem] = field(default_factory=list[Problem])
    # The review checks it now waits on.
    reviewed: list[Problem] = field(default_factory=list[Problem])
    # The checks it breaks on traits asked or given by exception, by trait: set
    # aside rather than refusing or waiting.
    excepted: dict[TraitKey, list[Violation]] = field(
        default_factory=dict[TraitKey, list[Violation]]
    )
    # The locks on traits chosen at creation only that it changes, on traits asked
    # or given by exception, by trait: set aside rather than refusing.
    unlocked: dict[TraitKey, Lock] = field(default_factory=dict[TraitKey, Lock])


def broken_since(
    db: Session,
    user: User | None,
    character: Character,
    before: SheetState,
    *,
    checks: bool = True,
    creation_only: bool = True,
    excepting: Iterable[TraitKey] = (),
) -> Judgement:
    """What a player's character's sheet breaks now that it did not `before`: the
    problems that refuse the change, and the review checks it now waits on, each
    raised as an approval if nothing else in the checks refuses it. `checks` judges
    the rule set's checks, how many traits a category holds, and grants left
    unchosen; `creation_only` judges traits only chosen during creation. A check a
    trait in `excepting` breaks, that would refuse or wait, is set aside for an
    exception instead, as is a lock on it as a trait chosen at creation only."""
    db.expire_all()
    now_broken = (
        [
            v
            for v in sheet_violations(db, character)
            if v.key not in before.broken or raised_banned(v, before)
        ]
        if checks
        else []
    )
    asked = set(excepting)
    excepted: dict[TraitKey, list[Violation]] = {}
    unlocked: dict[TraitKey, Lock] = {}
    for violation in now_broken:
        subject = violation.subject
        key = (subject.category, subject.name, subject.detail)
        waits = violation.check.strength == "review"
        if key in asked and (blocking(violation, character) or waits):
            excepted.setdefault(key, []).append(violation)
    set_aside = {v.key for found in excepted.values() for v in found}
    now_broken = [v for v in now_broken if v.key not in set_aside]
    refused = [problem(v) for v in now_broken if blocking(v, character)]
    reviewed: list[Problem] = []
    if user is not None and character.home_troupe_id is not None and not refused:
        for violation in now_broken:
            if violation.check.strength == "review" and hold_for_review(
                db, user, character, violation, before.ratings, before.xp
            ):
                reviewed.append(problem(violation))
    rule_set = rules_for(db, character).rule_set
    if checks:
        for key, count in held_beyond_limit(db, character).items():
            if count > before.over.get(key, 0):
                category = rule_set.categories[key]
                refused.append(
                    Problem(
                        f"A character holds {category.max_held} {category.name.lower()}; "
                        "only merits can grant more.",
                        key,
                        excusable=False,
                    )
                )
    if creation_only:
        fixed_after = creation_only_traits(db, character)
        changed = {
            key
            for key in before.fixed.keys() | fixed_after.keys()
            if before.fixed.get(key, 0) != fixed_after.get(key, 0)
        }
        finished = character.creation_completed_at is not None
        accepted = ever_accepted(db, character) if changed else False
        for key in sorted(changed):
            lock = lock_holds(
                locks_at(rule_set, key[0], key[1]), finished=finished, accepted=accepted
            )
            if lock is None:
                continue
            if key in asked:
                unlocked[key] = lock
            else:
                refused.append(Problem(lock_message(lock, key[1]), *key))
    if checks:
        for trait, grant in sheet_effects(db, character).unchosen:
            # A trait held before its grant needed a choice is left be until changed.
            if (trait.category, trait.name, trait.detail, grant.key) in before.unchosen:
                continue
            # A bloodline merit comes with the clan, so its choice (a Koldun's other
            # path) is made after, on Merits & flaws.
            if trait.category == "merits" and trait.name.startswith("Bloodline:"):
                continue
            options = choices(grant, rule_set)
            listed = ", ".join(options) if len(options) <= 8 else "the trait it applies to"
            refused.append(
                Problem(
                    f"Say which for {trait.name}: put {listed} in its detail.",
                    trait.category,
                    trait.name,
                    trait.detail,
                    excusable=False,
                )
            )
    return Judgement(refused, reviewed, excepted, unlocked)


def raised_banned(violation: Violation, before: SheetState) -> bool:
    """Whether a change raised a trait the troupe bans: one held already is kept as
    it is (horatio.book_traits), but buying more of it is refused as buying it is."""
    subject = violation.subject
    held = before.ratings.get((subject.category, subject.name, subject.detail), 0)
    return is_ban(violation.check) and (subject.rating or 0) > held


def refusal(problems: Sequence[Problem]) -> str:
    return " ".join(dict.fromkeys(p.message for p in problems))


@contextmanager
def checked(
    db: Session,
    character: Character,
    user: User | None = None,
    *,
    rules: bool = True,
    excepting: Iterable[TraitKey] = (),
) -> Iterator[None]:
    """Make a change to a sheet, then bring its grants into line and refuse the
    change if it breaks a check the sheet did not already break. The change is
    rolled back (to a savepoint taken before it) with the refusal. NPCs get their grants but are
    their staff's to build as they like. With `rules` False, the change is judged
    only on traits chosen during creation: a cart judges the rest once, against
    the sheet it ends with (`broken_since`). A trait in `excepting` is asked or
    given by exception, as `broken_since` sets those aside."""
    before = sheet_state(db, character)
    # An NPC's Path may be chosen directly, so only the conversions a change
    # alters are made.
    converts_before = sheet_effects(db, character).converts if character.kind != "pc" else None
    savepoint = db.begin_nested()
    from horatio import clan_merits, npc_picks  # import this module

    try:
        # An NPC's fitted picks come off for the change and are fitted again after it,
        # to the sheet it leaves (#527).
        npc_picks.unfit(db, character)
        yield
        db.flush()
    except BaseException:
        savepoint.rollback()
        raise

    # The merits a clan needs follow it while the character is built.
    overspent = clan_merits.sync(db, character)
    if overspent is not None:
        savepoint.rollback()
        raise conflict(overspent)
    # Merits and flaws taken in creation cost and give XP (horatio.creation_xp).
    from horatio import creation_xp  # imports this module

    short = creation_xp.settle(db, character, user.id if user is not None else None)
    if short is not None:
        savepoint.rollback()
        raise conflict(short)
    if user is not None:
        apply_grants(db, user, character, converts_before)
    lower_on_taking(db, character, before)
    if character.kind != "pc":
        npc_picks.fit(db, character)
        savepoint.commit()
        return
    refused = broken_since(db, user, character, before, checks=rules, excepting=excepting).refused
    if refused:
        savepoint.rollback()
        raise conflict(refusal(refused))
    savepoint.commit()


def lower_on_taking(db: Session, character: Character, before: SheetState) -> None:
    """Carry out the `lower_to` grants of traits newly taken: Flexible Morals drops
    Morality to 3 if it is higher. Nothing is refunded. Taken back while the character
    is still being built, a Morality left where the merit put it starts as it did."""
    rules = rules_for(db, character)
    rows = sheet_rows(db, character)
    held_before = {key for key, rating in before.ratings.items() if rating}
    for grant in rules.rule_set.grants:
        if grant.kind != "lower_to":
            continue
        source = (grant.source["category"], grant.source["name"])
        now = any(
            (r.category.key, r.definition.name) == source and (r.trait.rating or 0) > 0
            for r in rows
        )
        was = any(key[:2] == source for key in held_before)
        if now == was or (not now and character.creation_completed_at is not None):
            continue
        name = grant.target.get("name")
        for row in rows:
            if row.category.key not in grant.categories or (name and row.definition.name != name):
                continue
            trait = row.trait
            if now and (trait.rating or 0) > grant.amount:
                trait.rating = grant.amount
                trait.free_rating = min(trait.free_rating, grant.amount)
            elif not now and trait.rating == trait.free_rating == grant.amount:
                start = morality_start(rules, row.category.key, row.definition.name)
                if start is not None:
                    trait.rating = trait.free_rating = start
    db.flush()


def morality_start(rules: TroupeRules, category: str, name: str) -> int | None:
    """The rating a Morality starts at: Humanity's starting rating, or a Path's start
    when taken in creation (core p. 306)."""
    for starting in rules.starting_traits():
        if starting.category != category:
            continue
        if starting.name == name:
            return starting.rating
        lowered = path_start(rules, category, starting.name)
        if lowered is not None:
            return lowered[0]
    return None


# The archetype a player makes up (p. 86): its detail is the name they give it, and
# its note says what it means for the character.
CUSTOM_ARCHETYPE = ("archetype", "Other…")


def chosen(db: Session, character: Character, category: str) -> str | None:
    """The character's choice in an unrated category, such as its sect."""
    rows = sheet_rows(db, character)
    return next((r.definition.name for r in rows if r.category.key == category), None)


def replace_choice(
    db: Session,
    character: Character,
    definition: TraitDefinition,
    category: TraitCategory,
    detail: str,
) -> CharacterTrait:
    """Make `definition` the character's choice in an unrated category such as a
    clan or sect. A choice that needs another one (a faction needs the Sabbat
    sect) is refused without it, and choices that no longer hold are dropped. The
    old choice goes by its category's key, whatever rule set it is from: a Stock NPC
    changed between ghoul and vampire kept its old one's sect (#1291)."""
    rows = sheet_rows(db, character)
    chosen = {(r.category.key, r.definition.name) for r in rows if r.category.key != category.key}
    chosen.add((category.key, definition.name))

    def met(needed: TraitCategory) -> bool:
        return not needed.requires or (
            (needed.requires["category"], needed.requires["name"]) in chosen
        )

    if not met(category):
        assert category.requires is not None
        raise unprocessable(f"Only a {category.requires['name']} character has a {category.name}.")
    for row in rows:
        if row.category.key == category.key or not met(row.category):
            db.delete(row.trait)
    db.flush()
    trait = CharacterTrait(
        character_id=character.id, trait_definition_id=definition.id, rating=None, detail=detail
    )
    db.add(trait)
    return trait


@dataclass(frozen=True)
class Starting:
    """What a new character starts with, and where it comes from in words: the troupe's
    XP floor or New Character Incentive; None for the rule set's starting XP."""

    amount: int
    source: str | None
    # The troupe whose New Character Incentive it is (Character.incentive_troupe_id).
    incentive_troupe_id: uuid.UUID | None = None

    @property
    def reason(self) -> str:
        return f"{xp_range.STARTING}: {self.source}" if self.source else xp_range.STARTING


def starting_xp(db: Session, character: Character, troupe: Troupe | None) -> Starting:
    """The starting XP of a character built for `troupe`: its XP floor (or its New
    Character Incentive, horatio.xp_range.new_character_xp), or the rule set's starting
    XP when it is built in its player's vault."""
    if troupe is not None:
        found = xp_range.figures(db, troupe)
        return Starting(
            xp_range.new_character_xp(troupe, found),
            xp_range.starting_source(troupe),
            troupe.id if troupe.new_character_incentive else None,
        )
    amount = db.scalar(select(RuleSet.starting_xp).where(RuleSet.splat == character.splat))
    return Starting(amount or 0, None)


def start_character(db: Session, player: User, character: Character) -> None:
    """Give a new character its starting XP (`starting_xp`), for the troupe it is built
    for, and keep whether that is the troupe's New Character Incentive."""
    troupe = db.get(Troupe, character.building_troupe_id) if character.building_troupe_id else None
    starting = starting_xp(db, character, troupe)
    character.incentive_troupe_id = starting.incentive_troupe_id
    if starting.amount:
        db.add(
            XpEntry(
                character_id=character.id,
                kind="award",
                amount=starting.amount,
                reason=starting.reason,
                entered_by=player.id,
            )
        )


@dataclass(frozen=True)
class Restarted:
    """A character's starting XP changed with the troupe it is built for: what it was,
    what it is now and where that comes from, and the XP left after what it has spent."""

    was: int
    now: int
    source: str | None
    left: int


def restart_character(
    db: Session, player: User, character: Character, troupe: Troupe | None
) -> Restarted | None:
    """Give a player character in creation the starting XP of `troupe`, as it is about to
    be built for it instead (issue #1255): an entry for the difference, correcting its
    first starting entry, never an edit to it. XP it has spent stays spent; a change
    that would leave it less than nothing is refused, saying why, before anything is
    written. Once creation is finished, or a home troupe has accepted it, its starting
    XP stays: joining a troupe sets it against the troupe's floor (horatio.xp_range)."""
    if (
        character.kind != "pc"
        or character.creation_completed_at is not None
        or ever_accepted(db, character)
    ):
        return None
    started = list(
        db.scalars(
            select(XpEntry)
            .where(
                XpEntry.character_id == character.id,
                XpEntry.kind.in_(("award", "correction")),
                XpEntry.reason.startswith(xp_range.STARTING, autoescape=True),
            )
            .order_by(XpEntry.id)
        )
    )
    was = sum(e.amount for e in started)
    starting = starting_xp(db, character, troupe)
    before = xp_balance(db, character)
    left = before + starting.amount - was
    if starting.amount != was and left < 0:
        raise conflict(
            f"Built for {troupe.name if troupe else 'no troupe'}, {character.name} would start"
            f" with {starting.amount} XP, and {was - before} XP is spent already. Undo some"
            " spends first."
        )
    # Even at the same figure, it now starts at this troupe's Incentive, or not.
    character.incentive_troupe_id = starting.incentive_troupe_id
    if starting.amount == was:
        return None
    first = next((e for e in started if e.kind == "award"), None)
    source = starting.source or "the rule set's"
    db.add(
        XpEntry(
            character_id=character.id,
            kind="correction" if first is not None else "award",
            amount=starting.amount - was,
            reason=f"{xp_range.STARTING}: {source}, built for {'it' if troupe else 'no troupe'}"
            f" now: {was} → {starting.amount} XP",
            entered_by=player.id,
            corrects_id=first.id if first is not None else None,
        )
    )
    db.flush()
    return Restarted(was=was, now=starting.amount, source=starting.source, left=left)


@dataclass
class Change:
    # What it cost; None for an unrated trait, or one given free.
    quote: Quote | None
    trait: CharacterTrait | None
    # Given free: what it would have cost, where the rules price it.
    normal_cost: int | None = None
    # Earlier purchases it repriced (horatio.repricing), each with its own XP line.
    repriced: tuple[repricing.Repriced, ...] = ()
    # Asked of the home troupe rather than made (horatio.merit_requests): what
    # happens to the XP, in words.
    asked: str | None = None

    @property
    def repricing_cost(self) -> int:
        return sum(r.cost for r in self.repriced)


# How a change is made by exception (horatio.trait_exceptions): "asked" of the home
# troupe's staff, waiting on an exception approval rather than any other; or
# "given" by them, waiting on nothing.
ByException = Literal["asked", "given"] | None


def quote_change(
    db: Session,
    character: Character,
    category_key: str,
    name: str,
    detail: str,
    rating: int | None,
) -> tuple[Quote | None, int | None]:
    """What setting this trait to `rating` would cost, without doing it.
    Returns the quote (None for unrated traits) and the current rating."""
    definition, category = find_definition(db, character, category_key, name)
    rows = sheet_rows(db, character)
    current = next(
        (r for r in rows if r.definition.id == definition.id and r.trait.detail == detail), None
    )

    if not category.rated:
        if rating is not None:
            raise unprocessable(f"{category.name} has no rating.")
        return None, None
    if category.key == STATUS_CATEGORY:
        raise unprocessable(
            "Status is not bought: titles, social age and merits give it, and the"
            " sheet's Status section keeps fleeting and negative status."
        )
    if category.derived:
        raise unprocessable(
            f"{category.name} come from the rest of the sheet; "
            "merits, flaws and powers change them."
        )

    if rating is None:
        raise unprocessable(f"{category.name} needs a rating.")
    fixed = fixed_rating(
        rules_for(db, character), [r.as_rules_trait() for r in rows], category.key, definition.name
    )
    if fixed is not None and rating not in (0, fixed):
        raise unprocessable(f"{name} is always rated {fixed}.")

    current_rating = (current.trait.rating or 0) if current else 0
    current_free = current.trait.free_rating if current else 0
    if rating < current_free:
        raise unprocessable("A rating cannot go below its free dots.")
    if category.usual_max is not None and rating > current_rating:
        highest = category.usual_max + raised_by(
            sheet_effects(db, character), category.key, definition.name, detail
        )
        if rating > highest:
            raise unprocessable(f"{name} cannot go above {highest}.")

    sheet = [r.as_rules_trait() for r in rows]
    before = SheetTrait(
        category=category.key,
        name=definition.name,
        rating=current_rating,
        free_rating=current_free,
        detail=detail,
    )
    try:
        quote = purchase_cost(rules_for(db, character), sheet, before, rating)
    except NotAllowed as error:
        why = why_not_sold(db, character, sheet, before, rating)
        raise Unpriced(why or str(error)) from error
    except PricingError as error:
        raise Unpriced(str(error)) from error
    return quote, current_rating


def why_not_sold(
    db: Session, character: Character, sheet: Sequence[SheetTrait], trait: SheetTrait, rating: int
) -> str | None:
    """Why the troupe's costs will not sell a trait, in words: the check that refuses
    it, where one does (a second elder power, p. 101), else what the costs say."""
    rules = rules_for(db, character)
    key = (trait.category, trait.name, trait.detail)
    wanted = replace(trait, rating=rating)
    trial = [t for t in sheet if (t.category, t.name, t.detail) != key] + [wanted]
    aside = set_aside(rules, trial, wanted)
    for violation in violations(rules.checks(), trial, check_context(db, character, trial)):
        subject = violation.subject
        if (
            (subject.category, subject.name, subject.detail) == key
            and violation.key not in aside
            and blocking(violation, character)
        ):
            return violation.message
    return not_for_sale(rules, sheet, trait.category, trait.name, rating)


def chosen_during_creation(db: Session, character: Character, category: TraitCategory) -> bool:
    """Free traits no creation pick covers, such as a Caitiff's in-clan disciplines,
    are chosen during creation like a clan."""
    rules = rules_for(db, character)
    if any(r.category == category.key for r in rules.creation_rules()):
        return False
    return all(
        r.scheme == "free" for r in rules.rule_set.cost_rules if r.category == category.key
    ) and any(r.category == category.key for r in rules.rule_set.cost_rules)


@dataclass(frozen=True)
class Owed:
    """The downtime actions gaining dots costs, and why it is not the usual: "Caitiff:
    Discipline Illiterate: 1 more a dot"."""

    actions: int
    because: tuple[str, ...] = ()

    def reason(self, doing: str) -> str:
        """What the owed actions are for: "Learning Celerity 1", and why there are more."""
        return f"{doing} ({'; '.join(self.because)})" if self.because else doing


# The disciplines most settings hold common (MET: VtM core p. 111); the rest are rare.
COMMON_DISCIPLINES = frozenset(
    {"Animalism", "Auspex", "Celerity", "Dominate", "Fortitude", "Obfuscate", "Potence", "Presence"}
)


def rare_costs_more(
    db: Session,
    character: Character,
    sheet: Sequence[SheetTrait],
    subject: SheetTrait,
) -> bool:
    """Under the home troupe's optional rule, learning a dot of a rare discipline from
    a teacher (one out of clan) takes two downtime actions, not one (p. 113)."""
    troupe = db.get(Troupe, character.home_troupe_id) if character.home_troupe_id else None
    if troupe is None or not troupe.rare_disciplines_two_actions:
        return False
    if subject.category != "disciplines" or subject.name.split(":")[0] in COMMON_DISCIPLINES:
        return False
    in_clan = matches({"in_clan": True}, sheet, subject, check_context(db, character, sheet))
    return not in_clan


def owed_for(
    db: Session,
    character: Character,
    category: TraitCategory,
    gained: int,
    fixed: bool,
    name: str = "",
    detail: str = "",
) -> Owed:
    """Downtime actions gaining `gained` dots of `name` in `category` costs the
    character: per dot, or once for a trait bought whole (a merit). A trait on the
    sheet can waive it (Efficient Learner), or add to it, for some traits only (an
    out-of-clan discipline under Discipline Illiterate, which also stops the
    waiver). A troupe can make a rare discipline cost one more a dot."""
    if not category.downtime_actions or gained <= 0 or character.home_troupe_id is None:
        return Owed(0)
    rows = sheet_rows(db, character)

    def holds(entry: Mapping[str, Any]) -> bool:
        return any(
            r.category.key == entry["category"]
            and r.definition.name == entry["name"]
            and r.trait.rating != 0
            for r in rows
        )

    adding = [a for a in category.downtime_added_by if holds(a)]
    stops = [a["name"] for a in adding if a.get("no_waiver")]
    waivers = [w["name"] for w in category.downtime_waived_by if holds(w)]
    if waivers and not stops:
        return Owed(0)
    because = [f"{w} does not help, under {stops[0]}" for w in waivers]
    per_dot = category.downtime_actions
    sheet = [r.as_rules_trait() for r in rows]
    subject = SheetTrait(category=category.key, name=name, rating=gained, detail=detail)
    if name and rare_costs_more(db, character, sheet, subject):
        per_dot += 1
        because.append(f"a rare discipline: 1 more{'' if fixed else ' a dot'}")
    if adding and name:
        context = check_context(db, character, sheet)
        for added in adding:
            if "when" in added and not matches(added["when"], sheet, subject, context):
                continue
            per_dot += added["amount"]
            each = "" if fixed else " a dot"
            because.append(f"{added['name']}: {added['amount']} more{each}")
    return Owed(per_dot * (1 if fixed else gained), tuple(because))


def owe(db: Session, user: User, character: Character, amount: int, reason: str) -> None:
    from horatio.downtimes import owe_actions  # imports this module

    owe_actions(db, user, character, amount, reason)


def held_points(
    db: Session, character: Character, category_key: str, leave_out: TraitKey | None = None
) -> int:
    """The points the character holds in a category, as its troupe prices them.
    A merit another trait gives is not counted: the character did not buy it."""
    rules = rules_for(db, character)
    rows = sheet_rows(db, character)
    sheet = [r.as_rules_trait() for r in rows]
    # A house merit staff gave free, outside the limit (horatio.house_traits).
    outside = request_cache.remembered(
        db,
        ("outside_limit", character.id),
        lambda: frozenset(
            db.scalars(
                select(AppliedHouseTrait.character_trait_id).where(
                    AppliedHouseTrait.character_id == character.id,
                    AppliedHouseTrait.counts_toward_limit.is_(False),
                )
            )
        ),
    )
    return sum(
        points(rules, sheet, trait)
        for r, trait in zip(rows, sheet, strict=True)
        if r.category.key == category_key
        and r.key != leave_out
        and not trait.granted
        and r.trait.id not in outside
    )


def within_points_limit(
    db: Session,
    character: Character,
    category: TraitCategory,
    definition: TraitDefinition,
    detail: str,
    rating: int,
    quote: Quote,
) -> Quote:
    """Hold a purchase to its category's points limit. A category that costs XP
    (merits) refuses going over it; one that pays XP (flaws) pays nothing past it."""
    assert category.points_limit is not None
    key = (category.key, definition.name, detail)
    others = held_points(db, character, category.key, leave_out=key)
    rows = sheet_rows(db, character)
    current = next((r for r in rows if r.key == key), None)
    after = SheetTrait(
        category=category.key,
        name=definition.name,
        rating=rating,
        free_rating=current.trait.free_rating if current else 0,
        detail=detail,
    )
    worth = points(rules_for(db, character), [r.as_rules_trait() for r in rows], after)
    if quote.cost > 0 and others + worth > category.points_limit:
        raise conflict(
            f"That would bring {category.name.lower()} to {others + worth} points; "
            f"a character can hold at most {category.points_limit}."
        )
    if quote.cost < 0:
        payable = max(0, category.points_limit - others)
        return replace(quote, cost=-min(-quote.cost, payable))
    return quote


def set_trait(
    db: Session,
    player: User,
    character: Character,
    category_key: str,
    name: str,
    detail: str,
    rating: int | None,
    note: str | None = None,
    teacher: str = "",
    *,
    free: str | None = None,
    by_exception: ByException = None,
    by_staff: bool = False,
    because: str = "",
    picks: Sequence[FreeChoice] = (),
    teacher_id: uuid.UUID | None = None,
) -> Change:
    """Add a trait, change its rating, or (at rating 0) remove it, buying or
    refunding the difference. Unrated traits replace the category's choice.
    `teacher` names who teaches a discipline dot that waits on the home troupe.
    A trait the troupe's teacher rules ask a teacher for (horatio.teaching) needs
    one: a character of the troupe (`teacher_id`) or an NPC named in `teacher`; once
    a home troupe has accepted the character, it waits on it as a discipline does.
    A merit or flaw changed by the player once a home troupe has accepted the
    character is asked of its staff instead (horatio.merit_requests), with the
    free traits `picks` chooses for a merit.

    A raise `free` (the reason it is) costs nothing: its dots are free dots, and
    its line in the XP history is 0 XP, with the reason. One made `by_exception`
    never waits as a discipline dot, nor owes downtime actions for learning yet:
    an asked exception owes them when approved, and a given one at once, unless
    it is free."""
    ensure_unlocked(db, character)
    definition, category = find_definition(db, character, category_key, name)
    if rating:
        from horatio.specializations import check_choice  # imports this module

        check_choice(db, character, category, name, detail)

    if not category.rated:
        quote_change(db, character, category_key, name, detail, rating)  # validates
        if (category.key, name) == CUSTOM_ARCHETYPE and not detail.strip():
            raise unprocessable("Name the archetype.")
        # A clan that leaves an in-clan discipline to its player keeps the one chosen
        # as its detail (Angelis Ater, horatio.rules.splats.clan_choice).
        offered = definition.properties.get("choices")
        if detail and offered and detail not in offered:
            raise unprocessable(f"{name}: choose {either(offered)}.")
        sect = chosen(db, character, "sect")
        trait = replace_choice(db, character, definition, category, detail)
        if note is not None:
            trait.note = note
        db.flush()
        if category.key == "sect" and name != sect:
            from horatio import sect_status  # imports this module

            sect_status.clear(db, player, character, name)
            sect_status.sect_changed(db, player, character, sect, name)
        audit.record(
            db, player, "sheet.choose", character_id=character.id, category=category.key, name=name
        )
        return Change(quote=None, trait=trait)

    if character.kind == "npc":
        raise conflict("Set an NPC's ratings directly; NPCs spend no experience.")
    if character.creation_completed_at is None and not chosen_during_creation(
        db, character, category
    ):
        raise conflict(FINISH_CREATION_FIRST)
    existing = db.scalar(
        select(CharacterTrait).where(
            CharacterTrait.character_id == character.id,
            CharacterTrait.trait_definition_id == definition.id,
            CharacterTrait.detail == detail,
        )
    )
    if existing is None and rating:
        ensure_named(definition, detail)
    if rating and not (existing.rating if existing else 0) and not by_staff:
        ensure_offered(db, character, category.key, definition.name)
    if (
        existing is not None
        and (rating or 0) < (existing.rating or 0)
        and not by_staff
        and staff_applied(db, existing) is not None
    ):
        raise conflict(f"Staff gave {name}; only they can take it away.")
    # Generation before acceptance: still creation, so earlier buys follow it.
    reopened = open_until_accepted(db, character, category.key, definition.name)
    # After it, fixed: said before what it would cost. Staff may still give it.
    if (
        by_exception is None
        and character.kind == "pc"
        and (rating or 0) != ((existing.rating or 0) if existing else 0)
        and locks_at(rules_for(db, character).rule_set, category.key, definition.name) == "accepted"
        and ever_accepted(db, character)
    ):
        raise conflict(fixed_once_accepted(name))
    if reopened and existing is not None and rating is not None and rating < existing.free_rating:
        raise conflict(
            f"{name} was chosen at {existing.free_rating} in character creation: "
            "only the dots bought with XP since can be taken back."
        )
    if asks_home(character, category.key, by_staff=by_staff, by_exception=by_exception):
        from horatio import merit_requests  # imports this module

        return merit_requests.ask(
            db, player, character, category, definition, detail, rating or 0, existing, picks
        )
    priced: Quote | None
    try:
        priced, current_rating = quote_change(db, character, category_key, name, detail, rating)
    except Unpriced:
        # Given free, it needs no price; staff are told it had none.
        if free is None:
            raise
        priced, current_rating = None, (existing.rating or 0) if existing else 0
    assert rating is not None and current_rating is not None
    if free is not None and rating <= current_rating:
        raise unprocessable("Only a trait added or raised can be free.")
    if priced is not None and category.points_limit is not None and rating > current_rating:
        priced = within_points_limit(db, character, category, definition, detail, rating, priced)
    quote = priced

    accepted = accepted_ratings(db, character).get((category.key, definition.name, detail), 0)
    # Below the accepted sheet in the character's free changes: refunded in full, and
    # held for the home troupe's review (horatio.free_changes).
    free_change = (
        rating < accepted
        and rating < current_rating
        and character.kind == "pc"
        and not by_staff
        and by_exception is None
        and free_changes.refunds(db, character, category.key, definition.name)
    )
    if free_change:
        because = because or "a free change"
    elif rating < accepted and category.buy_off_factor and rating == 0 and quote is not None:
        # Buying off an accepted flaw costs a multiple of what it gave (p. 236).
        held = SheetTrait(category.key, definition.name, current_rating, 0, detail)
        sheet = [r.as_rules_trait() for r in sheet_rows(db, character)]
        worth = points(rules_for(db, character), sheet, held)
        quote = Quote(cost=category.buy_off_factor * worth, rule=quote.rule)
    elif rating < accepted and rating < current_rating:
        raise conflict(
            f"{name} was accepted at {accepted}. Only storytellers can take accepted dots away."
        )
    if any(
        d.trait_definition_id == definition.id and d.detail == detail
        for _, d in pending_disciplines(db, character)
    ):
        raise conflict(
            f"{name} is waiting for the home troupe's approval. Withdraw that to change it."
        )
    from horatio import teaching  # imports this module

    need = (
        teaching.need_for(
            db, character, category.key, definition.name, detail, current_rating, rating
        )
        if by_exception is None and not by_staff and free is None
        else None
    )
    taught_by = (
        teaching.chosen_teacher(
            db, character, need, category.key, definition.name, detail, teacher_id, teacher
        )
        if need is not None
        else None
    )
    cost = 0 if free is not None or quote is None else quote.cost
    repriced: list[repricing.Repriced] = []
    if reopened and rating != current_rating:
        rows = sheet_rows(db, character)
        sheet = [r.as_rules_trait() for r in rows]
        repriced = repricing.repricing(
            db,
            rules_for(db, character),
            character.id,
            sheet,
            repricing.with_rating(sheet, category.key, definition.name, detail, rating),
            {r.key: r.trait.free_rating for r in rows},
            definition.id,
        )
    total = cost + sum(r.cost for r in repriced)
    balance = xp_balance(db, character)
    if total > 0 and balance < total:
        from horatio import embrace, moot_flaws, xp_debt  # imports this module

        moot = (
            moot_flaws.made_moot(db, character, (category.key, definition.name, detail))
            if rating == 0 and category.buy_off_factor
            else None
        )
        # Dots an Embrace took, which the Storyteller let be bought back into debt.
        if embrace.buys_back_into_debt(
            db, character, category.key, definition.name, current_rating, rating
        ):
            because = because or "bought back after the Embrace, into XP debt"
        # A flaw a purchase made moot is bought off at once, into debt if need be (p. 236).
        elif moot is not None:
            because = because or moot_flaws.into_debt(moot)
        else:
            raise conflict(xp_debt.short_of(balance, total, repriced=bool(repriced)))

    if rating == 0 and current_rating > 0:
        lose_opened(db, player, character, (category.key, definition.name, detail))
    opened_by = quote.opening if quote is not None and rating > current_rating else None
    if opened_by is not None and not because:
        because = f"through {opened_by.source.name}"

    # Which one, in the XP history: "Retainers: Bocephus 0 → 3".
    labelled = f"{name}: {detail}" if detail else name
    trait = existing
    if trait is None:
        trait = CharacterTrait(
            character_id=character.id, trait_definition_id=definition.id, rating=0, detail=detail
        )
        db.add(trait)
    if note is not None:
        trait.note = note

    held = (
        rating > current_rating
        and (category.key in NEEDS_HOME_APPROVAL or need is not None)
        and character.home_troupe_id is not None
        and character.kind == "pc"
        and by_exception is None
    )
    if rating != current_rating and (cost != 0 or free is not None):
        db.add(
            XpEntry(
                character_id=character.id,
                kind="purchase",
                amount=-cost,
                reason=f"{labelled} {current_rating} → {rating}"
                + (f", free by exception: {free}" if free is not None else "")
                + (f", {because}" if because else ""),
                entered_by=player.id,
                trait_definition_id=definition.id,
                detail=detail or None,
                from_rating=current_rating,
                to_rating=rating,
                cost_basis={"free": free}
                if free is not None
                else quote.rule.describe()
                if quote is not None
                else {},
            )
        )
    repricing.record(db, player, character.id, repriced, f"{labelled} {current_rating} → {rating}")
    if rating == 0 and trait.free_rating == 0:
        db.delete(trait)
        trait = None
    else:
        trait.rating = rating
        if free is not None:
            trait.free_rating = (trait.free_rating or 0) + rating - current_rating
    db.flush()
    if opened_by is not None:
        keep_opened(db, character, opened_by, (category.key, definition.name, detail))
    elif rating == 0:
        forget_opened(db, character, (category.key, definition.name, detail))
    audit.record(
        db,
        player,
        "sheet.purchase",
        character_id=character.id,
        category=category.key,
        # A house merit or flaw is marked as the troupe's own (horatio.house_traits).
        name=f"★ {name}" if definition.troupe_id else name,
        detail=detail,
        from_rating=current_rating,
        to_rating=rating,
        cost=cost,
        free=free or "",
    )
    if free_change:
        hold_free_change(db, player, character, definition, detail, current_rating, rating, cost)
    learning_now = by_exception is None or (by_exception == "given" and free is None)
    if not held and rating > current_rating and learning_now:
        whole = definition.properties.get("rating") is not None
        owed = owed_for(db, character, category, rating - current_rating, whole, name, detail)
        doing = f"Gaining {name}" if whole else f"Learning {name} {rating}"
        owe(db, player, character, owed.actions, owed.reason(doing))
    approval: Approval | None = None
    if held:
        assert character.home_troupe_id is not None
        approval = Approval(
            character_id=character.id,
            troupe_id=character.home_troupe_id,
            kind="discipline",
            requested_by=player.id,
        )
        db.add(approval)
        db.flush()
        db.add(
            DisciplinePurchase(
                approval_id=approval.id,
                trait_definition_id=definition.id,
                detail=detail,
                from_rating=current_rating,
                to_rating=rating,
                cost=cost,
                teacher=taught_by.name if taught_by is not None else teacher,
            )
        )
        db.flush()
        audit.record(
            db,
            player,
            "approval.request",
            troupe_id=approval.troupe_id,
            character_id=character.id,
            approval_id=approval.id,
            kind=approval.kind,
            name=name,
            rating=rating,
        )
        notifications.approval_waiting(db, approval)
    if need is not None and taught_by is not None:
        teaching.record(
            db,
            player,
            character,
            need,
            taught_by,
            definition,
            detail,
            rating,
            approval,
        )
    if free is not None:
        return Change(
            quote=None,
            trait=trait,
            normal_cost=priced.cost if priced else None,
            repriced=tuple(repriced),
        )
    if free_change:
        return Change(
            quote=quote,
            trait=trait,
            asked=f"A free change: {-cost} XP back, which the home troupe reviews.",
        )
    return Change(quote=quote, trait=trait, repriced=tuple(repriced))


def asks_home(
    character: Character, category: str, *, by_staff: bool, by_exception: ByException
) -> bool:
    """Whether a change the player makes to this category is asked of the home
    troupe's staff rather than made: a merit or flaw, once a home troupe has
    accepted the character. Staff, and exceptions, make it directly."""
    return (
        category in ASKED_OF_HOME
        and character.kind == "pc"
        and character.home_troupe_id is not None
        and not by_staff
        and by_exception is None
    )


def keep_opened(db: Session, character: Character, found: Opening, key: TraitKey) -> None:
    """Keep the power a merit opened on the merit's row, as a merit's free choices
    are kept (horatio.free_choices): the sheet and later changes know which it is."""
    source = (found.source.category, found.source.name, found.source.detail)
    row = next((r for r in sheet_rows(db, character) if r.key == source), None)
    if row is None:
        return
    choice = {
        "grant": found.grant.key,
        "name": key[1],
        "detail": key[2],
        "amount": found.price,
        "category": key[0],
    }
    if choice not in row.trait.choices:
        row.trait.choices = [*row.trait.choices, choice]
        db.flush()


def forget_opened(db: Session, character: Character, key: TraitKey) -> None:
    """A power a merit opened is gone: the merit can open another."""
    for row in sheet_rows(db, character):
        kept = [c for c in row.trait.choices if (c.get("category"), c["name"], c["detail"]) != key]
        if len(kept) != len(row.trait.choices):
            row.trait.choices = kept
    db.flush()


def lose_opened(
    db: Session, player: User, character: Character, merit: TraitKey, *, refund: bool = True
) -> None:
    """A merit that goes takes the powers it opened with it, their XP refunded, where
    a check it set aside would refuse them without it, as a diablerie takes the
    techniques the new Generation cannot hold. One the sheet may hold anyway (its
    Generation has risen since) stays, judged as any other. Without `refund`, for a
    merit removed once accepted, the XP is lost (MET: VTM p. 236)."""
    rules = rules_for(db, character)
    sheet = [r.as_rules_trait() for r in sheet_rows(db, character)]
    without = [t for t in sheet if (t.category, t.name, t.detail) != merit]
    checks = rules.checks()
    for key, found in opened(rules.rule_set, sheet).items():
        if (found.source.category, found.source.name, found.source.detail) != merit:
            continue
        power = next(t for t in without if (t.category, t.name, t.detail) == key)
        if not barred(found.grant, checks, without, power) or opening(rules, without, power):
            continue
        if refund:
            set_trait(db, player, character, *key, 0, because=f"lost with {merit[1]}")
            continue
        row = next(r for r in sheet_rows(db, character) if r.key == key)
        forget_opened(db, character, key)
        db.delete(row.trait)
        db.flush()


def change_choice(
    db: Session,
    player: User,
    character: Character,
    category_key: str,
    from_name: str,
    to_name: str,
) -> int:
    """Swap one trait for another in a category that allows it after creation, such
    as a focus, for the category's change cost. The new trait takes the old one's
    place, starting dots and all; nothing is refunded for the old one. Returns the
    XP spent."""
    ensure_unlocked(db, character)
    if character.creation_completed_at is None:
        raise conflict("During creation, change it in step-by-step creation; it is free there.")
    old_definition, category = find_definition(db, character, category_key, from_name)
    new_definition, _ = find_definition(db, character, category_key, to_name)
    if category.change_cost is None:
        raise conflict(f"{category.name} cannot be swapped like this.")
    rows = {r.definition.id: r for r in sheet_rows(db, character) if r.category.id == category.id}
    old = rows.get(old_definition.id)
    if old is None:
        raise conflict(f"The character does not have {from_name}.")
    if new_definition.id in rows:
        raise conflict(f"The character already has {to_name}.")
    cost = category.change_cost
    if xp_balance(db, character) < cost:
        from horatio import xp_debt  # imports this module

        raise conflict(xp_debt.short_of(xp_balance(db, character), cost))

    old.trait.trait_definition_id = new_definition.id
    # An exception was for the trait swapped away, not the one it becomes.
    db.execute(delete(TraitException).where(TraitException.character_trait_id == old.trait.id))
    db.add(
        XpEntry(
            character_id=character.id,
            kind="fee",
            amount=-cost,
            reason=f"Changed {category.name}: {from_name} → {to_name}",
            entered_by=player.id,
            trait_definition_id=new_definition.id,
        )
    )
    db.flush()
    audit.record(
        db,
        player,
        "sheet.change",
        character_id=character.id,
        category=category.name.lower(),
        from_name=from_name,
        name=to_name,
        cost=cost,
    )
    return cost


def set_detail(
    db: Session,
    user: User,
    character: Character,
    category_key: str,
    name: str,
    detail: str,
    *,
    fill_only: bool = False,
) -> CharacterTrait:
    """Give a trait held without a detail its detail, such as the field of a
    Crafts bought before fields were asked for. Before acceptance its player can
    change any detail; afterwards, and with `fill_only` (staff who don't edit the
    character, horatio.permissions.can_fill_in_detail), only a missing one is filled
    in. A player's character's player is told when someone else fills it in."""
    ensure_unlocked(db, character)
    definition, category = find_definition(db, character, category_key, name)
    trait = db.scalar(
        select(CharacterTrait)
        .where(
            CharacterTrait.character_id == character.id,
            CharacterTrait.trait_definition_id == definition.id,
        )
        .order_by(CharacterTrait.detail)
    )
    if trait is None:
        raise conflict(f"The character does not have {name}.")
    if trait.detail and (fill_only or character.home_troupe_id is not None):
        raise conflict(f"{name} already has its detail: {trait.detail}.")
    clash = db.scalar(
        select(CharacterTrait.id).where(
            CharacterTrait.character_id == character.id,
            CharacterTrait.trait_definition_id == definition.id,
            CharacterTrait.detail == detail,
        )
    )
    if clash is not None:
        raise conflict(f"The character already has {name}: {detail}.")
    rename_detail(db, user, character, definition, trait, detail)
    if character.kind == "pc" and user.id != character.player_id:
        notifications.notify(
            db,
            [character.player_id],
            "sheet.given",
            f"{user.display_name} filled in {character.name}'s {name}: {detail}",
            f"/characters/{character.id}",
            troupe_id=character.home_troupe_id,
            character_id=character.id,
        )
    return trait


def rename_detail(
    db: Session,
    user: User,
    character: Character,
    definition: TraitDefinition,
    trait: CharacterTrait,
    detail: str,
) -> None:
    """Give a held trait another detail in place, so its rating, its free dots and its
    creation pick stay with it; what is kept by the old name (a Retainer, an Alternate
    Identity) follows."""
    name = definition.name
    before = trait.detail
    trait.detail = detail
    if before and definition.properties.get("instance") == "Retainer":
        # What is kept for a Retainer goes by its name (horatio.retainers).
        for kept in db.scalars(
            select(Retainer).where(
                Retainer.character_id == character.id,
                Retainer.name == before,
                Retainer.from_merit == "",
            )
        ):
            kept.name = detail
    if before and definition.properties.get("instance") == "identity":
        for held in db.scalars(
            select(AlternateIdentity).where(
                AlternateIdentity.character_id == character.id, AlternateIdentity.name == before
            )
        ):
            held.name = detail
    db.flush()
    audit.record(
        db,
        user,
        "sheet.detail",
        character_id=character.id,
        name=name,
        detail=detail,
        before=before or "none",
    )


def freeze_sheet(
    db: Session, approver: User, character: Character, troupe_id: uuid.UUID
) -> SheetVersion:
    """Freeze the sheet as it stands, as `troupe_id` accepted it as home."""
    found = membership(db, character, troupe_id)
    if found is None:
        raise conflict("The character is not in that troupe.")
    number = (
        db.scalar(
            select(func.max(SheetVersion.number)).where(
                SheetVersion.character_id == character.id, SheetVersion.troupe_id == troupe_id
            )
        )
        or 0
    ) + 1
    version = SheetVersion(
        character_id=character.id,
        troupe_id=troupe_id,
        number=number,
        snapshot=[r.snapshot() for r in sheet_rows(db, character)],
        approved_by=approver.id,
    )
    db.add(version)
    db.flush()
    found.approved_version_id = version.id
    return version


def decide(
    db: Session,
    staff: User,
    approval: Approval,
    approve: bool,
    note: str,
    settlement_overrides: Mapping[uuid.UUID, str] | None = None,
    xp: xp_range.Decision | None = None,
    at_cost: bool = False,
    diablerie: "Adjust | None" = None,
    *,
    by_quest: bool = False,
) -> Approval:
    """Approve or decline a request. `at_cost`, for a trait asked for free by
    exception: approve it, but charge the XP it costs at the normal price.
    `diablerie`, for a diablerie a player asked to record: what staff change.
    A request answered with a quest is decided `by_quest`, as it ends."""
    if approval.status != "pending":
        raise conflict(f"This request is already {approval.status}.")
    character = lock_character(db, approval.character_id)
    if at_cost and not (approve and approval.kind == "exception"):
        raise unprocessable("Only an exception asked for free can be approved at normal cost.")
    from horatio import teaching  # imports this module

    if approve:
        teaching.ready(db, approval)
    if approval.kind == ASKED_KIND:
        from horatio import merit_requests  # imports this module

        if not by_quest:
            merit_requests.ensure_not_questing(db, approval)
        merit_requests.decided(db, staff, character, approval, approve)
    elif not approve and approval.kind in HELD_KINDS:
        undo_discipline(db, staff, character, approval, "declined")
    elif approve and approval.kind == "exception":
        from horatio.trait_exceptions import approve_asked  # imports this module

        approve_asked(db, staff, character, approval, at_cost)
    elif approval.kind == "diablerie":
        from horatio import diablerie as diablerie_rules  # imports this module

        if approve:
            diablerie_rules.approve_asked(db, staff, character, approval, diablerie)
        else:
            diablerie_rules.declined(db, character, approval)
    elif approval.kind == "bond_drink":
        from horatio import bonds  # imports this module

        if approve:
            bonds.approved(db, staff, approval)
        else:
            bonds.declined(db, staff, approval, note)
    elif approve and approval.kind == "discipline":
        bought = db.scalars(
            select(DisciplinePurchase).where(DisciplinePurchase.approval_id == approval.id)
        ).one()
        definition = db.get_one(TraitDefinition, bought.trait_definition_id)
        category = db.get_one(TraitCategory, definition.category_id)
        owed = owed_for(
            db,
            character,
            category,
            bought.to_rating - bought.from_rating,
            False,
            definition.name,
            bought.detail,
        )
        owe(
            db,
            staff,
            character,
            owed.actions,
            owed.reason(f"Learning {definition.name} {bought.to_rating}"),
        )
    elif approve and approval.kind == "home_troupe_change":
        from horatio.reconciliation import approve_change  # imports this module

        approve_change(db, staff, approval, character, settlement_overrides or {}, xp)
    if approve:
        teaching.decided(db, staff, approval, approve=True)
    approval.status = "approved" if approve else "declined"
    approval.decided_by = staff.id
    approval.decided_at = datetime.now(UTC)
    approval.staff_note = note
    db.flush()
    audit.record(
        db,
        staff,
        f"approval.{approval.status}",
        troupe_id=approval.troupe_id,
        character_id=character.id,
        approval_id=approval.id,
        kind=approval.kind,
        **discipline_details(db, approval),
        **({"at_cost": True} if at_cost else {}),
    )
    return approval


def discipline_details(db: Session, approval: Approval) -> dict[str, Any]:
    """What the log says about a purchase: which trait, to what rating."""
    if approval.kind not in PURCHASE_KINDS:
        return {}
    bought, definition = db.execute(
        select(DisciplinePurchase, TraitDefinition)
        .join(TraitDefinition, DisciplinePurchase.trait_definition_id == TraitDefinition.id)
        .where(DisciplinePurchase.approval_id == approval.id)
    ).one()
    found: dict[str, Any] = {"name": definition.name, "rating": bought.to_rating}
    if approval.kind == ASKED_KIND:
        # A merit or flaw change, in words: "add Rugged 3", "buy off Dark Fate".
        category = db.get_one(TraitCategory, definition.category_id)
        name = f"★ {definition.name}" if definition.troupe_id else definition.name
        name = f"{name}: {bought.detail}" if bought.detail else name
        if bought.to_rating > bought.from_rating:
            verb = "take on" if category.buy_off_factor else "add"
            found["change"] = f"{verb} {name} {bought.to_rating}"
        else:
            found["change"] = f"{'buy off' if category.buy_off_factor else 'remove'} {name}"
    return found


def undo_discipline(
    db: Session, user: User, character: Character, approval: Approval, why: str
) -> None:
    """Take back held dots that were not approved, and refund their XP. An
    exception asked for them goes too, and dots it gave free stop being free."""
    bought = db.scalar(
        select(DisciplinePurchase).where(DisciplinePurchase.approval_id == approval.id)
    )
    assert bought is not None
    definition = db.get_one(TraitDefinition, bought.trait_definition_id)
    trait = db.scalar(
        select(CharacterTrait).where(
            CharacterTrait.character_id == character.id,
            CharacterTrait.trait_definition_id == definition.id,
            CharacterTrait.detail == bought.detail,
        )
    )
    asked = db.scalar(select(TraitException).where(TraitException.approval_id == approval.id))
    if asked is not None:
        if asked.free and trait is not None:
            gained = bought.to_rating - bought.from_rating
            trait.free_rating = max(0, trait.free_rating - gained)
        db.delete(asked)
        db.flush()
    if trait is not None:
        if bought.from_rating == 0 and trait.free_rating == 0:
            db.delete(trait)
        else:
            trait.rating = bought.from_rating
    elif bought.from_rating > 0:
        # A trait removed as a free change (horatio.free_changes) comes back.
        db.add(
            CharacterTrait(
                character_id=character.id,
                trait_definition_id=definition.id,
                rating=bought.from_rating,
                detail=bought.detail,
            )
        )
    db.add(
        XpEntry(
            character_id=character.id,
            kind="purchase",
            amount=bought.cost,
            reason=f"{definition.name} {bought.to_rating} → {bought.from_rating} ({why})",
            entered_by=user.id,
            trait_definition_id=definition.id,
            detail=bought.detail or None,
            from_rating=bought.to_rating,
            to_rating=bought.from_rating,
            cost_basis={"refund": why},
        )
    )
    db.flush()
    from horatio import teaching  # imports this module

    # A teacher's Willpower spent on it comes back.
    teaching.decided(db, user, approval, approve=False)


def withdraw(db: Session, player: User, approval: Approval) -> Approval:
    if approval.status != "pending":
        raise conflict(f"This request is already {approval.status}.")
    if approval.kind == ASKED_KIND:
        from horatio import merit_requests  # imports this module

        if approval.quest_id is not None:
            raise conflict(
                "Staff have answered this with a quest, so it can no longer be withdrawn: "
                "it is decided when the quest ends."
            )
        merit_requests.refund(
            db, player, lock_character(db, approval.character_id), approval, "withdrawn"
        )
    elif approval.kind in HELD_KINDS:
        undo_discipline(
            db, player, lock_character(db, approval.character_id), approval, "withdrawn"
        )
    elif approval.kind == "bond_drink":
        from horatio import bonds  # imports this module

        bonds.withdrawn(db, approval)
    approval.status = "withdrawn"
    approval.decided_at = datetime.now(UTC)
    db.flush()
    audit.record(
        db,
        player,
        "approval.withdrawn",
        troupe_id=approval.troupe_id,
        character_id=approval.character_id,
        approval_id=approval.id,
        kind=approval.kind,
        **discipline_details(db, approval),
    )
    return approval


# XP entries that count toward earned, whichever way they go.
EARNED_KINDS = ("award", "self_entered", "cap", "correction")


def earned_and_spent(entries: Iterable[tuple[str, int, str | None]]) -> tuple[int, int, int]:
    """XP earned, spent and lost from (kind, amount, kind corrected) triples, the last
    the kind of the entry a correction names (None for any other entry).

    Each entry counts by its kind, never by its sign, so a refund lowers spent
    rather than raising earned (#548):

    - earned: an award, self-entered XP, a cap (what was earned before joining a
      troupe, taken away) and a correction to an award or self-entered XP;
    - spent: a purchase (a refund, a dot lowered or a flaw taken, is spent going
      down, so spent can be below 0), a settlement (what a troupe move pays or
      refunds for a purchase), a fee, a reprice (what a purchase costs after a
      Generation change), a debt line (horatio.xp_debt), and a correction to a
      purchase (a diablerie taking back the XP a flaw gave), and a creation line (what
      a merit taken in creation cost, or a flaw gave, as a purchase does, and a
      correction to one);
    - lost: creation XP lost on a first acceptance, never spent, so apart.

    The balance is earned less spent less lost."""
    earned = spent = lost = 0
    for kind, amount, corrected in entries:
        if kind == "lost":
            lost -= amount
        elif kind in EARNED_KINDS and corrected not in ("purchase", "creation"):
            earned += amount
        else:
            spent -= amount
    return earned, spent, lost


def xp_totals(db: Session, character: Character) -> tuple[int, int, int]:
    """The character's XP earned, spent and lost (earned_and_spent)."""

    def read(ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, tuple[int, int, int]]:
        corrected = aliased(XpEntry)
        entries: dict[uuid.UUID, list[tuple[str, int, str | None]]] = {}
        for character_id, kind, amount, corrects in db.execute(
            select(XpEntry.character_id, XpEntry.kind, XpEntry.amount, corrected.kind)
            .outerjoin(corrected, XpEntry.corrects_id == corrected.id)
            .where(XpEntry.character_id.in_(ids))
        ):
            entries.setdefault(character_id, []).append((kind, amount, corrects))
        return {k: earned_and_spent(v) for k, v in entries.items()}

    return request_cache.read_ahead(db, "xp_totals", character.id, read, (0, 0, 0))


# XP entries a correction can put right: XP given, by staff or (in the vault) by the player.
CORRECTABLE = ("award", "self_entered")


def award_xp(db: Session, staff: User, character: Character, amount: int, reason: str) -> XpEntry:
    entry = XpEntry(
        character_id=character.id, kind="award", amount=amount, reason=reason, entered_by=staff.id
    )
    db.add(entry)
    db.flush()
    audit.record(
        db,
        staff,
        "xp.award",
        troupe_id=character.home_troupe_id,
        character_id=character.id,
        amount=amount,
        reason=reason,
    )
    return entry


def awarded(db: Session, award: XpEntry) -> int:
    """What an award gives now: its amount with every correction to it."""
    corrections = db.scalar(
        select(func.coalesce(func.sum(XpEntry.amount), 0)).where(XpEntry.corrects_id == award.id)
    )
    return award.amount + (corrections or 0)


def correct_xp(
    db: Session, staff: User, character: Character, award: XpEntry, amount: int, reason: str
) -> XpEntry:
    """Put right a mistaken award (or self-entered XP): the award is left as
    written, and a correction entry adds the difference between what it gives
    now and `amount`."""
    if award.character_id != character.id or award.kind not in CORRECTABLE:
        raise unprocessable("Only an award can be corrected.")
    was = awarded(db, award)
    difference = amount - was
    if difference == 0:
        raise unprocessable(f"That award already gives {was} XP.")
    balance = xp_balance(db, character)
    if balance + difference < 0:
        raise conflict(
            f"{character.name} has only {balance} XP unspent, so this award can come down"
            f" by at most {balance}."
        )
    entry = XpEntry(
        character_id=character.id,
        kind="correction",
        amount=difference,
        reason=reason,
        entered_by=staff.id,
        corrects_id=award.id,
    )
    db.add(entry)
    db.flush()
    audit.record(
        db,
        staff,
        "xp.corrected",
        troupe_id=character.home_troupe_id,
        character_id=character.id,
        award=award.reason,
        was=was,
        now=amount,
        reason=reason,
    )
    return entry
