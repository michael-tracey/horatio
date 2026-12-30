"""Teachers: the book's, for out-of-clan disciplines, and a troupe's own rules.

**The book's** (MET: VtM core, pp. 112-113; issue #1713). Once a home troupe has
accepted the character, an out-of-clan discipline dot or elder power needs a teacher who
holds it in-clan at the level learned and spends 1 Willpower for each power. Each comes
back after two games or a month, whichever is longer, one after another. A troupe can
change the games and months, or switch it off (Troupe.discipline_teachers): a discipline
dot then waits on the home troupe with the teacher the player names, in words
(horatio.sheets). A dot in-clan, one a merit or bloodline lets the character learn alone
(horatio.rules.teachers.UNTAUGHT), one accepted before, or one bought back after an
Embrace needs none; Efficient Learner frees the teacher from the Willpower. A Caitiff
cannot teach its own in-clan disciplines (p. 69). Staff can record teaching done another
way, such as at a game, and end any early.

**A troupe's own** (issue #440). A troupe can ask a teacher for other traits too, with
teacher rules (horatio.rules.teachers) its storytellers make in the Settings at the top
of Characters › Approvals (#785). One about disciplines takes the place of the book's
where it applies, so nothing is spent twice.

When a player buys a trait a rule is about, for a character the rule applies to,
the purchase needs a teacher: a character of the troupe who holds the trait at the
rating the rule asks (the player picks one of those who qualify), or an NPC the
player names, whom staff approve. Once a home troupe has accepted the character the
purchase waits on it, as a discipline dot does, and declining takes it back. Before
then (a rule for "always", while building) the teacher is recorded and checked, and
the troupe sees it when it reviews the sheet.

A rule can ask downtime actions for the learning, owed when the purchase is made or
approved, and Willpower of the teacher. Then the teacher's player is asked to
confirm (a task in their bell, and pushed to their phone if they choose that, #1097);
confirming spends the Willpower on their Play View, and it does not come back with
rest until they have attended the rule's number of games since, and its months have
passed: each game they start before then starts that much lower. Staff cannot approve
the purchase until the teacher's player has confirmed; an NPC of the troupe spends its
Willpower when staff approve. If the purchase is declined or withdrawn, the Willpower is
given back.

Games attended are those the teacher checked in to (horatio.checkin) that have
ended; for an NPC, which never checks in, its troupe's. `games_ended` is the one place
that says so, and `schedule` works out what is back.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, time

from fastapi import HTTPException, status
from sqlalchemy import exists, or_, select
from sqlalchemy.orm import Session, aliased

from horatio import (
    audit,
    notifications,
    play,
    quick_npcs,
    request_cache,
    sheets,
    suspensions,
    troupe_zones,
)
from horatio.models import (
    Approval,
    AuditEvent,
    Character,
    CharacterTrait,
    GameAttendance,
    PlayGame,
    ScheduledGame,
    TeacherRule,
    Teaching,
    TraitCategory,
    TraitDefinition,
    Troupe,
    TroupeMembership,
    User,
)
from horatio.permissions import TroupeAction, may, require_troupe_action, troupe_role
from horatio.renames import add_months
from horatio.rules.model import RuleSetData, SheetTrait
from horatio.rules.splats import SPLATS, in_clan_names
from horatio.rules.store import read_troupe_rules
from horatio.rules.teachers import (
    DISCIPLINES,
    MOST_GAMES,
    MOST_MONTHS,
    TeacherRuleData,
    TeacherRuleProblem,
    back_text,
    book_rule,
    book_text,
    check_rule,
    describe,
    first_applying,
    frees_teacher,
    plural,
    untaught,
)
from horatio.sheets import conflict, unprocessable

# --- the rules ---------------------------------------------------------------------


def rule_data(row: TeacherRule) -> TeacherRuleData:
    return TeacherRuleData(
        id=str(row.id),
        splat=row.splat,
        category=row.category,
        names=tuple(row.names),
        name_prefix=row.name_prefix,
        condition=row.condition,
        always=row.always,
        holds="rating" if row.holds == "rating" else "same",
        rating=row.rating,
        actions=row.actions,
        willpower=row.willpower,
        games=row.games,
        months=row.months,
    )


def rule_rows(db: Session, troupe_id: uuid.UUID, splat: str | None = None) -> list[TeacherRule]:
    """A troupe's teacher rules, oldest first: of one splat, if given."""
    query = select(TeacherRule).where(TeacherRule.troupe_id == troupe_id)
    if splat is not None:
        query = query.where(TeacherRule.splat == splat)
    return list(db.scalars(query.order_by(TeacherRule.created_at, TeacherRule.id)))


def rules_of(db: Session, troupe_id: uuid.UUID, splat: str) -> list[TeacherRuleData]:
    return [rule_data(r) for r in rule_rows(db, troupe_id, splat)]


def rule_set_of(db: Session, troupe: Troupe, splat: str) -> RuleSetData:
    return read_troupe_rules(db, splat, troupe.id).rule_set


def problem_of(db: Session, troupe: Troupe, data: TeacherRuleData) -> str | None:
    """Why the troupe's rules cannot use a teacher rule now, or None if they can."""
    try:
        check_rule(data, rule_set_of(db, troupe, data.splat))
    except TeacherRuleProblem as problem:
        return str(problem)
    return None


def text_of(db: Session, troupe: Troupe, data: TeacherRuleData) -> str:
    return describe(data, rule_set_of(db, troupe, data.splat))


def checked(db: Session, troupe: Troupe, data: TeacherRuleData) -> None:
    """Refuse a teacher rule the troupe's rules cannot use (422), saying why."""
    problem = problem_of(db, troupe, data)
    if problem is not None:
        raise unprocessable(problem)


def stored(row: TeacherRule, data: TeacherRuleData) -> None:
    row.splat = data.splat
    row.category = data.category
    row.names = list(data.names)
    row.name_prefix = data.name_prefix or None
    row.condition = dict(data.condition) if data.condition is not None else None
    row.always = data.always
    row.holds = data.holds
    row.rating = data.rating if data.holds == "rating" else None
    row.actions = data.actions
    row.willpower = data.willpower
    row.games = data.games if data.willpower else 0
    row.months = data.months if data.willpower else 0


def create(db: Session, staff: User, troupe: Troupe, data: TeacherRuleData) -> TeacherRule:
    checked(db, troupe, data)
    row = TeacherRule(troupe_id=troupe.id)
    stored(row, data)
    db.add(row)
    db.flush()
    audit.record(
        db, staff, "house.teacher_added", troupe_id=troupe.id, text=text_of(db, troupe, data)
    )
    return row


def change(
    db: Session, staff: User, troupe: Troupe, row: TeacherRule, data: TeacherRuleData
) -> TeacherRule:
    checked(db, troupe, data)
    stored(row, data)
    db.flush()
    audit.record(
        db, staff, "house.teacher_changed", troupe_id=troupe.id, text=text_of(db, troupe, data)
    )
    return row


def delete(db: Session, staff: User, troupe: Troupe, row: TeacherRule) -> None:
    data = rule_data(row)
    try:
        text = text_of(db, troupe, data)
    except (KeyError, TypeError, ValueError):
        text = row.category
    db.delete(row)
    db.flush()
    audit.record(db, staff, "house.teacher_removed", troupe_id=troupe.id, text=text)


def row_of(db: Session, troupe: Troupe, rule_id: uuid.UUID) -> TeacherRule | None:
    row = db.get(TeacherRule, rule_id)
    return row if row is not None and row.troupe_id == troupe.id else None


def set_discipline_teachers(
    db: Session, staff: User, troupe: Troupe, *, on: bool, games: int, months: int
) -> None:
    """Switch the book's rule for out-of-clan disciplines on or off, and set how long
    each of the teacher's Willpower stays out. What is out already keeps its own wait."""
    if not games and not months:
        raise unprocessable("Give the Willpower a number of games or months to return after.")
    if not (0 <= games <= MOST_GAMES and 0 <= months <= MOST_MONTHS):
        raise unprocessable(
            f"The Willpower returns after at most {MOST_GAMES} games and {MOST_MONTHS} months."
        )
    asked = (on, games, months)
    if asked == (
        troupe.discipline_teachers,
        troupe.discipline_teacher_games,
        troupe.discipline_teacher_months,
    ):
        return
    troupe.discipline_teachers = on
    troupe.discipline_teacher_games = games
    troupe.discipline_teacher_months = months
    audit.record(
        db,
        staff,
        "house.discipline_teachers",
        troupe_id=troupe.id,
        setting=f"on, {back_text(0, games, months, one_by_one=True)}" if on else "off",
    )


def discipline_text(troupe: Troupe) -> str | None:
    """How the troupe plays the book's rule, in plain words, where that differs from the
    book; None where it doesn't."""
    if not troupe.discipline_teachers:
        return "Discipline dots spend none of a teacher's Willpower here."
    wait = (troupe.discipline_teacher_games, troupe.discipline_teacher_months)
    return book_text(*wait) if wait != (2, 1) else None


# --- what a purchase needs ---------------------------------------------------------


@dataclass(frozen=True)
class Need:
    """A purchase needs a teacher: the rule, and the rating the teacher must hold."""

    rule: TeacherRuleData
    rating: int
    # The rule in plain words.
    text: str
    # Willpower the teacher spends on this purchase.
    willpower: int


def asks_teachers(character: Character) -> uuid.UUID | None:
    """The troupe whose teacher rules the character's purchases follow: a PC's home
    troupe, or the troupe it is being built for."""
    return sheets.rules_troupe(character) if character.kind == "pc" else None


def need_for(
    db: Session,
    character: Character,
    category: str,
    name: str,
    detail: str,
    current: int,
    rating: int | None,
) -> Need | None:
    """Whether buying `name` from `current` up to `rating` needs a teacher, and of
    what rating. Lowering, or a troupe with no teacher rules, needs none."""
    troupe_id = asks_teachers(character)
    if troupe_id is None or rating is None or rating <= current:
        return None
    rules = rules_of(db, troupe_id, character.splat)
    disciplines = category in DISCIPLINES
    if not disciplines and not any(r.about(category, name) for r in rules):
        return None
    sheet = [r.as_rules_trait() for r in sheets.sheet_rows(db, character)]
    context = sheets.check_context(db, character, sheet)
    subject = SheetTrait(category, name, rating, detail=detail)
    troupe = db.get_one(Troupe, troupe_id)
    rule = first_applying(rules, sheet, subject, context)
    freed = disciplines and frees_teacher(sheet)
    if rule is not None:
        willpower = 0 if freed else rule.willpower
        return Need(rule, rule.needed(rating), text_of(db, troupe, rule), willpower)
    if (
        not disciplines
        or not troupe.discipline_teachers
        or not context.accepted
        or character.splat != "vampire"
        # Nothing is out of clan for one with none, still to be chosen.
        or not any(t.category == "clan" for t in sheet)
        or not in_clan_names(subject).isdisjoint(context.in_clan)
    ):
        return None
    powers = powers_taught(db, character, sheet, subject, current)
    if not powers:
        return None
    rule = book_rule(category, troupe.discipline_teacher_games, troupe.discipline_teacher_months)
    return Need(rule, rating, text_of(db, troupe, rule), 0 if freed else powers)


def powers_taught(
    db: Session,
    character: Character,
    sheet: Sequence[SheetTrait],
    subject: SheetTrait,
    current: int,
) -> int:
    """How many powers of an out-of-clan discipline, from `current` up to the subject's
    rating, a teacher teaches: not those the character may learn alone, nor those it was
    accepted with and gave up since, nor any bought back after its Embrace (p. 298)."""
    from horatio import embrace  # imports horatio.sheets

    rating = subject.rating or 0
    if embrace.buys_back(db, character, subject.category, subject.name, current, rating):
        return 0
    key = (subject.category, subject.name, subject.detail)
    known = max(current, sheets.accepted_ratings(db, character).get(key, 0))
    return sum(
        not untaught(sheet, replace(subject, rating=level))
        for level in range(known + 1, rating + 1)
    )


def teaches(db: Session, teacher: Character, category: str, name: str, detail: str) -> bool:
    """Whether the character could teach a discipline by the book: a vampire with it
    in-clan (p. 112), but for the three a Caitiff chose (p. 69; one a merit gave it can
    be taught, p. 246)."""
    if teacher.splat != "vampire":
        return False
    from horatio import domitors  # imports horatio.sheets

    sheet = [r.as_rules_trait() for r in sheets.sheet_rows(db, teacher)]
    native = set(SPLATS[teacher.splat].in_clan(sheets.rules_for(db, teacher), sheet))
    native -= set(domitors.caitiff_three(db, teacher))
    return not in_clan_names(SheetTrait(category, name, 1, detail=detail)).isdisjoint(native)


def labelled(name: str, detail: str) -> str:
    return f"{name}: {detail}" if detail else name


def holders(
    db: Session,
    character: Character,
    category: str,
    name: str,
    detail: str,
    rating: int,
    *,
    in_clan: bool = False,
) -> list[Character]:
    """The characters of the troupe whose teacher rules the character follows who
    hold the trait at `rating` or more, and so could teach it: its PCs and NPCs of
    any splat (a domitor teaches its ghoul), active, other than the character, by
    name. With `in_clan`, those the book lets teach a discipline, and of the NPCs only
    those on the Who's Who: every player sees this list, so it names no other NPC."""
    troupe_id = asks_teachers(character)
    if troupe_id is None:
        return []
    found = list(
        db.scalars(
            select(Character)
            .join(CharacterTrait, CharacterTrait.character_id == Character.id)
            .join(TraitDefinition, CharacterTrait.trait_definition_id == TraitDefinition.id)
            .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
            .where(
                or_(
                    (Character.kind == "pc") & (Character.home_troupe_id == troupe_id),
                    (Character.kind == "npc") & (Character.owner_troupe_id == troupe_id),
                ),
                quick_npcs.listed(),
                Character.status == "active",
                Character.id != character.id,
                TraitCategory.key == category,
                TraitDefinition.name == name,
                CharacterTrait.detail == detail,
                or_(CharacterTrait.rating.is_(None), CharacterTrait.rating >= rating),
            )
            .order_by(Character.name, Character.id)
        ).unique()
    )
    if not in_clan or not found:
        return found
    from horatio import whos_who  # imports horatio.sheets

    troupe = db.get_one(Troupe, troupe_id)
    named = whos_who.members(db, troupe, whos_who.titles_held(db, troupe))
    known = {c.id for c in named} | {c.id for c in found if c.kind == "pc"}
    return [c for c in found if c.id in known and teaches(db, c, category, name, detail)]


@dataclass(frozen=True)
class Teacher:
    """Who teaches: a character of the troupe, or an NPC known only by name."""

    character: Character | None
    name: str


def chosen_teacher(
    db: Session,
    character: Character,
    need: Need,
    category: str,
    name: str,
    detail: str,
    teacher_id: uuid.UUID | None,
    teacher_name: str,
) -> Teacher:
    """The teacher the player chose, refused (422) if there is none or they do not
    qualify."""
    what = labelled(name, detail)
    in_clan = " in-clan" if need.rule.book else ""
    if teacher_id is not None:
        able = holders(db, character, category, name, detail, need.rating, in_clan=need.rule.book)
        found = next((c for c in able if c.id == teacher_id), None)
        if found is None:
            teacher = db.get(Character, teacher_id)
            who = teacher.name if teacher is not None else "That character"
            raise unprocessable(
                f"{who} cannot teach {what}: a teacher here holds it{in_clan} at "
                f"{need.rating} or more."
            )
        return Teacher(found, found.name)
    if teacher_name.strip():
        return Teacher(None, teacher_name.strip())
    raise unprocessable(
        f"{what} needs a teacher here: choose a character who holds it{in_clan} at "
        f"{need.rating} or more, or name an NPC for staff to approve."
    )


def record(
    db: Session,
    player: User,
    character: Character,
    need: Need,
    teacher: Teacher,
    definition: TraitDefinition,
    detail: str,
    rating: int,
    approval: Approval | None,
) -> Teaching:
    """Keep who teaches a purchase. With no approval to wait on, the downtime actions
    are owed at once; otherwise when staff approve."""
    troupe_id = asks_teachers(character)
    assert troupe_id is not None
    asks_willpower = need.willpower > 0 and teacher.character is not None
    teaching = Teaching(
        character_id=character.id,
        troupe_id=troupe_id,
        approval_id=approval.id if approval is not None else None,
        rule_id=None if need.rule.book else uuid.UUID(need.rule.id),
        trait_definition_id=definition.id,
        detail=detail,
        rating=rating,
        teacher_id=teacher.character.id if teacher.character is not None else None,
        teacher_name=teacher.name,
        actions=need.rule.actions,
        willpower=need.willpower if asks_willpower else 0,
        games=need.rule.games if asks_willpower else 0,
        months=need.rule.months if asks_willpower else 0,
        one_by_one=need.rule.book,
        status="asked" if asks_willpower else "not_needed",
    )
    db.add(teaching)
    db.flush()
    audit.record(
        db,
        player,
        "sheet.teacher",
        troupe_id=troupe_id,
        character_id=character.id,
        name=labelled(definition.name, detail),
        rating=rating,
        teacher=teacher.name,
    )
    if approval is None and teaching.actions:
        sheets.owe(
            db,
            player,
            character,
            teaching.actions,
            f"Learning {labelled(definition.name, detail)} {rating} from {teacher.name}",
        )
    notifications.teaching_asked(db, teaching, player)
    return teaching


def of_approval(db: Session, approval: Approval) -> Teaching | None:
    return db.scalar(select(Teaching).where(Teaching.approval_id == approval.id))


# --- the teacher's Willpower -------------------------------------------------------


def now() -> datetime:
    return datetime.now(UTC)


def trait_name(db: Session, teaching: Teaching) -> str:
    definition = db.get_one(TraitDefinition, teaching.trait_definition_id)
    return labelled(definition.name, teaching.detail)


def what_taught(db: Session, teaching: Teaching, verb: str = "Teaching") -> str:
    """ "Teaching Firearms 2 to Elmer"."""
    return f"{verb} {trait_name(db, teaching)} {teaching.rating} to {student_of(db, teaching)}"


def student_of(db: Session, teaching: Teaching) -> str:
    """Who is taught, by name."""
    if teaching.character_id is None:
        return teaching.student_name
    return db.get_one(Character, teaching.character_id).name


def what_asked(db: Session, teaching: Teaching) -> tuple[str, User | None]:
    """Teaching as it is asked of the teacher (#1131): "Teaching Firearms 2 to Elmer
    (Nick)", naming the student's player after them, and that player, whose name the
    app links to their profile. An NPC student has no player to name."""
    what = what_taught(db, teaching)
    student = db.get(Character, teaching.character_id) if teaching.character_id else None
    if student is None or student.kind != "pc":
        return what, None
    player = db.get_one(User, student.player_id)
    return f"{what} ({player.display_name})", player


def can_answer(db: Session, user: User, teaching: Teaching) -> bool:
    """The teacher's player answers for a PC; staff who approve changes, for an NPC."""
    if teaching.teacher_id is None:
        return False
    teacher = db.get_one(Character, teaching.teacher_id)
    if teacher.kind == "pc":
        return teacher.player_id == user.id
    troupe = db.get_one(Troupe, teaching.troupe_id)
    try:
        require_troupe_action(db, user, troupe, TroupeAction.APPROVE_CHANGES)
    except HTTPException:
        return False
    return True


def spend(db: Session, actor: User, teaching: Teaching) -> None:
    """Spend the teacher's Willpower on their Play View, in the game they are in."""
    assert teaching.teacher_id is not None
    teacher = sheets.lock_character(db, teaching.teacher_id)
    tap = uuid.uuid4()
    at = now()
    play.record(
        db,
        teacher,
        actor,
        [
            play.Tap(
                id=tap,
                happened_at=at,
                kind="change",
                tracker="willpower",
                amount=-teaching.willpower,
                note=what_taught(db, teaching),
            )
        ],
    )
    game = play.current_game(db, teacher)
    teaching.status = "spent"
    teaching.spent_at = at
    teaching.spent_game_id = game.id if game is not None else None
    teaching.tap_id = tap
    db.flush()


def give_back(db: Session, actor: User, teaching: Teaching) -> None:
    """The purchase was not made: Willpower spent comes back, and none is asked any
    more."""
    if teaching.status == "spent":
        undo_spend(db, actor, teaching)
    if teaching.status in ("asked", "spent"):
        teaching.status = "given_back"
    db.flush()


def undo_spend(db: Session, actor: User, teaching: Teaching) -> None:
    """Undo spending the Willpower on the Play View, if the teacher is still in that
    game. A suspended player's character takes no taps: its next game starts right."""
    if teaching.teacher_id is None or teaching.tap_id is None:
        return
    teacher = sheets.lock_character(db, teaching.teacher_id)
    game = play.current_game(db, teacher)
    if game is None or game.id != teaching.spent_game_id:
        return
    if teacher.kind == "pc" and suspensions.current(db, teacher.player_id) is not None:
        return
    undo = play.Tap(id=uuid.uuid4(), happened_at=now(), kind="undo", undoes=teaching.tap_id)
    play.record(db, teacher, actor, [undo])


def willpower_now(db: Session, character: Character) -> int:
    """The character's Willpower on its Play View now."""
    game = play.current_game(db, character)
    if game is not None and "willpower" in game.state:
        return game.state["willpower"]
    return play.limits(db, character).starting_willpower()


def answer(db: Session, user: User, teaching: Teaching, *, teach: bool) -> Teaching:
    """The teacher's player confirms teaching, which spends the Willpower, or says no."""
    if not can_answer(db, user, teaching):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such teaching.")
    if teaching.status != "asked":
        raise conflict("This has been answered already.")
    if teach:
        assert teaching.teacher_id is not None  # `can_answer`
        teacher = db.get_one(Character, teaching.teacher_id)
        if teacher.status == "retired":
            raise conflict(f"{teacher.name} has retired, so can teach no one.")
        if teacher.kind == "pc" and (left := willpower_now(db, teacher)) < teaching.willpower:
            raise conflict(
                f"{teacher.name} has {left} Willpower now, and teaching this spends "
                f"{teaching.willpower}."
            )
        spend(db, user, teaching)
    else:
        teaching.status = "refused"
    teaching.answered_by = user.id
    db.flush()
    audit.record(
        db,
        user,
        "sheet.teacher_confirmed" if teach else "sheet.teacher_refused",
        troupe_id=teaching.troupe_id,
        character_id=teaching.teacher_id,
        what=what_taught(db, teaching),
    )
    return teaching


def asked_of(db: Session, teacher: Character) -> list[Teaching]:
    """What the teacher is asked to confirm, oldest first."""
    return list(
        db.scalars(
            select(Teaching)
            .where(Teaching.teacher_id == teacher.id, Teaching.status == "asked")
            .order_by(Teaching.created_at, Teaching.id)
        )
    )


# --- deciding the purchase ---------------------------------------------------------


def ready(db: Session, approval: Approval) -> None:
    """Refuse approving a purchase whose teacher's player has not confirmed (409)."""
    teaching = of_approval(db, approval)
    if teaching is None or teaching.teacher_id is None:
        return
    teacher = db.get_one(Character, teaching.teacher_id)
    if teaching.status == "refused":
        raise conflict(f"{teacher.name}'s player said no to teaching it: decline it instead.")
    if teaching.status == "asked" and teacher.status == "retired":
        raise conflict(f"{teacher.name} has retired, so can't teach it now: decline it instead.")
    if teaching.status == "asked" and teacher.kind == "pc":
        raise conflict(
            f"{teacher.name}'s player has not yet confirmed teaching it, "
            f"which spends {teaching.willpower} Willpower."
        )


def decided(db: Session, actor: User, approval: Approval, *, approve: bool) -> None:
    """A purchase that needed a teacher was approved (an NPC teacher spends its
    Willpower now, and the downtime actions are owed), or declined or withdrawn
    (Willpower spent comes back)."""
    teaching = of_approval(db, approval)
    if teaching is None:
        return
    if not approve:
        give_back(db, actor, teaching)
        return
    # A teacher deleted since has none to spend.
    if teaching.status == "asked" and teaching.teacher_id is not None:
        spend(db, actor, teaching)
    if teaching.actions and teaching.character_id is not None:
        character = db.get_one(Character, teaching.character_id)
        sheets.owe(
            db,
            actor,
            character,
            teaching.actions,
            f"Learning {trait_name(db, teaching)} {teaching.rating} from {teaching.teacher_name}",
        )


# --- the Willpower's return --------------------------------------------------------


# What makes an NPC of a PC, and a PC of an NPC (horatio.npc_moves, horatio.npc_gifts),
# and which it was before.
CHANGED_KIND = {"character.moved_to_troupe": "pc", "npc.given": "npc", "npc.claimed": "npc"}


def games_ended(
    db: Session, character: Character, troupe_id: uuid.UUID, since: datetime, before: datetime
) -> list[tuple[datetime, datetime]]:
    """When each game that counts toward the character's Willpower began and ended, of
    those that began after `since` and ended by `before`, the first to end first: those
    it attended as a PC, and its troupe's while it was an NPC (`troupe_id` where it is in
    none now). So one moved to its troupe, or given to a player, keeps its count."""
    changes = db.execute(
        select(AuditEvent.created_at, AuditEvent.action)
        .where(
            AuditEvent.character_id == character.id,
            AuditEvent.action.in_(CHANGED_KIND),
            AuditEvent.created_at > since,
        )
        .order_by(AuditEvent.created_at, AuditEvent.id)
    ).all()

    def kind_at(at: datetime) -> str:
        return next((CHANGED_KIND[a] for changed, a in changes if changed > at), character.kind)

    kept_by = character.owner_troupe_id or troupe_id
    attended = exists().where(
        GameAttendance.game_id == ScheduledGame.id,
        GameAttendance.character_id == character.id,
        GameAttendance.kind == "attended",
    )
    games = db.execute(
        select(ScheduledGame.starts_at, ScheduledGame.ends_at, ScheduledGame.troupe_id, attended)
        .where(
            ScheduledGame.starts_at > since,
            ScheduledGame.ends_at <= before,
            or_(ScheduledGame.troupe_id == kept_by, attended),
        )
        .order_by(ScheduledGame.ends_at)
    )
    return [
        (start, end)
        for start, end, held_by, was_there in games
        if (was_there if kind_at(start) == "pc" else held_by == kept_by)
    ]


def lending(db: Session, character: Character) -> list[Teaching]:
    """Willpower the character spent teaching that waits to come back, the first spent
    first: what may still be out, and what staff ended early."""

    def read(ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, tuple[Teaching, ...]]:
        found: dict[uuid.UUID, list[Teaching]] = {}
        for t in db.scalars(
            select(Teaching)
            .where(
                Teaching.teacher_id.in_(ids),
                Teaching.status.in_(("spent", "ended")),
                or_(Teaching.games > 0, Teaching.months > 0),
                Teaching.spent_at.is_not(None),
            )
            .order_by(Teaching.spent_at, Teaching.id)
        ):
            assert t.teacher_id is not None  # one of `ids`
            found.setdefault(t.teacher_id, []).append(t)
        return {k: tuple(v) for k, v in found.items()}

    return list(request_cache.per_character(db, "teaching.lending", character.id, read, ()))


@dataclass(frozen=True)
class Wait:
    """What the next of a teaching's Willpower waits for: games to attend, and a day it
    is not back before. Neither, while Willpower spent before it is still out."""

    games_left: int = 0
    not_before: date | None = None
    behind: bool = False


@dataclass(frozen=True)
class Out:
    """A teaching's Willpower still out, and what the next of it waits for."""

    teaching: Teaching
    willpower: int
    next: Wait


def schedule(
    db: Session, character: Character, teachings: Sequence[Teaching], at: datetime
) -> list[Out]:
    """What of `teachings` (the first spent first) is still out at `at`. A troupe's own
    rule gives all of a teaching's Willpower back together, once its games are attended
    and its months have passed. The book gives one back at a time (core, p. 112), of all
    the teacher has out: each waits from when the one before it came back."""
    if not teachings:
        return []
    first = teachings[0].spent_at
    assert first is not None
    games = games_ended(db, character, teachings[0].troupe_id, first, at)

    def back(teaching: Teaching, since: datetime) -> datetime | Wait:
        """When Willpower waiting from `since` came back, or what it still waits for."""
        zone = troupe_zones.rule_zone(db.get(Troupe, teaching.troupe_id))
        ended = [end for start, end in games if start > since][: teaching.games]
        day = add_months(since.astimezone(zone).date(), teaching.months)
        month = datetime.combine(day, time(), zone) if teaching.months else since
        if len(ended) == teaching.games and month <= at:
            return max([since, month, *ended])
        left = teaching.games - len(ended)
        return Wait(left, day if teaching.months and month > at else None)

    found: list[Out] = []
    # When the book's last Willpower came back; or None, while one is out.
    before: datetime | None = first
    for teaching in teachings:
        assert teaching.spent_at is not None
        ended_at = teaching.ended_at
        if ended_at is not None and ended_at > at:
            ended_at = None
        out, waiting = 0, None
        for _ in range(teaching.willpower if teaching.one_by_one else 1):
            each = 1 if teaching.one_by_one else teaching.willpower
            if teaching.one_by_one and before is None:
                came: datetime | Wait = Wait(behind=True)
            else:
                since = teaching.spent_at
                if teaching.one_by_one and before is not None:
                    since = max(since, before)
                came = back(teaching, since)
            if ended_at is not None and (isinstance(came, Wait) or came > ended_at):
                came = ended_at
            if isinstance(came, Wait):
                out += each
                waiting = waiting or came
            if teaching.one_by_one:
                before = None if isinstance(came, Wait) else came
        if waiting is not None:
            found.append(Out(teaching, out, waiting))
    return found


def lent(db: Session, character: Character, game: PlayGame | None) -> int:
    """Willpower out teaching as `game` starts (the next game, for None), which
    rest does not bring back: what was spent before it started, in an earlier game,
    and had not come back by then. What staff ended while it was on counts no more."""
    found = lending(db, character)
    if not found:
        return 0
    start = game.started_at if game is not None else now()
    over = (game.ended_at if game is not None else None) or now()
    out = schedule(db, character, [t for t in found if t.spent_at and t.spent_at < start], start)
    return sum(
        o.willpower
        for o in out
        if (game is None or o.teaching.spent_game_id != game.id)
        and (o.teaching.ended_at is None or o.teaching.ended_at > over)
    )


def out_now(db: Session, character: Character) -> list[Out]:
    """The character's Willpower out teaching now."""
    return schedule(db, character, lending(db, character), now())


def next_text(out: Out) -> str:
    """When it is back: "back after 2 more games, and not before 28 January 2027"; or
    "the next back after …, then one at a time"."""
    if out.next.behind:
        return "back after what was spent before it, one at a time"
    parts: list[str] = []
    if out.next.games_left:
        parts.append(f"after {plural(out.next.games_left, 'more game')}")
    if out.next.not_before is not None:
        parts.append(f"not before {out.next.not_before:%-d %B %Y}")
    text = "back " + ", and ".join(parts)
    if out.teaching.one_by_one and out.willpower > 1:
        return f"the next {text}, then one at a time"
    return text


def lent_text(db: Session, character: Character) -> str | None:
    """What is out teaching, for the Play View: "1 Willpower out teaching Firearms 2
    to Elmer: back after 2 more games"."""
    parts = [
        f"{o.willpower} Willpower out {what_taught(db, o.teaching, 'teaching')}: {next_text(o)}"
        for o in out_now(db, character)
    ]
    return "; ".join(parts) or None


# --- by hand ------------------------------------------------------------------------


def staff_troupe(db: Session, user: User, teacher: Character) -> Troupe | None:
    """The troupe whose running staff `user` is that is the teacher's home, or keeps it as
    an NPC: they record its teaching by hand, and end it early. None for anyone else, and
    for the character's own player."""
    if teacher.kind == "pc" and teacher.player_id == user.id:
        return None
    troupe_id = teacher.home_troupe_id if teacher.kind == "pc" else teacher.owner_troupe_id
    troupe = db.get(Troupe, troupe_id) if troupe_id is not None else None
    if troupe is None or troupe.archived_at is not None:
        return None
    allowed = may(user, troupe_role(db, user, troupe), TroupeAction.APPROVE_CHANGES, troupe)
    return troupe if allowed else None


def taught_by_hand(db: Session, teacher: Character) -> list[sheets.SheetRow]:
    """What staff can say the character taught: the disciplines and elder powers it
    holds, by category and name."""
    return sorted(
        (r for r in sheets.sheet_rows(db, teacher) if r.category.key in DISCIPLINES),
        key=lambda r: (r.category.key, r.definition.name, r.trait.detail),
    )


def students_of(db: Session, troupe: Troupe, teacher: Character) -> list[Character]:
    """The troupe's characters staff can say were taught, by name: its active ones, home
    or visiting, and its NPCs."""
    return list(
        db.scalars(
            select(Character)
            .join(TroupeMembership, TroupeMembership.character_id == Character.id)
            .where(
                TroupeMembership.troupe_id == troupe.id,
                TroupeMembership.left_at.is_(None),
                Character.status == "active",
                quick_npcs.listed(),
                Character.id != teacher.id,
            )
            .order_by(Character.name, Character.id)
        )
    )


def record_by_hand(
    db: Session,
    staff: User,
    troupe: Troupe,
    teacher: Character,
    *,
    category: str,
    name: str,
    detail: str,
    rating: int,
    willpower: int,
    student_id: uuid.UUID | None,
    student_name: str,
) -> Teaching:
    """Teaching done another way, such as at a game: the Willpower is spent now, and
    comes back as the troupe has it for out-of-clan disciplines."""
    teacher = sheets.lock_character(db, teacher.id)
    if teacher.status == "retired":
        raise conflict(f"{teacher.name} has retired, so can teach no one.")
    taught = next(
        (
            r
            for r in taught_by_hand(db, teacher)
            if (r.category.key, r.definition.name, r.trait.detail) == (category, name, detail)
        ),
        None,
    )
    if taught is None or rating > (taught.trait.rating or 0):
        raise unprocessable(f"{teacher.name} doesn't hold {labelled(name, detail)} {rating}.")
    student = None
    if student_id is not None:
        student = next((c for c in students_of(db, troupe, teacher) if c.id == student_id), None)
        if student is None:
            raise unprocessable("Choose one of the troupe's characters, or name who was taught.")
    elif not student_name.strip():
        raise unprocessable("Say who was taught.")
    teaching = Teaching(
        character_id=student.id if student is not None else None,
        student_name="" if student is not None else student_name.strip(),
        troupe_id=troupe.id,
        trait_definition_id=taught.definition.id,
        detail=detail,
        rating=rating,
        teacher_id=teacher.id,
        teacher_name=teacher.name,
        willpower=willpower,
        games=troupe.discipline_teacher_games,
        months=troupe.discipline_teacher_months,
        one_by_one=True,
        answered_by=staff.id,
    )
    db.add(teaching)
    db.flush()
    spend(db, staff, teaching)
    audit.record(
        db,
        staff,
        "sheet.teaching_recorded",
        troupe_id=troupe.id,
        character_id=teacher.id,
        willpower=willpower,
        what=what_taught(db, teaching, "teaching"),
    )
    return teaching


def end_early(
    db: Session, staff: User, troupe: Troupe, teacher: Character, teaching_id: uuid.UUID
) -> None:
    """Staff give back what is still out of one teaching now."""
    teacher = sheets.lock_character(db, teacher.id)
    out = next((o for o in out_now(db, teacher) if o.teaching.id == teaching_id), None)
    if out is None:
        found = db.get(Teaching, teaching_id)
        if found is None or found.teacher_id != teacher.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "No such teaching.")
        raise conflict("None of its Willpower is out now.")
    undo_spend(db, staff, out.teaching)
    out.teaching.status = "ended"
    out.teaching.ended_at = now()
    db.flush()
    audit.record(
        db,
        staff,
        "sheet.teaching_ended",
        troupe_id=troupe.id,
        character_id=teacher.id,
        willpower=out.willpower,
        what=what_taught(db, out.teaching, "teaching"),
    )


# --- the teacher's bell ------------------------------------------------------------


def waiting_for(db: Session, user: User) -> Sequence[tuple[Teaching, Character]]:
    """Teachings waiting on `user` as a PC teacher's player. Each one's student, the
    student's player, the trait and the troupe are read with it, for a request's
    session to keep (horatio.db.keep_loaded), so `what_asked` reads none of them."""
    student = aliased(Character)
    return [
        (row[0], row[1])
        for row in db.execute(
            select(Teaching, Character, student, User, TraitDefinition, Troupe)
            .join(Character, Teaching.teacher_id == Character.id)
            .join(student, Teaching.character_id == student.id)
            .join(User, student.player_id == User.id)
            .join(TraitDefinition, Teaching.trait_definition_id == TraitDefinition.id)
            .join(Troupe, Teaching.troupe_id == Troupe.id)
            .where(
                Teaching.status == "asked",
                Character.kind == "pc",
                Character.player_id == user.id,
                Character.status != "retired",
            )
            .order_by(Teaching.created_at, Teaching.id)
        )
    ]
