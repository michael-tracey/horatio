"""A character's sheet, purchases, XP history, and discipline dots waiting on the home troupe."""

import uuid
from datetime import date, datetime
from typing import Annotated, Any, Literal

from fastapi import HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from horatio import (
    audit,
    catch_up_xp,
    free_changes,
    free_choices,
    house_traits,
    npc_gifts,
    sheet_edits,
    sheets,
    titles,
    weakness_details,
    xp_debt,
    xp_range,
)
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import (
    AppliedHouseTrait,
    Approval,
    Character,
    Quest,
    RuleSet,
    TraitCategory,
    TraitDefinition,
    Troupe,
    User,
    XpEntry,
)
from horatio.permissions import (
    TroupeAction,
    builds_sheet,
    can_change_sheet,
    can_edit_character,
    may,
    open_to,
    playable_character,
    plays_npc,
    require_troupe_action,
    sheet_character,
    sheet_only,
    troupe_role,
    visible_character,
)
from horatio.reconciliation import unbanked_xp
from horatio.reference import AskedOut, asked_out
from horatio.rules import grants
from horatio.rules.model import FreeChoice, RuleSetData
from horatio.rules.splats import own_in_clan

router = APIRouter(prefix="/characters/{character_id}", tags=["sheets"])


class FreeOptionOut(BaseModel):
    """A trait a merit lets the player choose for free."""

    name: str
    # A merit's value; null for any other trait.
    rating: int | None
    # The player says more: a "Custom" specialisation's words, a merit's field.
    needs_detail: bool


class FreePickOut(BaseModel):
    name: str
    detail: str
    # The dots placed on it, where the merit places dots.
    amount: int


class FreeChoicesOut(BaseModel):
    """What a held merit lets the player choose for free, and what they chose
    (horatio.free_choices)."""

    grant: str
    category: str
    category_name: str
    options: list[FreeOptionOut]
    # The amounts to place, one on each of the traits chosen (4, 3, 2).
    places: list[int] | None
    # The most traits to choose, or the most points of merits to choose.
    count: int | None
    points: int | None
    # Dots that follow Morality (Walking Atrocity): how many to place now, spread over
    # the options, and the most on one. Null for any other merit.
    dots: int | None = None
    most: int | None = None
    picks: list[FreePickOut]
    # Everything it gives has been chosen.
    complete: bool
    # Why the player can no longer change the choices; null while they can.
    locked: str | None


class FreePickIn(BaseModel):
    """One of the free traits the player chooses for a merit that gives them."""

    grant: str
    name: str
    detail: str = Field(default="", max_length=200)
    # For dots placed on a trait (Ventrue Royalty: 4, 3 or 2).
    amount: int = Field(default=0, ge=0, le=10)

    def to_rules(self) -> FreeChoice:
        return FreeChoice(self.grant, self.name, self.detail, self.amount)


class FreeChoicesChange(BaseModel):
    """Replace the free traits chosen for a held merit."""

    category: str
    name: str
    detail: str = Field(default="", max_length=200)
    picks: list[FreePickIn] = Field(max_length=20)


class AppliedOut(BaseModel):
    """How staff applied a house merit or flaw (horatio.house_traits)."""

    free: bool
    # A free merit left outside the merit limit counts False.
    counts_toward_limit: bool
    reason: str


class HouseMarkOut(BaseModel):
    """A troupe's own merit or flaw, marked ★ wherever it shows."""

    house_trait_id: uuid.UUID
    troupe_id: uuid.UUID
    troupe_name: str
    # "House merit of Night Court".
    label: str
    # Where a book trait's page is: "House rule — Night Court".
    page: str
    # "staff" (given by staff only) or "building".
    availability: str
    archived: bool
    # What its effects do, in words: shown under its description.
    summary: str = ""
    # The disciplines it lets the character add in-clan, one of them.
    in_clan: list[str] = Field(default_factory=list[str])
    # Set when staff applied it; only they remove it.
    applied: AppliedOut | None = None


class SheetTraitOut(BaseModel):
    id: uuid.UUID
    category: str
    category_name: str
    group: str
    name: str
    detail: str
    rating: int | None
    free_rating: int
    # The lowest the player can take it: the rating the home troupe accepted.
    min_rating: int
    # Dots bought but waiting on the home troupe: the rating they were bought from.
    pending_from: int | None
    # Dots other traits give (negative if a flaw takes some away), and which traits.
    granted_rating: int
    granted_by: list[str]
    note: str
    # For a merit that gives free traits the player chooses: what and which.
    # Always given, but optional so a sheet made without it (in a test) still reads.
    free_choices: list[FreeChoicesOut] | None = None
    # A troupe's own merit or flaw: whose it is.
    house: HouseMarkOut | None = None
    # A power a merit opened past a check (Hard as Steel): the merit. And on the
    # merit, the powers it opened. Optional, as free_choices is.
    opened_by: str | None = None
    opened: list[str] | None = None


class XpSummary(BaseModel):
    # Below 0 while the character is in XP debt (horatio.xp_debt).
    balance: int
    earned: int
    # Net of refunds (a dot lowered, a flaw taken), so below 0 when flaws gave more
    # than has been spent (sheets.earned_and_spent).
    spent: int
    # Creation XP lost when a first home troupe accepted it: neither earned nor spent.
    lost: int = 0
    # XP debt: what the balance is below 0.
    debt: int = 0
    # Creation XP that would be lost if a first home troupe accepted it now.
    unbanked: int = 0
    # Its home troupe gives it catch-up XP on each award, being well below the XP
    # ceiling (horatio.catch_up_xp); None when it isn't catching up.
    catching_up: catch_up_xp.CatchingUp | None = None


class ApprovalOut(BaseModel):
    id: uuid.UUID
    character_id: uuid.UUID
    troupe_id: uuid.UUID
    kind: str
    status: str
    player_note: str
    staff_note: str


class TraitRefOut(BaseModel):
    category: str
    # None for any trait of the category.
    name: str | None


class ProblemOut(BaseModel):
    """A check the sheet breaks: one the troupe should look at (refuse), or a note."""

    category: str
    name: str
    strength: str
    message: str
    # The check's key in the rule set ("flaws/needs-detail"): the sheet says a missing
    # detail its own way to someone who can't fill it in (#1433). None for one that
    # isn't a check.
    key: str | None = None
    # The traits the check looks at besides its subject (Archaic: Computer, Drive…),
    # so a step that holds them can say so.
    looks_at: list[TraitRefOut] = []


class RefusalOut(BaseModel):
    """Why a trait cannot be taken."""

    message: str
    # Traits held in other categories that the refusal is because of: Computer on
    # Skills for Archaic, or the clan a clan merit is not for.
    because: list[TraitRefOut]


class LimitOut(BaseModel):
    """Points held in a category with a limit: merits held, or flaws paying XP."""

    category: str
    name: str
    used: int
    limit: int


class SheetTroupeOut(BaseModel):
    """A troupe the character is in: its home troupe, or one it visits."""

    troupe_id: uuid.UUID
    troupe_name: str
    home: bool
    # A request to make this the home troupe is waiting.
    waiting: bool
    # Titles the character holds in this troupe.
    titles: list[str]


class PendingDisciplineOut(BaseModel):
    """Dots waiting on the home troupe, or a merit or flaw asked to be added or removed
    (kind merit_flaw), which is not on the sheet until approved."""

    approval_id: uuid.UUID
    kind: str = "discipline"
    category: str = ""
    name: str
    detail: str
    from_rating: int
    to_rating: int
    # XP held; for a flaw taken on, negative: what it gives once approved.
    cost: int
    # The quest staff answered it with, once its requirements are sent.
    quest: str | None = None
    # Lowered or removed in the character's free changes (horatio.free_changes): cost
    # is the XP back, negative, or a flaw's buy-off at what it gave.
    free_change: bool = False


class ExceptionOut(BaseModel):
    """A trait held by exception (horatio.trait_exceptions)."""

    trait_id: uuid.UUID
    category: str
    name: str
    detail: str
    # The rating it was given at: raising it further is judged as normal.
    rating: int
    free: bool
    reason: str
    # The rules it sets aside for this trait.
    breaks: list[str]
    # Asked, and still "waiting" on the home troupe; "approved" by its staff; or
    # "given" by them.
    status: Literal["waiting", "approved", "given"]
    # Who approved or gave it, and when.
    by: str | None
    at: datetime | None


class PrimaryPathOut(BaseModel):
    discipline: str
    # The one the player named, else the clan's in-clan path; None until named.
    path: str | None
    # Whether that is the clan's in-clan path.
    native: bool
    # The clan's in-clan path of the discipline, if the character holds it.
    default: str | None
    # The paths held, highest first, to name one from.
    options: list[str]


class PrimaryPathChange(BaseModel):
    discipline: str
    # None un-names it.
    path: str | None


class FreeChangesOut(BaseModel):
    """The character's free changes as a new character, while they are open
    (horatio.free_changes): lowering or removing a trait refunds its full XP."""

    # "date": until `ends_at`; "games": `games_left` more games attended.
    kind: Literal["date", "games"]
    ends_at: datetime | None
    games_left: int | None
    # The traits its home troupe never refunds so.
    excluded: list[str]


class WeaknessDetailOut(BaseModel):
    """What the player names with the clan for a weakness the character carries (issue
    #1218, horatio.weakness_details): the Malkavian's derangement, the Ventrue's prey."""

    # "Malkavian weakness".
    weakness: str
    page: str | None
    asked: AskedOut
    # Its player can name it now: while the character is built, or once while empty.
    open: bool


class WeaknessDetailIn(BaseModel):
    detail: str = Field(min_length=1, max_length=200)


class InClanOut(BaseModel):
    """The clan's in-clan disciplines as they are for the character (horatio.rules.splats.
    own_in_clan): the clan's, or those a merit sets in their place, with that merit and
    its page (Infernal Acolyte, Vol. 2 Issue 1, p. 46)."""

    disciplines: list[str]
    source: str | None = None
    page: str | None = None


class SheetOut(BaseModel):
    character_id: uuid.UUID
    name: str
    status: str
    kind: str  # pc | npc
    home_troupe_id: uuid.UUID | None
    troupes: list[SheetTroupeOut]
    traits: list[SheetTraitOut]
    xp: XpSummary
    pending_approvals: list[ApprovalOut]
    pending_disciplines: list[PendingDisciplineOut]
    limits: list[LimitOut]
    problems: list[ProblemOut]
    # For each discipline learned as paths, which path is primary (MET: VTM p. 187).
    primary_paths: list[PrimaryPathOut] = []
    # Traits held by exception, oldest first.
    exceptions: list[ExceptionOut] = []
    # Its free changes as a new character, while open; None otherwise.
    free_changes: FreeChangesOut | None = None
    # What it names with the clan for its clan weakness.
    weakness_details: list[WeaknessDetailOut] = []
    # The clan's in-clan disciplines, as they are for it; None with no clan.
    in_clan: InClanOut | None = None


class TraitChange(BaseModel):
    category: str
    name: str
    detail: str = Field(default="", max_length=200)
    # Null for traits without a rating; 0 removes a rated trait.
    rating: int | None = Field(default=None, ge=0)
    note: str | None = Field(default=None, max_length=1000)
    # For a discipline dot that waits on the home troupe: who teaches it. For a trait
    # a troupe's teacher rule asks a teacher for: an NPC by name, or the character
    # of the troupe who teaches it (horatio.teaching).
    teacher: str = Field(default="", max_length=200)
    teacher_id: uuid.UUID | None = None


class ChoiceChange(BaseModel):
    category: str
    from_name: str
    to_name: str


class QuoteOut(BaseModel):
    cost: int
    from_rating: int | None
    to_rating: int | None
    basis: dict[str, Any] | None
    # A power a merit opens past a check: the merit, and what it costs through it
    # ("Hard as Steel: 20 XP").
    because: str | None = None


class ChangeOut(BaseModel):
    # XP it spent (negative: refunded), earlier buys it repriced included.
    cost: int
    sheet: SheetOut


class XpEntryOut(BaseModel):
    id: uuid.UUID
    kind: str
    amount: int
    reason: str
    entered_on: date
    trait: str | None
    detail: str | None
    from_rating: int | None
    to_rating: int | None
    # A correction: the award (or self-entered XP) it corrects. A reprice: the
    # purchase it reprices.
    corrects_id: uuid.UUID | None = None
    # An award that has been corrected: what it gives now.
    corrected_to: int | None = None
    # An award the viewer may correct.
    correctable: bool = False
    # Of what this line gave, how much went to XP debt (horatio.xp_debt); and the
    # debt left after it.
    to_debt: int = 0
    debt: int = 0


class XpAward(BaseModel):
    amount: int = Field(ge=1)
    reason: str = Field(min_length=1, max_length=500)


class XpCorrection(BaseModel):
    # What the award should give: 0 cancels it.
    amount: int = Field(ge=0)
    reason: str = Field(min_length=1, max_length=500)


def approval_out(approval: Approval) -> ApprovalOut:
    return ApprovalOut(
        id=approval.id,
        character_id=approval.character_id,
        troupe_id=approval.troupe_id,
        kind=approval.kind,
        status=approval.status,
        player_note=approval.player_note,
        staff_note=approval.staff_note,
    )


def exceptions_out(db: DbSession, character: Character) -> list[ExceptionOut]:
    held = sheets.held_by_exception(db, character)
    people = {
        p.id: p.display_name
        for p in db.scalars(
            select(User).where(User.id.in_([e.given_by for _, e in held if e.given_by]))
        )
    }
    return [
        ExceptionOut(
            trait_id=row.trait.id,
            category=row.category.key,
            name=row.definition.name,
            detail=row.trait.detail,
            rating=e.rating,
            free=e.free,
            reason=e.reason,
            breaks=[c["message"] for c in e.checks],
            status="waiting"
            if e.given_at is None
            else "approved"
            if e.approval_id is not None
            else "given",
            by=people.get(e.given_by) if e.given_by else None,
            at=e.given_at,
        )
        for row, e in held
    ]


def free_choices_out(
    db: DbSession, character: Character
) -> dict[tuple[str, str, str], list[FreeChoicesOut]]:
    """The free choices of each held merit that gives some, by trait."""
    rule_set = sheets.rules_for(db, character).rule_set
    return {
        row.key: [free_offer_out(rule_set, o) for o in offered]
        for row, offered in free_choices.held_offers(db, character)
    }


def free_offer_out(rule_set: RuleSetData, offer: free_choices.Offer) -> FreeChoicesOut:
    shape = offer.grant.picks or {}
    return FreeChoicesOut(
        grant=offer.grant.key,
        category=offer.category,
        category_name=rule_set.categories[offer.category].name,
        options=[
            FreeOptionOut(name=o.name, rating=o.rating, needs_detail=o.needs_detail)
            for o in offer.options
        ],
        places=list(shape["places"]) if "places" in shape else None,
        count=shape.get("count"),
        points=shape.get("points"),
        dots=offer.dots,
        most=shape.get("most") if offer.dots is not None else None,
        picks=[FreePickOut(name=p.name, detail=p.detail, amount=p.amount) for p in offer.picks],
        complete=offer.complete,
        locked=offer.locked,
    )


def house_marks(db: DbSession, rows: list[sheets.SheetRow]) -> dict[uuid.UUID, HouseMarkOut]:
    """The house merits and flaws among a sheet's rows, by the row's trait id."""
    found = house_traits.marks(db, [r.definition.id for r in rows if r.definition.troupe_id])
    if not found:
        return {}
    applied = {
        a.character_trait_id: a
        for a in db.scalars(
            select(AppliedHouseTrait).where(
                AppliedHouseTrait.character_trait_id.in_([r.trait.id for r in rows])
            )
        )
    }
    return {
        r.trait.id: house_mark_out(found[r.definition.id], applied.get(r.trait.id))
        for r in rows
        if r.definition.id in found
    }


def house_mark_out(mark: house_traits.Mark, applied: AppliedHouseTrait | None) -> HouseMarkOut:
    return HouseMarkOut(
        house_trait_id=mark.house_trait_id,
        troupe_id=mark.troupe_id,
        troupe_name=mark.troupe_name,
        label=mark.label,
        page=mark.page,
        availability=mark.availability,
        archived=mark.archived,
        summary=mark.summary,
        in_clan=list(mark.in_clan),
        applied=AppliedOut(
            free=applied.free,
            counts_toward_limit=applied.counts_toward_limit,
            reason=applied.reason,
        )
        if applied is not None
        else None,
    )


def sheet_out(db: DbSession, character: Character) -> SheetOut:
    floor = sheets.accepted_ratings(db, character)
    window = free_changes.window(db, character)
    if window is not None:
        # In its free changes, a trait goes down to its free dots, for its XP back.
        floor = {
            key: rating if (key[0], key[1]) in window.excluded else 0
            for key, rating in floor.items()
        }
    granting = sheets.sheet_effects(db, character).sources
    rows = sheets.sheet_rows(db, character)
    choosing = free_choices_out(db, character)
    rule_set = sheets.rules_for(db, character).rule_set
    powers = grants.opened(rule_set, [r.as_rules_trait() for r in rows])
    with_clan = weakness_details.asking(rule_set, [r.as_rules_trait() for r in rows])
    own = own_in_clan(sheets.rules_for(db, character), [r.as_rules_trait() for r in rows])
    opened_by = {key: power.source.name for key, power in powers.items()}
    opening_merits: dict[tuple[str, str, str], list[str]] = {}
    for (_, name, detail), power in powers.items():
        merit = (power.source.category, power.source.name, power.source.detail)
        opening_merits.setdefault(merit, []).append(f"{name}: {detail}" if detail else name)
    earned, spent, lost = sheets.xp_totals(db, character)
    if character.kind == "npc" and npc_gifts.left_player(db, character) is not None:
        # What it had as a player's character is kept, and not shown (#1711).
        earned, spent, lost = npc_gifts.balance_as_npc(db, character), 0, 0
    pending = sheets.pending_approvals(db, character)
    held = sheets.pending_purchases(db, character)
    held_from = {
        (d.trait_definition_id, d.detail): d.from_rating
        for a, d in held
        if a.kind in sheets.HELD_KINDS
    }
    # Merits and flaws asked of the home troupe: the player may ask to remove any but
    # those integral to the character, which asking says.
    asking = sheets.asks_home(character, "merits", by_staff=False, by_exception=None)
    questing = {
        q.id: q.name
        for q in db.scalars(
            select(Quest).where(
                Quest.id.in_([a.quest_id for a, _ in held if a.quest_id]),
                Quest.status != "draft",
            )
        )
    }
    house = house_marks(db, rows)
    joined = sheets.memberships(db, character)
    names = {
        troupe_id: name
        for troupe_id, name in db.execute(
            select(Troupe.id, Troupe.name).where(Troupe.id.in_([m.troupe_id for m in joined]))
        )
    }
    definitions = {
        d.id: (d.name, category)
        for d, category in db.execute(
            select(TraitDefinition, TraitCategory.key)
            .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
            .where(TraitDefinition.id.in_([d.trait_definition_id for _, d in held]))
        )
    }
    return SheetOut(
        character_id=character.id,
        name=character.name,
        status=character.status,
        kind=character.kind,
        home_troupe_id=character.home_troupe_id,
        troupes=sorted(
            (
                SheetTroupeOut(
                    troupe_id=m.troupe_id,
                    troupe_name=names[m.troupe_id],
                    home=m.troupe_id == character.home_troupe_id,
                    waiting=any(
                        a.troupe_id == m.troupe_id and a.kind == "home_troupe_change"
                        for a in pending
                    ),
                    titles=titles.held(db, m.troupe_id, character.id),
                )
                for m in joined
            ),
            key=lambda t: (not t.home, t.troupe_name.lower()),
        ),
        traits=[
            SheetTraitOut(
                id=r.trait.id,
                category=r.category.key,
                category_name=r.category.name,
                group=r.category.group_name,
                name=r.definition.name,
                detail=r.trait.detail,
                rating=r.trait.rating,
                free_rating=r.trait.free_rating,
                # A flaw can be bought off whatever was accepted (at a price), and
                # once accepted any merit or flaw can be asked away.
                min_rating=0
                if asking
                and r.category.key in sheets.ASKED_OF_HOME
                and r.trait.granted_rating < (r.trait.rating or 0)
                else r.trait.free_rating
                if r.category.buy_off_factor
                else max(r.trait.free_rating, floor.get(r.key, 0)),
                pending_from=held_from.get((r.definition.id, r.trait.detail)),
                granted_rating=r.trait.granted_rating,
                granted_by=granting.get(r.key, []) if r.trait.granted_rating else [],
                note=r.trait.note,
                free_choices=choosing.get(r.key, []),
                house=house.get(r.trait.id),
                opened_by=opened_by.get(r.key),
                opened=opening_merits.get(r.key, []),
            )
            for r in rows
        ],
        xp=XpSummary(
            balance=earned - spent - lost,
            earned=earned,
            spent=spent,
            lost=lost,
            debt=xp_debt.owed(earned - spent - lost),
            unbanked=unbanked_xp(db, character) if character.kind == "pc" else 0,
            catching_up=catch_up_xp.catching_up(db, character),
        ),
        # A drink reported shows on the Bonds card, to those who may know of it.
        pending_approvals=[approval_out(a) for a in pending if a.kind != "bond_drink"],
        primary_paths=[
            PrimaryPathOut(
                discipline=p.discipline,
                path=p.path,
                native=p.native,
                default=p.default,
                options=p.options,
            )
            for p in sheets.primary_paths(db, character)
        ],
        exceptions=exceptions_out(db, character),
        problems=[
            ProblemOut(
                category=v.subject.category,
                name=v.subject.full_name,
                strength=v.check.strength,
                message=v.on_sheet,
                key=v.check.key,
                looks_at=[
                    TraitRefOut(category=c, name=n)
                    for c, n in sorted(v.check.looks_at, key=lambda k: (k[0], k[1] or ""))
                ],
            )
            for v in sheets.sheet_violations(db, character)
        ]
        # An NPC's staff choose a merit's choice when they like (horatio.npcs.set_detail),
        # so one still to make is said here, beside the merit.
        + [
            ProblemOut(
                category=t.category,
                name=t.full_name,
                strength="refuse",
                message=f"Choose what {t.name} applies to.",
            )
            for t in (sheets.choices_to_make(db, character) if character.kind == "npc" else [])
        ],
        limits=[
            LimitOut(
                category=c.key,
                name=c.name,
                used=sheets.held_points(db, character, c.key),
                limit=c.points_limit,
            )
            for c in db.scalars(
                select(TraitCategory)
                .join(RuleSet, TraitCategory.rule_set_id == RuleSet.id)
                .where(RuleSet.splat == character.splat, TraitCategory.points_limit.is_not(None))
                .order_by(TraitCategory.position)
            )
            if c.points_limit is not None
        ],
        pending_disciplines=[
            PendingDisciplineOut(
                approval_id=a.id,
                kind=a.kind,
                category=definitions[d.trait_definition_id][1],
                name=definitions[d.trait_definition_id][0],
                detail=d.detail,
                from_rating=d.from_rating,
                to_rating=d.to_rating,
                cost=d.cost,
                quest=questing.get(a.quest_id) if a.quest_id else None,
                free_change=d.free_change,
            )
            for a, d in held
        ],
        free_changes=FreeChangesOut(
            kind=window.kind,
            ends_at=window.ends_at,
            games_left=window.games_left,
            excluded=sorted(name for _, name in window.excluded),
        )
        if window is not None
        else None,
        weakness_details=[
            WeaknessDetailOut(
                weakness=w.name,
                page=w.weakness.page,
                asked=asked_out(w.asked),
                open=w.asked.kept and weakness_details.open_to_name(character, w),
            )
            for w in with_clan
            if w.asked is not None
        ],
        in_clan=InClanOut(disciplines=list(own.names), source=own.source, page=own.page)
        if any(r.category.key == "clan" for r in rows)
        else None,
    )


def players_character(db: DbSession, user: User, character_id: uuid.UUID) -> Character:
    character = visible_character(db, user, character_id)
    if not can_edit_character(db, user, character):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the character's player can change it.")
    return sheets.lock_character(db, character.id)


def locked_sheet(db: DbSession, user: User, character_id: uuid.UUID) -> Character:
    """The character, for whoever reads its sheet (`sheet_character`), locked, and read
    again as it is once locked: who may change it turns on what its player may just have
    changed (the troupe it is built for, a request to join)."""
    character = sheet_character(db, user, character_id)
    return db.get_one(Character, character.id, with_for_update=True, populate_existing=True)


def changed_sheet(db: DbSession, user: User, character_id: uuid.UUID) -> Character:
    """As `players_character`, to change the character's sheet and nothing else (#1677):
    letting in the staff of the troupe it is being built for, and the custodian with
    custodian access on, too (`can_change_sheet`). Asked once it is locked, so a player
    who has just asked to join, or chosen another troupe, has shut the troupe's staff out."""
    character = locked_sheet(db, user, character_id)
    if can_edit_character(db, user, character):
        return character
    if character.status == "retired":
        raise HTTPException(status.HTTP_409_CONFLICT, "This character is retired.")
    if not can_change_sheet(db, user, character):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the character's player can change it.")
    sheets.ensure_unlocked(db, character)
    return character


def keep_change(db: DbSession, user: User, character: Character) -> None:
    """Keep a change made to the sheet, its player told if someone else made it."""
    sheet_edits.tell_player(db, user, character)
    db.commit()


def sheet_for(db: DbSession, user: User, character: Character) -> SheetOut:
    """The sheet as `user` sees it: staff who see it only as it is being built for their
    troupe (`sheet_only`) aren't told the other troupes it is in, nor what waits there."""
    found = sheet_out(db, character)
    if sheet_only(db, user, character):
        found.troupes = []
        found.pending_approvals = []
    return found


def plays_downtime(db: DbSession, user: User, character: Character) -> bool:
    """Whether `user` plays the character's downtime: its player, an NPC's running staff
    (`can_edit_character`), and the person an NPC is assigned to (#1361), who fills in
    its downtime and reads its results as a player does their own."""
    return can_edit_character(db, user, character) or plays_npc(db, user, character)


def downtime_character(db: DbSession, user: User, character_id: uuid.UUID) -> Character:
    """As `players_character`, for its downtime: letting in the person an NPC is
    assigned to as well (`plays_downtime`)."""
    character = playable_character(db, user, character_id)
    if not plays_downtime(db, user, character):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the character's player can change it.")
    return sheets.lock_character(db, character.id)


@router.get("/sheet")
def read_sheet(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> SheetOut:
    """The sheet, for whoever sees the character, the staff of the troupe it is being
    built for (#1677), and the person an NPC is assigned to (#1341), who sees it as a
    player sees their own."""
    character = db.get(Character, character_id)
    if character is None or not builds_sheet(db, user, character):
        character = playable_character(db, user, character_id)
    return sheet_for(db, user, character)


@router.post("/quote")
def quote(character_id: uuid.UUID, body: TraitChange, db: DbSession, user: CurrentUser) -> QuoteOut:
    """What a change would cost, without making it."""
    character = sheet_character(db, user, character_id)
    result, current = sheets.quote_change(
        db, character, body.category, body.name, body.detail, body.rating
    )
    definition, category = sheets.find_definition(db, character, body.category, body.name)
    if (
        result is not None
        and category.points_limit is not None
        and body.rating is not None
        and current is not None
        and body.rating > current
    ):
        result = sheets.within_points_limit(
            db, character, category, definition, body.detail, body.rating, result
        )
    return QuoteOut(
        cost=result.cost if result else 0,
        from_rating=current,
        to_rating=body.rating,
        basis=result.rule.describe() if result else None,
        because=result.opening.because if result and result.opening else None,
    )


@router.put("/traits")
def change_trait(
    character_id: uuid.UUID, body: TraitChange, db: DbSession, user: CurrentUser
) -> ChangeOut:
    character = changed_sheet(db, user, character_id)
    balance = sheets.xp_balance(db, character)
    with sheets.checked(db, character, user):
        change = sheets.set_trait(
            db,
            user,
            character,
            body.category,
            body.name,
            body.detail,
            body.rating,
            body.note,
            body.teacher,
            teacher_id=body.teacher_id,
        )
    keep_change(db, user, character)
    cost = (change.quote.cost if change.quote else 0) + change.repricing_cost
    if change.asked is not None:
        # Asked of the home troupe: what it holds now (horatio.merit_requests).
        cost = balance - sheets.xp_balance(db, character)
    return ChangeOut(cost=cost, sheet=sheet_for(db, user, character))


@router.put("/weakness-detail")
def name_weakness_detail(
    character_id: uuid.UUID, body: WeaknessDetailIn, db: DbSession, user: CurrentUser
) -> SheetOut:
    """Name what the clan's weakness asks for: the Malkavian's derangement, the
    Ventrue's prey. It can change while the character is built; once its creation is
    finished, its player names it once, while it is empty, and it is logged
    (horatio.weakness_details)."""
    character = changed_sheet(db, user, character_id)
    weakness_details.name(db, user, character, body.detail)
    keep_change(db, user, character)
    return sheet_for(db, user, character)


@router.get("/free-choices")
def free_choices_preview(
    character_id: uuid.UUID, category: str, name: str, db: DbSession, user: CurrentUser
) -> list[FreeChoicesOut]:
    """What a merit would let the player choose if the character took it now."""
    character = sheet_character(db, user, character_id)
    rule_set = sheets.rules_for(db, character).rule_set
    return [
        free_offer_out(rule_set, offer)
        for offer in free_choices.preview(db, character, category, name)
    ]


@router.put("/traits/choices")
def change_free_choices(
    character_id: uuid.UUID, body: FreeChoicesChange, db: DbSession, user: CurrentUser
) -> ChangeOut:
    """Choose, or change, the free traits a held merit gives (Ventrue Royalty's
    backgrounds), until a home troupe has accepted the character."""
    character = changed_sheet(db, user, character_id)
    with sheets.checked(db, character, user):
        free_choices.set_choices(
            db,
            character,
            body.category,
            body.name,
            body.detail,
            [p.to_rules() for p in body.picks],
        )
    audit.record(
        db,
        user,
        "sheet.free_choices",
        character_id=character.id,
        category=body.category,
        name=body.name,
        picks=len(body.picks),
    )
    keep_change(db, user, character)
    return ChangeOut(cost=0, sheet=sheet_for(db, user, character))


@router.put("/primary-path")
def name_primary_path(
    character_id: uuid.UUID, body: PrimaryPathChange, db: DbSession, user: CurrentUser
) -> SheetOut:
    """Name the primary path of a discipline, for a clan with no in-clan path."""
    character = changed_sheet(db, user, character_id)
    sheets.name_primary_path(db, user, character, body.discipline, body.path)
    keep_change(db, user, character)
    return sheet_for(db, user, character)


@router.post("/traits/change")
def change_choice(
    character_id: uuid.UUID, body: ChoiceChange, db: DbSession, user: CurrentUser
) -> ChangeOut:
    """Swap a focus (or another swappable choice) for another, for its change cost."""
    character = changed_sheet(db, user, character_id)
    with sheets.checked(db, character, user):
        cost = sheets.change_choice(
            db, user, character, body.category, body.from_name, body.to_name
        )
    keep_change(db, user, character)
    return ChangeOut(cost=cost, sheet=sheet_for(db, user, character))


@router.get("/unavailable")
def unavailable(
    character_id: uuid.UUID,
    category: str,
    db: DbSession,
    user: CurrentUser,
    as_if: Literal["sheet", "picks", "empty"] = "sheet",
    picks: Annotated[list[str] | None, Query()] = None,
) -> dict[str, str]:
    """Traits in `category` the character cannot take, and why: with the sheet as it
    is; as if the category's creation picks were `picks` (a wizard step not yet
    saved); or as if the category held nothing (what is barred whatever is chosen)."""
    character = sheet_character(db, user, character_id)
    rules = sheets.rules_for(db, character)
    if category not in rules.rule_set.categories:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"No category {category!r}.")
    return sheets.unavailable(db, character, category, as_if, picks or [])


@router.get("/refusals")
def refusals(
    character_id: uuid.UUID,
    category: str,
    db: DbSession,
    user: CurrentUser,
    as_if: Literal["sheet", "picks", "empty"] = "sheet",
    picks: Annotated[list[str] | None, Query()] = None,
    rating: Annotated[int | None, Query(ge=1, le=10)] = None,
) -> dict[str, RefusalOut]:
    """As `GET /unavailable`, with the traits held elsewhere on the sheet that each
    refusal is because of, so the wizard can point to the step that holds them. With
    `rating`, every trait of a rated category is tried at that many dots, those held
    too: where a pick of that rating clashes (Generation 3 with Thin Blooded)."""
    character = sheet_character(db, user, character_id)
    rules = sheets.rules_for(db, character)
    if category not in rules.rule_set.categories:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"No category {category!r}.")
    found = sheets.refusals(db, character, category, as_if, picks or [], at=rating)
    return {
        name: RefusalOut(
            message=r.message,
            because=[TraitRefOut(category=c, name=n) for c, n in r.because],
        )
        for name, r in found.items()
    }


@router.get("/making-room")
def making_room(
    character_id: uuid.UUID, category: str, name: str, db: DbSession, user: CurrentUser
) -> list[str]:
    """The traits chosen in `category` that `name` could swap in for, where the rules
    refuse it as things stand: what a picker offers to swap out to make room for it.
    All are tried in one request, saving nothing; the swap itself is made as a cart."""
    character = sheet_character(db, user, character_id)
    rules = sheets.rules_for(db, character)
    if (category, name) not in rules.rule_set.traits:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"No {name!r} in {category!r}.")
    return sheets.making_room(db, character, category, name)


def home_troupe_awarding(db: DbSession, user: User, character: Character) -> Troupe | None:
    """The character's home troupe, if `user` may award (and correct) its XP there."""
    if character.home_troupe_id is None:
        return None
    troupe = db.get_one(Troupe, character.home_troupe_id)
    if not open_to(user, troupe):
        return None
    role = troupe_role(db, user, troupe)
    return troupe if may(user, role, TroupeAction.AWARD_XP, troupe) else None


@router.get("/xp")
def xp_history(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> list[XpEntryOut]:
    """The character's XP history. An NPC that was a player's character keeps what it had
    then for when it is given to a player again, and doesn't show it (horatio.npc_moves)."""
    character = visible_character(db, user, character_id)
    rows = list(
        db.execute(
            select(XpEntry, TraitDefinition.name)
            .outerjoin(TraitDefinition, XpEntry.trait_definition_id == TraitDefinition.id)
            .where(XpEntry.character_id == character.id)
            .order_by(XpEntry.id)
        )
    )
    if character.kind == "npc":
        as_npc = set(npc_gifts.xp_as_npc(db, character))
        rows = [row for row in rows if row[0].id in as_npc]
    corrected: dict[uuid.UUID, int] = {}
    for e, _ in rows:
        if e.kind == "correction" and e.corrects_id is not None:
            corrected[e.corrects_id] = corrected.get(e.corrects_id, 0) + e.amount
    may_correct = home_troupe_awarding(db, user, character) is not None
    own = self_entering(db, user, character)
    paid = xp_debt.running(e.amount for e, _ in rows)
    return [
        XpEntryOut(
            id=e.id,
            kind=e.kind,
            amount=e.amount,
            reason=e.reason,
            entered_on=e.entered_on,
            trait=trait_name,
            detail=e.detail,
            from_rating=e.from_rating,
            to_rating=e.to_rating,
            corrects_id=e.corrects_id,
            corrected_to=e.amount + corrected[e.id] if e.id in corrected else None,
            correctable=(may_correct and e.kind in sheets.CORRECTABLE)
            or (own and e.kind == "self_entered"),
            to_debt=debt.to_debt,
            debt=debt.debt,
        )
        for (e, trait_name), debt in zip(rows, paid, strict=True)
    ]


@router.post("/xp/{entry_id}/correction", status_code=status.HTTP_201_CREATED)
def correct_xp(
    character_id: uuid.UUID,
    entry_id: uuid.UUID,
    body: XpCorrection,
    db: DbSession,
    user: CurrentUser,
) -> XpEntryOut:
    """Correct a mistaken award with a new entry; the award itself is left as written.
    Whoever may award the character XP may correct it, and a player their own
    self-entered XP while the character has no home troupe."""
    character = visible_character(db, user, character_id)
    award = db.get(XpEntry, entry_id)
    if award is None or award.character_id != character.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such entry.")
    own = award.kind == "self_entered" and self_entering(db, user, character)
    if not own and home_troupe_awarding(db, user, character) is None:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Only the home troupe's staff correct its experience."
        )
    if own:
        character = players_character(db, user, character_id)
        sheets.ensure_unlocked(db, character)
    entry = sheets.correct_xp(db, user, character, award, body.amount, body.reason)
    db.commit()
    return XpEntryOut(
        id=entry.id,
        kind=entry.kind,
        amount=entry.amount,
        reason=entry.reason,
        entered_on=entry.entered_on,
        trait=None,
        detail=None,
        from_rating=None,
        to_rating=None,
        corrects_id=award.id,
    )


def self_entering(db: DbSession, user: User, character: Character) -> bool:
    """Whether `user` may add XP to the character themselves: its player, while it
    has no home troupe."""
    return (
        character.kind == "pc"
        and character.home_troupe_id is None
        and character.status == "active"
        and can_edit_character(db, user, character)
    )


@router.post("/xp/self-entered", status_code=status.HTTP_201_CREATED)
def add_self_entered_xp(
    character_id: uuid.UUID, body: XpAward, db: DbSession, user: CurrentUser
) -> XpEntryOut:
    """A player adds XP to their own character while it has no home troupe, such
    as for one played elsewhere. The troupe it asks to join accepts or removes it."""
    character = players_character(db, user, character_id)
    sheets.ensure_unlocked(db, character)
    entry = xp_range.add_self_entered(db, user, character, body.amount, body.reason.strip())
    db.commit()
    return XpEntryOut(
        id=entry.id,
        kind=entry.kind,
        amount=entry.amount,
        reason=entry.reason,
        entered_on=entry.entered_on,
        trait=None,
        detail=None,
        from_rating=None,
        to_rating=None,
    )


@router.post("/xp", status_code=status.HTTP_201_CREATED)
def award_xp(
    character_id: uuid.UUID, body: XpAward, db: DbSession, user: CurrentUser
) -> XpEntryOut:
    """Storytellers and assistant storytellers of the character's home troupe award XP."""
    character = visible_character(db, user, character_id)
    if character.home_troupe_id is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Only a home troupe's staff award XP.")
    troupe = db.get_one(Troupe, character.home_troupe_id)
    require_troupe_action(db, user, troupe, TroupeAction.AWARD_XP)
    entry = sheets.award_xp(db, user, character, body.amount, body.reason)
    db.commit()
    return XpEntryOut(
        id=entry.id,
        kind=entry.kind,
        amount=entry.amount,
        reason=entry.reason,
        entered_on=entry.entered_on,
        trait=None,
        detail=None,
        from_rating=None,
        to_rating=None,
    )


@router.delete("/disciplines/{approval_id}", status_code=status.HTTP_204_NO_CONTENT)
def withdraw_discipline(
    character_id: uuid.UUID, approval_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> None:
    """Take back discipline dots still waiting on the home troupe, or a merit or flaw
    request, and get the XP back."""
    character = changed_sheet(db, user, character_id)
    waiting = next(
        (a for a, _ in sheets.pending_purchases(db, character) if a.id == approval_id), None
    )
    if waiting is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such request is waiting.")
    sheets.withdraw(db, user, waiting)
    keep_change(db, user, character)
