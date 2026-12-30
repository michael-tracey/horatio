"""Teacher rules (horatio.teaching): a troupe's storytellers make them in the Settings at
the top of Characters › Approvals; a player buying a trait one is about chooses a teacher; the
teacher's player confirms spending Willpower on it."""

import uuid
from datetime import date, datetime
from typing import Any, Literal

from fastapi import HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from horatio import sheets, teaching
from horatio.api.downtimes import staff_troupe
from horatio.api.house_rules import house_splat
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import Character, TeacherRule, Teaching, Troupe, User
from horatio.permissions import TroupeAction, playable_character, sheet_character
from horatio.rules.model import SheetTrait
from horatio.rules.teachers import TeacherRuleData, TeacherRuleProblem, check_rule, describe

router = APIRouter(tags=["house rules"])


class TeacherRuleIn(BaseModel):
    splat: str = "vampire"
    # Which traits: a category, and in it these traits (`names`) or the names
    # starting with `name_prefix`; neither for every trait of the category.
    category: str = Field(min_length=1, max_length=100)
    names: list[str] = Field(default_factory=list[str], max_length=50)
    name_prefix: str | None = Field(default=None, max_length=200)
    # For whom: a condition from the house checks' blocks; null for everyone.
    condition: dict[str, Any] | None = None
    # When: only once creation is finished (false), or always.
    always: bool = False
    # What the teacher holds: the trait at the rating bought ("same"), or at `rating`.
    holds: Literal["same", "rating"] = "same"
    rating: int | None = Field(default=None, ge=1, le=10)
    # Downtime actions learning takes.
    actions: int = Field(default=0, ge=0, le=5)
    # Willpower the teacher spends, and the games they attend before it returns.
    willpower: int = Field(default=0, ge=0, le=5)
    games: int = Field(default=0, ge=0, le=12)
    # Calendar months that must pass as well, whichever is longer.
    months: int = Field(default=0, ge=0, le=12)

    def to_data(self, rule_id: object = "draft") -> TeacherRuleData:
        return TeacherRuleData(
            id=str(rule_id),
            splat=self.splat,
            category=self.category,
            names=tuple(dict.fromkeys(n for n in self.names if n)),
            name_prefix=self.name_prefix or None,
            condition=self.condition or None,
            always=self.always,
            holds=self.holds,
            rating=self.rating if self.holds == "rating" else None,
            actions=self.actions,
            willpower=self.willpower,
            games=self.games if self.willpower else 0,
            months=self.months if self.willpower else 0,
        )


class TeacherRuleOut(TeacherRuleIn):
    id: uuid.UUID
    # The rule in plain words.
    text: str
    # Why the rules cannot use it now (a trait the book has since lost), or None.
    problem: str | None


class TeacherRulePreviewOut(BaseModel):
    text: str
    # Why it cannot be saved as it is, or None.
    problem: str | None


def rule_out(db: DbSession, troupe: Troupe, row: TeacherRule) -> TeacherRuleOut:
    data = teaching.rule_data(row)
    problem = teaching.problem_of(db, troupe, data)
    return TeacherRuleOut(
        id=row.id,
        splat=row.splat,
        category=row.category,
        names=list(row.names),
        name_prefix=row.name_prefix,
        condition=row.condition,
        always=row.always,
        holds=data.holds,
        rating=row.rating,
        actions=row.actions,
        willpower=row.willpower,
        games=row.games,
        months=row.months,
        text=teaching.text_of(db, troupe, data) if problem is None else row.category,
        problem=problem,
    )


def troupe_rule(db: DbSession, troupe: Troupe, rule_id: uuid.UUID) -> TeacherRule:
    row = teaching.row_of(db, troupe, rule_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such rule.")
    return row


@router.get("/troupes/{troupe_id}/teacher-rules")
def list_teacher_rules(
    troupe_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[TeacherRuleOut]:
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.VIEW_MEMBER_CHARACTERS)
    return [rule_out(db, troupe, r) for r in teaching.rule_rows(db, troupe.id)]


@router.post("/troupes/{troupe_id}/teacher-rules", status_code=status.HTTP_201_CREATED)
def add_teacher_rule(
    troupe_id: uuid.UUID, body: TeacherRuleIn, db: DbSession, user: CurrentUser
) -> TeacherRuleOut:
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_HOUSE_RULES)
    house_splat(db, troupe.id, body.splat)
    row = teaching.create(db, user, troupe, body.to_data())
    db.commit()
    return rule_out(db, troupe, row)


@router.put("/troupes/{troupe_id}/teacher-rules/{rule_id}")
def change_teacher_rule(
    troupe_id: uuid.UUID, rule_id: uuid.UUID, body: TeacherRuleIn, db: DbSession, user: CurrentUser
) -> TeacherRuleOut:
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_HOUSE_RULES)
    house_splat(db, troupe.id, body.splat)
    row = troupe_rule(db, troupe, rule_id)
    teaching.change(db, user, troupe, row, body.to_data(row.id))
    db.commit()
    return rule_out(db, troupe, row)


@router.delete(
    "/troupes/{troupe_id}/teacher-rules/{rule_id}", status_code=status.HTTP_204_NO_CONTENT
)
def remove_teacher_rule(
    troupe_id: uuid.UUID, rule_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> Response:
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_HOUSE_RULES)
    teaching.delete(db, user, troupe, troupe_rule(db, troupe, rule_id))
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/troupes/{troupe_id}/teacher-rules/preview")
def preview_teacher_rule(
    troupe_id: uuid.UUID, body: TeacherRuleIn, db: DbSession, user: CurrentUser
) -> TeacherRulePreviewOut:
    """The rule as it is being made, in plain words; or why it cannot be saved as it
    is. Nothing is saved."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_HOUSE_RULES)
    house_splat(db, troupe.id, body.splat)
    data = body.to_data()
    rule_set = teaching.rule_set_of(db, troupe, data.splat)
    try:
        check_rule(data, rule_set)
    except TeacherRuleProblem as problem:
        return TeacherRulePreviewOut(text="", problem=str(problem))
    return TeacherRulePreviewOut(text=describe(data, rule_set), problem=None)


# --- a character's purchases ---------------------------------------------------------


class TeacherRuleBriefOut(BaseModel):
    """A teacher rule that applies to the character now: what it is about."""

    id: uuid.UUID
    category: str
    names: list[str]
    name_prefix: str | None
    text: str


class TeacherChoiceOut(BaseModel):
    id: uuid.UUID
    name: str
    # pc | npc
    kind: str


class TeacherOptionsOut(BaseModel):
    """A purchase needs a teacher: the rule, and who in the troupe could teach it."""

    rule: str
    # The rating the teacher must hold.
    rating: int
    # Willpower the teacher spends, and the games and months before it returns: all
    # together, or each after the one before.
    willpower: int
    games: int
    months: int = 0
    one_by_one: bool = False
    # The teacher must have it in-clan: the book's rule for out-of-clan disciplines.
    in_clan: bool = False
    candidates: list[TeacherChoiceOut]


@router.get("/characters/{character_id}/teacher-rules")
def character_teacher_rules(
    character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[TeacherRuleBriefOut]:
    """The troupe's teacher rules that apply to the character as its sheet stands
    (who it is, whether creation is finished), for the sheet to ask for a teacher
    before adding a trait one is about. The purchase itself is judged again."""
    character = sheet_character(db, user, character_id)
    troupe_id = teaching.asks_teachers(character)
    if troupe_id is None:
        return []
    rows = teaching.rule_rows(db, troupe_id, character.splat)
    if not rows:
        return []
    troupe = db.get_one(Troupe, troupe_id)
    sheet = [r.as_rules_trait() for r in sheets.sheet_rows(db, character)]
    context = sheets.check_context(db, character, sheet)
    found: list[TeacherRuleBriefOut] = []
    for row in rows:
        data = teaching.rule_data(row)
        subject = SheetTrait(data.category, data.names[0] if data.names else "", 1)
        if teaching.problem_of(db, troupe, data) is None and data.applies(sheet, subject, context):
            found.append(
                TeacherRuleBriefOut(
                    id=row.id,
                    category=row.category,
                    names=list(row.names),
                    name_prefix=row.name_prefix,
                    text=teaching.text_of(db, troupe, data),
                )
            )
    return found


@router.get("/characters/{character_id}/teachers")
def teacher_options(
    character_id: uuid.UUID,
    category: str,
    name: str,
    db: DbSession,
    user: CurrentUser,
    rating: int = 1,
    detail: str = "",
    current: int = 0,
) -> TeacherOptionsOut | None:
    """Whether buying the trait from `current` to `rating` needs a teacher here, and
    the troupe's characters who qualify; null if it needs none."""
    character = sheet_character(db, user, character_id)
    try:
        definition, _ = sheets.find_definition(db, character, category, name)
    except HTTPException:
        return None
    need = teaching.need_for(db, character, category, definition.name, detail, current, rating)
    if need is None:
        return None
    return TeacherOptionsOut(
        rule=need.text,
        rating=need.rating,
        willpower=need.willpower,
        games=need.rule.games,
        months=need.rule.months,
        one_by_one=need.rule.book,
        in_clan=need.rule.book,
        candidates=[
            TeacherChoiceOut(id=c.id, name=c.name, kind=c.kind)
            for c in teaching.holders(
                db,
                character,
                category,
                definition.name,
                detail,
                need.rating,
                in_clan=need.rule.book,
            )
        ],
    )


# --- the teacher -----------------------------------------------------------------------


class TeachingAskOut(BaseModel):
    """A purchase asking the character to teach it, at the cost of its Willpower."""

    id: uuid.UUID
    # "Teaching Firearms 2 to Elmer (Nick)", naming a PC student's player (#1131).
    what: str
    student: str
    # That player, whose name in `what` links to their profile; None for an NPC student.
    student_player_id: uuid.UUID | None
    student_player: str | None
    willpower: int
    games: int
    months: int = 0
    one_by_one: bool = False


class TeachingLentOut(BaseModel):
    """Willpower out for one teaching."""

    id: uuid.UUID
    # "Potence 3 to Elmer".
    what: str
    # How much is still out, of how much was spent, and when.
    out: int
    spent: int
    spent_at: datetime
    # When the next is back: "back after 2 more games, and not before 28 January 2027".
    back: str
    games_left: int
    not_before: date | None


class TeachingOut(BaseModel):
    # Purchases waiting for the teacher's player to confirm.
    asked: list[TeachingAskOut]
    # Willpower out teaching, which rest does not bring back yet, in words; None for none.
    lent: str | None
    # The same, a line for each teaching, the first spent first.
    out: list[TeachingLentOut] = []
    # The viewer is its home troupe's running staff (for an NPC, the troupe's that keeps
    # it), who record teaching by hand and end it early.
    can_manage: bool = False


def ask_out(db: DbSession, t: Teaching) -> TeachingAskOut:
    what, player = teaching.what_asked(db, t)
    return TeachingAskOut(
        id=t.id,
        what=what,
        student=teaching.student_of(db, t),
        student_player_id=player.id if player else None,
        student_player=player.display_name if player else None,
        willpower=t.willpower,
        games=t.games,
        months=t.months,
        one_by_one=t.one_by_one,
    )


def lent_out(db: DbSession, o: teaching.Out) -> TeachingLentOut:
    t = o.teaching
    assert t.spent_at is not None  # `teaching.lending`
    return TeachingLentOut(
        id=t.id,
        what=f"{teaching.trait_name(db, t)} {t.rating} to {teaching.student_of(db, t)}",
        out=o.willpower,
        spent=t.willpower,
        spent_at=t.spent_at,
        back=teaching.next_text(o),
        games_left=o.next.games_left,
        not_before=o.next.not_before,
    )


def teaching_out(db: DbSession, user: User, character: Character) -> TeachingOut:
    asked = [t for t in teaching.asked_of(db, character) if teaching.can_answer(db, user, t)]
    return TeachingOut(
        asked=[ask_out(db, t) for t in asked],
        lent=teaching.lent_text(db, character),
        out=[lent_out(db, o) for o in teaching.out_now(db, character)],
        can_manage=teaching.staff_troupe(db, user, character) is not None,
    )


@router.get("/characters/{character_id}/teaching")
def character_teaching(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> TeachingOut:
    """What the character is asked to teach, and its Willpower out teaching. On the Play
    View, so for the person an NPC is assigned to as well (#1341)."""
    return teaching_out(db, user, playable_character(db, user, character_id))


class TaughtOut(BaseModel):
    """A discipline or elder power the character holds, and could have taught."""

    category: str
    name: str
    detail: str
    rating: int


class TeachingChoicesOut(BaseModel):
    """What staff choose from to record teaching by hand."""

    traits: list[TaughtOut]
    students: list[TeacherChoiceOut]


class TeachingIn(BaseModel):
    """Teaching done another way, such as at a game."""

    category: str = Field(min_length=1, max_length=100)
    name: str = Field(min_length=1, max_length=200)
    detail: str = Field(default="", max_length=200)
    rating: int = Field(ge=1, le=10)
    willpower: int = Field(ge=1, le=10)
    # One of the troupe's characters, or anyone else by name.
    student_id: uuid.UUID | None = None
    student_name: str = Field(default="", max_length=200)


def managed(db: DbSession, user: User, character_id: uuid.UUID) -> tuple[Character, Troupe]:
    """The teacher and its troupe, for the running staff who keep its teaching."""
    character = playable_character(db, user, character_id)
    troupe = teaching.staff_troupe(db, user, character)
    if troupe is None:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Only the running staff of its own troupe record a character's teaching.",
        )
    return character, troupe


@router.get("/characters/{character_id}/teaching/choices")
def teaching_choices(
    character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> TeachingChoicesOut:
    character, troupe = managed(db, user, character_id)
    return TeachingChoicesOut(
        traits=[
            TaughtOut(
                category=r.category.key,
                name=r.definition.name,
                detail=r.trait.detail,
                rating=r.trait.rating or 1,
            )
            for r in teaching.taught_by_hand(db, character)
        ],
        students=[
            TeacherChoiceOut(id=c.id, name=c.name, kind=c.kind)
            for c in teaching.students_of(db, troupe, character)
        ],
    )


@router.post("/characters/{character_id}/teaching")
def record_teaching(
    character_id: uuid.UUID, body: TeachingIn, db: DbSession, user: CurrentUser
) -> TeachingOut:
    """Record teaching done another way: the teacher's Willpower is spent at once."""
    character, troupe = managed(db, user, character_id)
    teaching.record_by_hand(
        db,
        user,
        troupe,
        character,
        category=body.category,
        name=body.name,
        detail=body.detail,
        rating=body.rating,
        willpower=body.willpower,
        student_id=body.student_id,
        student_name=body.student_name,
    )
    db.commit()
    return teaching_out(db, user, character)


@router.post("/characters/{character_id}/teaching/{teaching_id}/end")
def end_teaching(
    character_id: uuid.UUID, teaching_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> TeachingOut:
    """Give back what is still out of one teaching now."""
    character, troupe = managed(db, user, character_id)
    teaching.end_early(db, user, troupe, character, teaching_id)
    db.commit()
    return teaching_out(db, user, character)


def answerable(db: DbSession, teaching_id: uuid.UUID) -> Teaching:
    found = db.scalar(select(Teaching).where(Teaching.id == teaching_id).with_for_update())
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such teaching.")
    return found


@router.post("/teachings/{teaching_id}/confirm")
def confirm_teaching(teaching_id: uuid.UUID, db: DbSession, user: CurrentUser) -> TeachingOut:
    """The teacher's player agrees to teach: the Willpower is spent on the Play View."""
    found = teaching.answer(db, user, answerable(db, teaching_id), teach=True)
    db.commit()
    assert found.teacher_id is not None
    return character_teaching(found.teacher_id, db, user)


@router.post("/teachings/{teaching_id}/refuse")
def refuse_teaching(teaching_id: uuid.UUID, db: DbSession, user: CurrentUser) -> TeachingOut:
    """The teacher's player will not teach it; staff then decline the purchase."""
    found = teaching.answer(db, user, answerable(db, teaching_id), teach=False)
    db.commit()
    assert found.teacher_id is not None
    return character_teaching(found.teacher_id, db, user)
