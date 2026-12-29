"""The approvals queue storytellers and assistant storytellers work from."""

import uuid
from datetime import date, datetime
from typing import Literal

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from horatio import (
    bonds,
    book_traits,
    clan_merits,
    diablerie,
    embrace,
    free_choices,
    house_traits,
    merit_requests,
    pictures,
    sheets,
    social_age,
    teaching,
    trait_exceptions,
    weakness_details,
    xp_range,
)
from horatio.api.routing import APIRouter
from horatio.api.sheets import ApprovalOut, approval_out
from horatio.api.trait_exceptions import (
    DiablerieEffectsOut,
    DiablerieEffectsPlanOut,
    effects_out,
    plan_out,
)
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import (
    Approval,
    Character,
    CharacterTrait,
    DisciplinePurchase,
    HomeTroupeChange,
    Quest,
    TraitCategory,
    TraitDefinition,
    Troupe,
    User,
)
from horatio.permissions import TroupeAction, require_troupe_action
from horatio.reconciliation import allowed_settlements, items_for

router = APIRouter(tags=["approvals"])


class ReconciliationOut(BaseModel):
    id: uuid.UUID
    trait: str
    category: str | None
    pool_rating: int | None
    detail: str
    difference: str
    rating: int
    old_cost: int
    new_cost: int | None
    proposed_settlement: str
    settlement: str | None
    allowed_settlements: list[str]
    # Extra creation picks the troupe gives, rather than a difference in one trait.
    extra: bool


class TeachingOut(BaseModel):
    """Who teaches a purchase a troupe's teacher rule asked a teacher for
    (horatio.teaching), and the teacher's Willpower."""

    teacher: str
    # A character of the troupe; false for an NPC known only by the name given.
    in_troupe: bool
    # Downtime actions learning takes, owed when approved.
    actions: int
    willpower: int
    games: int
    months: int = 0
    one_by_one: bool = False
    # not_needed | asked | spent | refused | given_back | ended
    status: str


class DisciplineOut(BaseModel):
    # The trait's category: "disciplines", or "merits" or "flaws" for a merit or
    # flaw request.
    category: str = ""
    name: str
    detail: str
    from_rating: int
    to_rating: int
    cost: int
    teacher: str
    # A troupe's own merit or flaw: "House merit of Night Court", shown with a ★.
    house: str | None = None
    # A trait lowered or removed in the character's free changes (horatio.free_changes),
    # for its full XP back.
    free_change: bool = False
    # A troupe's teacher rule asked a teacher for it.
    teaching: TeachingOut | None = None


class ExceptionAskOut(BaseModel):
    """A trait asked for by exception: the rules it breaks, why, and whether free."""

    breaks: list[str]
    reason: str
    free: bool
    # What it costs at the normal price, where the rules price it.
    normal_cost: int | None
    # The locks on a trait chosen at creation only it sets aside, in words:
    # "Chosen after creation, by exception."
    set_aside: list[str] = []
    # For a bloodline merit: the bloodline approving makes the character's clan.
    bloodline: str | None = None


class DiablerieAskOut(BaseModel):
    """A diablerie a player says they committed: when, and what recording it does."""

    committed_on: date
    note: str
    # Staff only (this queue is theirs): who was diablerized, once they have said.
    victim: str
    # While it waits: what recording it would do, as the form fills it in.
    plan: DiablerieEffectsPlanOut | None = None
    # Once approved: what it did.
    done: DiablerieEffectsOut | None = None


class ApprovalQuestOut(BaseModel):
    """The quest a request was answered with."""

    id: uuid.UUID
    name: str
    # draft | active | completed | failed | closed
    status: str


class QuestSuggestionOut(BaseModel):
    """What the quest builder starts from, answering a merit or flaw request."""

    name: str
    objective: str
    category: Literal["simple", "complex", "epic"]
    difficulty: int


class XpReviewOut(BaseModel):
    """A joining character's XP against the troupe's floor and ceiling: as it
    stands while the request waits, and what was done once it is decided."""

    # XP given: awards, self-entered XP and corrections, not what flaws pay back.
    given: int
    # The part of it the player entered themselves.
    self_entered: int
    floor: int
    ceiling: int
    # The player asked to be topped up to the floor.
    top_up_asked: bool
    # Built for the troupe at its New Character Incentive: not topped up to the floor.
    incentive: bool = False
    # Once decided:
    self_entered_removed: int | None = None
    topped_up: int | None = None
    above_ceiling_removed: int | None = None
    extra: int | None = None


class LockedOut(BaseModel):
    """A trait accepting the character fixes, such as Generation, at the rating it
    is accepted at."""

    name: str
    rating: int | None
    # For Generation: the generation that rating gives, 12 for the 12th (None
    # for one thin-blooded).
    generation: int | None = None


class FreeChoicesSummaryOut(BaseModel):
    """The free traits a joining character's player chose for a merit, for staff to
    confirm by accepting it."""

    merit: str
    # What they chose, as "Resources 4" or "Lore: Giovanni".
    picks: list[str]
    # Everything the merit gives has been chosen.
    complete: bool


class BondAskOut(BaseModel):
    """A drink a player reported, or a meeting (#665), for staff to approve
    (horatio.bonds)."""

    # drink | meeting
    kind: str = "drink"
    thrall: str
    regnant: str
    # Which side the reporting player's character is on.
    reported_as: str
    night: date
    # game | downtime
    source: str
    # Why approving it would be refused now, such as a full bond to someone else.
    refused: str | None
    # What the troupe's Tremere weakness does to a bond between the two, if anything
    # (#1145), so staff aren't surprised by what approving it does.
    weakness: str = ""


class QueuedApproval(ApprovalOut):
    character_name: str
    # The character's picture (horatio.pictures) and clan, for its placeholder.
    picture: str | None
    clan: str | None
    # Its social age (Neonate, Ancilla, Elder), or what it is without one (Ghoul).
    age: str = ""
    # Its player's name; None for an NPC.
    player_name: str | None = None
    # When it was asked.
    asked_at: datetime | None = None
    # For a discipline: the dots bought and what they cost. For a change held for
    # review or asked by exception, the same.
    discipline: DisciplineOut | None
    # For an exception: the rules it breaks, why, and whether it is asked free.
    exception: ExceptionAskOut | None = None
    # For a diablerie a player asked to record.
    diablerie: DiablerieAskOut | None = None
    # For a drink of vampire blood a player reported.
    bond: BondAskOut | None = None
    # For a home troupe change: each difference and how it is to be settled.
    reconciliation: list[ReconciliationOut]
    # For a player character's home troupe change: its XP against the floor and ceiling.
    xp: XpReviewOut | None = None
    # For a first home troupe request still waiting: the traits accepting it fixes.
    locks: list[LockedOut] = []
    # For a home troupe request still waiting: the free traits the player chose.
    free_choices: list[FreeChoicesSummaryOut] = []
    # For a home troupe request still waiting: the traits the character holds that the
    # troupe bans (horatio.book_traits), which accepting it brings in.
    banned: list[str] = []
    # For a merit or flaw request: the quest staff answered it with, if they did.
    quest: ApprovalQuestOut | None = None
    # For a merit or flaw request still waiting, while the troupe runs quests and none
    # answers it yet: the quest to start building from.
    quest_suggestion: QuestSuggestionOut | None = None


class SettlementOverride(BaseModel):
    item_id: uuid.UUID
    settlement: Literal[
        "keep_price",
        "pay_difference",
        "refund_difference",
        "remove_and_refund",
        "pay_for_dots",
        "remove_dots",
        "add_free_dots",
    ]


class XpDecision(BaseModel):
    """Home troupe changes only: what to do about the character's XP as it joins."""

    # Accept or remove the XP its player entered themselves.
    self_entered: Literal["keep", "remove"] = "keep"
    # Below the floor: top it up or not; None goes with the player's choice.
    top_up: bool | None = None
    # Above the ceiling: keep it, or take away what is above.
    above_ceiling: Literal["keep", "remove"] = "keep"
    # More XP for this character, such as for a returning player, and why.
    extra: int = Field(default=0, ge=0, le=10000)
    extra_reason: str = Field(default="", max_length=500)


class DiablerieDecision(BaseModel):
    """A diablerie only: what staff change from the form's fill-in when approving."""

    victim: str | None = Field(default=None, max_length=200)
    humanity_lowered: int | None = Field(default=None, ge=0, le=10)
    beast_traits: int | None = Field(default=None, ge=0, le=5)


class Decision(BaseModel):
    note: str = ""
    # Exceptions asked free only: approve, but charge the XP at the normal price.
    at_cost: bool = False
    # Home troupe changes only: settle these differences differently from the player's proposal.
    settlements: list[SettlementOverride] = []
    xp: XpDecision | None = None
    diablerie: DiablerieDecision | None = None


def reconciliation_out(db: DbSession, approval: Approval) -> list[ReconciliationOut]:
    if approval.kind != "home_troupe_change":
        return []
    character = db.get_one(Character, approval.character_id)
    return [
        ReconciliationOut(
            id=item.id,
            trait=(
                db.get_one(TraitDefinition, item.trait_definition_id).name
                if item.trait_definition_id
                else item.detail
            ),
            category=item.pool_category,
            pool_rating=item.pool_rating,
            detail=item.detail if item.trait_definition_id else "",
            difference=item.difference,
            rating=item.rating,
            old_cost=item.old_cost,
            new_cost=item.new_cost,
            proposed_settlement=item.proposed_settlement,
            settlement=item.settlement,
            extra=item.difference == "creation_differs" and item.trait_definition_id is None,
            allowed_settlements=list(allowed_settlements(db, approval, item, character))
            if approval.status == "pending"
            else [],
        )
        for item in items_for(db, approval)
    ]


def xp_review_out(db: DbSession, approval: Approval, character: Character) -> XpReviewOut | None:
    if approval.kind != "home_troupe_change" or character.kind != "pc":
        return None
    change = db.scalars(
        select(HomeTroupeChange).where(HomeTroupeChange.approval_id == approval.id)
    ).one()
    if change.xp_review is not None:
        return XpReviewOut(**change.xp_review)
    if approval.status != "pending":
        # Decided before floors and ceilings were kept.
        return None
    troupe = db.get_one(Troupe, approval.troupe_id)
    return XpReviewOut(**xp_range.review(db, character, troupe, change.top_up).as_record())


def locks_out(db: DbSession, approval: Approval, character: Character) -> list[LockedOut]:
    if (
        approval.kind != "home_troupe_change"
        or approval.status != "pending"
        or character.kind != "pc"
        or sheets.ever_accepted(db, character)
    ):
        return []
    rule_set = sheets.rules_for(db, character).rule_set
    rows = sheets.sheet_rows(db, character)
    return [
        LockedOut(
            name=r.definition.name,
            rating=r.trait.rating,
            generation=embrace.generation_of(rows)
            if r.category.key == "backgrounds" and r.definition.name == embrace.GENERATION
            else None,
        )
        for r in rows
        if sheets.locks_at(rule_set, r.category.key, r.definition.name) == "accepted"
    ]


def free_choices_out(
    db: DbSession, approval: Approval, character: Character
) -> list[FreeChoicesSummaryOut]:
    if (
        approval.kind != "home_troupe_change"
        or approval.status != "pending"
        or character.kind != "pc"
    ):
        return []
    found: list[FreeChoicesSummaryOut] = []
    for row, offered in free_choices.held_offers(db, character):
        found.append(
            FreeChoicesSummaryOut(
                merit=row.definition.name,
                picks=[
                    " ".join(
                        part
                        for part in (
                            f"{p.name}: {p.detail}" if p.detail else p.name,
                            str(p.amount) if p.amount else "",
                        )
                        if part
                    )
                    for o in offered
                    for p in o.picks
                ],
                complete=all(o.complete for o in offered),
            )
        )
    return found


def exception_out(db: DbSession, approval: Approval) -> ExceptionAskOut | None:
    if approval.kind != "exception":
        return None
    asked = trait_exceptions.asked_for(db, approval)
    if asked is None:
        return None
    trait = db.get(CharacterTrait, asked.character_trait_id)
    definition = db.get(TraitDefinition, trait.trait_definition_id) if trait else None
    character = db.get_one(Character, approval.character_id)
    return ExceptionAskOut(
        breaks=trait_exceptions.rules_broken(asked.checks),
        reason=asked.reason,
        free=asked.free,
        normal_cost=asked.normal_cost,
        set_aside=trait_exceptions.set_aside(asked.checks),
        bloodline=clan_merits.joins_bloodline(db, character, definition.name)
        if definition is not None and approval.status == "pending"
        else None,
    )


def bond_out(db: DbSession, approval: Approval) -> BondAskOut | None:
    if approval.kind != bonds.APPROVAL_KIND:
        return None
    report = bonds.report_for_approval(db, approval)
    if report is None:
        return None
    thrall, regnant = bonds.report_parties(db, report)
    troupe = db.get_one(Troupe, report.troupe_id)
    return BondAskOut(
        kind=report.kind,
        thrall=thrall.shown,
        regnant=regnant.shown,
        reported_as=report.reported_as,
        night=report.night,
        source=report.source,
        refused=bonds.immune_to(db, troupe, thrall, regnant)
        if report.status == "pending" and report.kind == "drink"
        else None,
        weakness=bonds.weakness_line(
            bonds.weakness_for(db, troupe, thrall, regnant), thrall, regnant
        )
        if report.status == "pending" and report.kind == "drink"
        else "",
    )


def diablerie_out(db: DbSession, approval: Approval) -> DiablerieAskOut | None:
    if approval.kind != "diablerie":
        return None
    asked = diablerie.asked_for(db, approval)
    if asked is None:
        return None
    character = db.get_one(Character, approval.character_id)
    plan = (
        plan_out(db, character, diablerie.plan_for(db, character))
        if approval.status == "pending"
        else None
    )
    return DiablerieAskOut(
        committed_on=asked.committed_on,
        note=asked.note,
        victim=asked.victim,
        plan=plan,
        done=effects_out(asked.outcome),
    )


def discipline_out(db: DbSession, approval: Approval) -> DisciplineOut | None:
    if approval.kind not in sheets.PURCHASE_KINDS:
        return None
    found = db.execute(
        select(DisciplinePurchase, TraitDefinition.name, TraitCategory.key)
        .join(TraitDefinition, DisciplinePurchase.trait_definition_id == TraitDefinition.id)
        .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
        .where(DisciplinePurchase.approval_id == approval.id)
    ).one()
    bought, name, category = found
    mark = house_traits.marks(db, [bought.trait_definition_id]).get(bought.trait_definition_id)
    return DisciplineOut(
        category=category,
        name=name,
        detail=bought.detail,
        from_rating=bought.from_rating,
        to_rating=bought.to_rating,
        cost=bought.cost,
        teacher=bought.teacher,
        house=mark.label if mark is not None else None,
        free_change=bought.free_change,
        teaching=teaching_out(db, approval),
    )


def teaching_out(db: DbSession, approval: Approval) -> TeachingOut | None:
    found = teaching.of_approval(db, approval)
    if found is None:
        return None
    return TeachingOut(
        teacher=found.teacher_name,
        in_troupe=found.teacher_id is not None,
        actions=found.actions,
        willpower=found.willpower,
        games=found.games,
        months=found.months,
        one_by_one=found.one_by_one,
        status=found.status,
    )


def quest_out(db: DbSession, approval: Approval) -> ApprovalQuestOut | None:
    quest = db.get(Quest, approval.quest_id) if approval.quest_id else None
    if quest is None:
        return None
    return ApprovalQuestOut(id=quest.id, name=quest.name, status=quest.status)


def quest_suggestion_out(
    db: DbSession, approval: Approval, troupe: Troupe
) -> QuestSuggestionOut | None:
    if not troupe.quests_enabled or merit_requests.can_answer_with_quest(db, approval):
        return None
    found = merit_requests.suggestion(db, approval)
    return QuestSuggestionOut(
        name=found.name,
        objective=found.objective,
        category=found.category,
        difficulty=found.difficulty,
    )


@router.get("/troupes/{troupe_id}/approvals")
def troupe_approvals(
    troupe_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
    state: Literal["pending", "approved", "declined", "withdrawn"] = "pending",
    kind: Literal[
        "home_troupe_change",
        "discipline",
        "review",
        "exception",
        "diablerie",
        "merit_flaw",
        "bond_drink",
    ]
    | None = None,
) -> list[QueuedApproval]:
    """The troupe's requests in one state, oldest first: of one kind, if given."""
    troupe = db.get(Troupe, troupe_id)
    if troupe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such troupe.")
    require_troupe_action(db, user, troupe, TroupeAction.APPROVE_CHANGES)
    query = (
        select(Approval, Character)
        .join(Character, Approval.character_id == Character.id)
        .where(Approval.troupe_id == troupe.id, Approval.status == state)
        .order_by(Approval.id)
    )
    if kind is not None:
        query = query.where(Approval.kind == kind)
    if not bonds.tracked(troupe):
        query = query.where(Approval.kind != bonds.APPROVAL_KIND)
    rows = list(db.execute(query))
    standing = social_age.standings(db, list({c.id for _, c in rows}))
    players = {c.player_id for _, c in rows if c.kind == "pc"}
    player_names = {
        user_id: name
        for user_id, name in db.execute(
            select(User.id, User.display_name).where(User.id.in_(players))
        )
    }
    return [
        QueuedApproval(
            **approval_out(a).model_dump(),
            character_name=c.name,
            picture=pictures.picture_url(c.id, c.picture_id),
            clan=standing[c.id].clan,
            age=standing[c.id].age,
            player_name=player_names.get(c.player_id) if c.kind == "pc" else None,
            asked_at=a.created_at,
            discipline=discipline_out(db, a),
            exception=exception_out(db, a),
            diablerie=diablerie_out(db, a),
            bond=bond_out(db, a),
            reconciliation=reconciliation_out(db, a),
            xp=xp_review_out(db, a, c),
            locks=locks_out(db, a, c),
            free_choices=free_choices_out(db, a, c),
            banned=book_traits.banned_held(db, troupe.id, c)
            if a.kind == "home_troupe_change" and a.status == "pending"
            else [],
            quest=quest_out(db, a),
            quest_suggestion=quest_suggestion_out(db, a, troupe),
        )
        for a, c in rows
    ]


def decide(
    approval_id: uuid.UUID, approve: bool, body: Decision, db: DbSession, user: CurrentUser
) -> ApprovalOut:
    approval = db.get(Approval, approval_id)
    if approval is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such request.")
    troupe = db.get_one(Troupe, approval.troupe_id)
    require_troupe_action(db, user, troupe, TroupeAction.APPROVE_CHANGES)
    sheets.decide(
        db,
        user,
        approval,
        approve,
        body.note,
        {o.item_id: o.settlement for o in body.settlements},
        xp_range.Decision(**body.xp.model_dump()) if body.xp else None,
        at_cost=body.at_cost,
        diablerie=diablerie.Adjust(
            body.diablerie.victim, body.diablerie.humanity_lowered, body.diablerie.beast_traits
        )
        if body.diablerie
        else None,
    )
    db.commit()
    return approval_out(approval)


class ClanDerangementOut(BaseModel):
    """A character whose Derangement flaw may be their clan weakness's derangement,
    which gives no flaw XP (issue #1218, horatio.weakness_details.to_check)."""

    character_id: uuid.UUID
    character_name: str
    clan: str
    # "Malkavian weakness".
    weakness: str
    # The derangement named with the clan; "" until it is.
    named: str
    # Each Derangement flaw on the sheet, by its detail.
    flaws: list[str]


@router.get("/troupes/{troupe_id}/clan-derangements")
def clan_derangements(
    troupe_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[ClanDerangementOut]:
    """The troupe's Malkavians and Ravnos whose Derangement flaw may really be their
    clan's: the clan's derangement isn't named yet, or a flaw is named the same."""
    troupe = db.get(Troupe, troupe_id)
    if troupe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such troupe.")
    require_troupe_action(db, user, troupe, TroupeAction.APPROVE_CHANGES)
    return [
        ClanDerangementOut(
            character_id=c.character_id,
            character_name=c.character_name,
            clan=c.clan,
            weakness=c.weakness,
            named=c.named,
            flaws=list(c.flaws),
        )
        for c in weakness_details.to_check(db, troupe)
    ]


@router.post("/approvals/{approval_id}/approve")
def approve(
    approval_id: uuid.UUID, body: Decision, db: DbSession, user: CurrentUser
) -> ApprovalOut:
    return decide(approval_id, True, body, db, user)


@router.post("/approvals/{approval_id}/decline")
def decline(
    approval_id: uuid.UUID, body: Decision, db: DbSession, user: CurrentUser
) -> ApprovalOut:
    return decide(approval_id, False, body, db, user)
