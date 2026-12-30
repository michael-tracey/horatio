"""What a downtime response does besides its words, applied by staff from the response
(issue #506). Storytellers and assistants choose an effect; undoing it there takes it
back.

- **Call of the Hungry Dead** (MET: VtM core p. 181): its target gains one action
  fewer the next time it gains downtime actions. It does not stack: a target already
  owing one, not yet taken off a downtime it has finished, cannot owe another;
- **an indirect influence attack** (p. 512), where the storyteller chooses the
  mechanical penalty: its target loses one downtime action for every 2 levels of the
  general influence action, or all it has. Both are owed actions on the target
  (horatio.downtimes.owe_actions), which come off its current downtime if it has not
  submitted, or else its next;
- **Crafts and Performance** (pp. 93, 96): two actions, one to make or promote and
  one to sell or perform, raise Resources or Fame by 1 for the month, even from none,
  to no more than 5. The boost lasts until the troupe's next cycle opens;
- **overtaxed Resources** (p. 103): Resources 2 lower, to no less than 0, for six
  games or three months, whichever is later; three downtime actions spent recovering
  halve both, once;
- **a background lowered** (p. 98, #1373): any background but Generation and the
  influences, on any character of the troupe, by the dots staff choose, back a dot at a
  time by the book's clock, on a date, or when staff say (horatio.lowered_backgrounds);
- **a letter award** (#1494): a power over letters for the response's character, such
  as hiding a letter away, good for one letter until the troupe's next cycle opens
  (horatio.letter_awards). Only the kinds the troupe turned on are offered;
- **what examining a letter found** (#1495): from an Examine a letter action's
  response, nothing, a forgery, or who really wrote it, shown on the letter to the
  response's character alone (horatio.letter_examinations).

A raised or lowered background (BackgroundChange) shows on the sheet and the Play View
as "Resources 3 (+1 this month, Crafts)". It does not change the sheet, nor a
downtime allowance already worked out; one staff lowered counts towards uses and the
next allowance worked out (horatio.lowered_backgrounds).
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal, get_args

from sqlalchemy import exists, select
from sqlalchemy.orm import Session

from horatio import (
    audit,
    downtimes,
    influence,
    letter_awards,
    letter_examinations,
    lowered_backgrounds,
    troupe_zones,
)
from horatio.influence_effects import a_month_on, games_since, zone_of
from horatio.letter_awards import AwardKind
from horatio.letter_examinations import Finding
from horatio.lowered_backgrounds import LOWERED, Recovery
from horatio.models import (
    AllowanceAdjustment,
    BackgroundChange,
    Character,
    CycleParticipant,
    DowntimeCycle,
    LetterAward,
    LetterExamination,
    OwedAction,
    Troupe,
    User,
)
from horatio.responses import WorkItem
from horatio.sheets import conflict, rules_for, sheet_rows, unprocessable

Kind = Literal[
    "hungry_dead",
    "indirect_attack",
    "crafts",
    "performance",
    "overtaxed",
    "recovery",
    "lowered",
    "letter_award",
    "letter_examined",
]
KINDS: tuple[Kind, ...] = get_args(Kind)
# Effects on another character, chosen by staff; the rest are on the response's own.
AIMED = ("hungry_dead", "indirect_attack", "lowered")

NAMES: dict[str, str] = {
    "hungry_dead": "Call of the Hungry Dead",
    "indirect_attack": "Indirect influence attack",
    "crafts": "Crafts",
    "performance": "Performance",
    "overtaxed": "Overtaxed",
    "recovery": "Recovering from overtaxing",
    "lowered": "Background lowered",
    "letter_award": "Letter award",
    "letter_examined": "What examining a letter found",
}
LETTER_AWARD = "letter_award"
LETTER_EXAMINED = "letter_examined"
# What each raises or lowers, by how much, for the month or for a while.
BOOSTS = {"crafts": ("Resources", 1), "performance": ("Fame", 1)}
OVERTAXED = ("Resources", -2)
OVERTAXED_GAMES = 6
OVERTAXED_MONTHS = 3
HIGHEST = 5


def now() -> datetime:
    return datetime.now(UTC)


# --- how long a background change lasts -------------------------------------------------


@dataclass(frozen=True)
class Lasting:
    active: bool
    # Overtaxed: the games still to play, and when its time is up. None for a boost.
    # Lowered by the book's clock: those for its next dot back.
    games_left: int = 0
    ends_at: datetime | None = None
    # Lowered by the book's clock: the dots back already.
    returned: int = 0


def games_needed(change: BackgroundChange) -> int:
    return -(-change.games // 2) if change.halved_by_response_id else change.games


def ends_at(change: BackgroundChange) -> datetime | None:
    if change.ends_at is None:
        return None
    if change.halved_by_response_id:
        return change.starts_at + (change.ends_at - change.starts_at) / 2
    return change.ends_at


def lowered_lasting(db: Session, change: BackgroundChange, at: datetime) -> Lasting:
    """A background staff lowered: until staff give it back; until its date; or by the
    book, a dot back for every two games played and every month passed since, the
    slower counting (p. 98: three dots take six games or three months)."""
    if change.ended_at is not None and change.ended_at <= at:
        return Lasting(active=False)
    if change.recovery == "staff":
        return Lasting(active=True)
    if change.recovery == "date":
        assert change.ends_at is not None
        return Lasting(active=at < change.ends_at, ends_at=change.ends_at)
    lost = -change.delta
    played = games_since(db, change.character_id, change.troupe_id, change.starts_at, at)
    zone = zone_of(db, change.troupe_id)
    months = 0
    while months < lost and a_month_on(change.starts_at, zone, months + 1) <= at:
        months += 1
    back = min(lost, played // lowered_backgrounds.GAMES_A_DOT, months)
    if back >= lost:
        return Lasting(active=False, returned=lost)
    following = back + 1
    return Lasting(
        active=True,
        games_left=max(0, lowered_backgrounds.GAMES_A_DOT * following - played),
        ends_at=a_month_on(change.starts_at, zone, following),
        returned=back,
    )


def lasting(db: Session, change: BackgroundChange, at: datetime | None = None) -> Lasting:
    """A boost lasts until the troupe opens its next cycle; overtaxing until its games
    are played and its date has passed."""
    at = at or now()
    if change.source == LOWERED:
        return lowered_lasting(db, change, at)
    if change.ends_at is None:
        later = db.scalar(
            select(
                exists().where(
                    DowntimeCycle.troupe_id == change.troupe_id,
                    DowntimeCycle.opened_at > change.starts_at,
                    DowntimeCycle.opened_at <= at,
                )
            )
        )
        return Lasting(active=not later)
    played = games_since(db, change.character_id, change.troupe_id, change.starts_at, at)
    left = max(0, games_needed(change) - played)
    until = ends_at(change)
    assert until is not None
    return Lasting(active=left > 0 or at < until, games_left=left, ends_at=until)


@dataclass(frozen=True)
class Changed:
    """A background as it stands for now: "Resources 3 (+1 this month, Crafts)"."""

    trait: str
    # Which of a background bought once each: the Retainer's or identity's name.
    detail: str
    rating: int
    now: int
    changes: list[tuple[BackgroundChange, Lasting]]


def changed(db: Session, character: Character) -> list[Changed]:
    """The character's backgrounds raised or lowered for now, each with its rating on
    the sheet and as it stands."""
    held = [
        (c, h)
        for c in db.scalars(
            select(BackgroundChange)
            .where(BackgroundChange.character_id == character.id)
            .order_by(BackgroundChange.starts_at)
        )
        if (h := lasting(db, c)).active
    ]
    if not held:
        return []
    ratings = {
        (row.definition.name, row.trait.detail or ""): row.trait.rating or 0
        for row in sheet_rows(db, character)
        if row.category.key == "backgrounds"
    }
    found: list[Changed] = []
    for trait, detail in dict.fromkeys((c.trait, c.detail) for c, _ in held):
        mine = [(c, h) for c, h in held if (c.trait, c.detail) == (trait, detail)]
        rating = ratings.get((trait, detail), 0)
        moved = rating + sum(c.delta + h.returned for c, h in mine)
        found.append(Changed(trait, detail, rating, max(0, min(HIGHEST, moved)), mine))
    return found


# --- applying them from a response ------------------------------------------------------


@dataclass(frozen=True)
class Applied:
    """An effect applied from a response, as staff see it there."""

    id: uuid.UUID
    kind: str
    character_name: str
    text: str


def target_choices(db: Session, troupe: Troupe) -> list[Character]:
    """Who an effect on another character can be aimed at: the troupe's active player
    characters, whose downtimes it runs."""
    return list(
        db.scalars(
            select(Character)
            .where(
                Character.home_troupe_id == troupe.id,
                Character.kind == "pc",
                Character.status == "active",
            )
            .order_by(Character.name)
        )
    )


def indirect_cost(db: Session, item: WorkItem) -> int | None:
    """What an indirect attack through this general influence action costs its target:
    one action for every 2 levels (p. 512). None for an answer that is not one."""
    influence_type = influence.type_of(item.question.action_kind)
    if influence_type is None:
        return None
    action = influence.answer_action(
        rules_for(db, item.character), influence_type, item.answer.structured
    )
    if action is None or not action.general or action.level is None:
        return None
    return action.level // 2


def hungry_dead_owed(db: Session, target: Character) -> bool:
    """The target owes Call of the Hungry Dead's action still: not taken off yet, or
    taken off a downtime still open."""
    return (
        db.scalar(
            select(OwedAction.id)
            .outerjoin(CycleParticipant, OwedAction.participant_id == CycleParticipant.id)
            .outerjoin(DowntimeCycle, CycleParticipant.cycle_id == DowntimeCycle.id)
            .where(
                OwedAction.character_id == target.id,
                OwedAction.source == "hungry_dead",
                OwedAction.participant_id.is_(None) | DowntimeCycle.status.in_(("draft", "open")),
            )
            .limit(1)
        )
        is not None
    )


def overtaxed_now(db: Session, character: Character) -> BackgroundChange | None:
    """The character's overtaxed Resources still recovering, the latest first."""
    for change in db.scalars(
        select(BackgroundChange)
        .where(
            BackgroundChange.character_id == character.id, BackgroundChange.source == "overtaxed"
        )
        .order_by(BackgroundChange.starts_at.desc())
    ):
        if lasting(db, change).active:
            return change
    return None


@dataclass(frozen=True)
class Lowering:
    """What staff choose for a background lowered from a response."""

    trait: str
    dots: int
    reason: str
    recovery: Recovery
    detail: str = ""
    until: datetime | None = None
    reason_shown: bool = False


def apply(
    db: Session,
    actor: User,
    troupe: Troupe,
    item: WorkItem,
    kind: Kind,
    target_id: uuid.UUID | None = None,
    lowering: Lowering | None = None,
    award: AwardKind | None = None,
    finding: Finding | None = None,
) -> None:
    character = item.character
    response_id = item.response.id
    if kind == LETTER_EXAMINED:
        # It records itself in the log.
        letter_examinations.find(db, actor, troupe, item, finding)
        return
    if kind == LETTER_AWARD:
        if award is None:
            raise unprocessable("Choose which letter award.")
        # It records itself in the log.
        letter_awards.award(db, actor, troupe, character, award, response_id)
        return
    if kind in AIMED:
        target = db.get(Character, target_id) if target_id else None
        if target is None or target not in target_choices(db, troupe):
            raise unprocessable("Choose a character of this troupe.")
        if kind == "lowered":
            if lowering is None:
                raise unprocessable("Choose the background, the dots and why.")
            # It records itself in the log.
            lowered_backgrounds.lower(
                db,
                actor,
                target,
                troupe,
                trait=lowering.trait,
                detail=lowering.detail,
                dots=lowering.dots,
                reason=lowering.reason,
                recovery=lowering.recovery,
                until=lowering.until,
                reason_shown=lowering.reason_shown,
                response_id=response_id,
            )
            return
        if kind == "hungry_dead":
            if hungry_dead_owed(db, target):
                raise conflict(
                    f"{target.name} already loses an action to Call of the Hungry Dead; "
                    "it doesn't stack."
                )
            amount, reason = 1, "Call of the Hungry Dead against you"
        else:
            cost = indirect_cost(db, item)
            if cost is None:
                raise unprocessable("Only a general influence action makes an indirect attack.")
            if cost == 0:
                raise unprocessable("A level-1 action costs its target no actions.")
            amount, reason = cost, "Indirect influence attack against you"
        downtimes.owe_actions(
            db, actor, target, amount, reason, source=kind, response_id=response_id
        )
        what, subject = f"{NAMES[kind]} (−{amount})", target
    elif kind in BOOSTS:
        trait, delta = BOOSTS[kind]
        db.add(
            BackgroundChange(
                character_id=character.id,
                troupe_id=troupe.id,
                trait=trait,
                delta=delta,
                source=kind,
                response_id=response_id,
                starts_at=now(),
                added_by=actor.id,
            )
        )
        what, subject = f"{NAMES[kind]}: {trait} +{delta} this month", character
    elif kind == "overtaxed":
        trait, delta = OVERTAXED
        starts = now()
        db.add(
            BackgroundChange(
                character_id=character.id,
                troupe_id=troupe.id,
                trait=trait,
                delta=delta,
                source=kind,
                response_id=response_id,
                starts_at=starts,
                games=OVERTAXED_GAMES,
                # Three months on the troupe's clock (#1226), as influence counts a
                # month on.
                ends_at=a_month_on(starts, troupe_zones.rule_zone(troupe), OVERTAXED_MONTHS),
                added_by=actor.id,
            )
        )
        what, subject = f"Overtaxed Resources ({delta})", character
    else:
        change = overtaxed_now(db, character)
        if change is None:
            raise unprocessable(f"{character.name}'s Resources are not recovering from overtaxing.")
        if change.halved_by_response_id is not None:
            raise conflict("Its recovery is already halved.")
        change.halved_by_response_id = response_id
        what, subject = "Recovering from overtaxing (the wait halved)", character
    db.flush()
    audit.record(
        db,
        actor,
        "downtime.effect_applied",
        troupe_id=troupe.id,
        character_id=subject.id,
        what=what,
    )


def applied(db: Session, item: WorkItem) -> list[Applied]:
    """The effects applied from this response."""
    response_id = item.response.id
    found: list[Applied] = []
    for debt, name in db.execute(
        select(OwedAction, Character.name)
        .join(Character, OwedAction.character_id == Character.id)
        .where(OwedAction.response_id == response_id)
        .order_by(OwedAction.created_at, OwedAction.id)
    ):
        kind = debt.source or ""
        found.append(
            Applied(debt.id, kind, name, f"{NAMES.get(kind, kind)}: {name} −{debt.amount}")
        )
    for change, name in db.execute(
        select(BackgroundChange, Character.name)
        .join(Character, BackgroundChange.character_id == Character.id)
        .where(
            (BackgroundChange.response_id == response_id)
            | (BackgroundChange.halved_by_response_id == response_id)
        )
        .order_by(BackgroundChange.created_at, BackgroundChange.id)
    ):
        if change.source == LOWERED:
            text = f"{name}'s {lowered_backgrounds.text(db, change)}"
            found.append(Applied(change.id, LOWERED, name, text))
        elif change.response_id != response_id:
            text = "Recovering from overtaxing: the wait halved"
            found.append(Applied(change.id, "recovery", name, text))
        elif change.source == "overtaxed":
            text = f"Overtaxed: {change.trait} {change.delta} for six games or three months"
            found.append(Applied(change.id, "overtaxed", name, text))
        else:
            text = f"{NAMES[change.source]}: {change.trait} +{change.delta} this month"
            found.append(Applied(change.id, change.source, name, text))
    for row, name in letter_awards.from_response(db, response_id):
        found.append(Applied(row.id, LETTER_AWARD, name, letter_awards.text(db, row, name)))
    for examined, text in letter_examinations.from_response(db, response_id):
        found.append(Applied(examined.id, LETTER_EXAMINED, item.character.name, text))
    return found


def remove(db: Session, actor: User, troupe: Troupe, item: WorkItem, effect_id: uuid.UUID) -> None:
    """Take back an effect applied from this response: owed actions given back, a
    background put back, the recovery's wait no longer halved, a letter award not
    yet used undone, or what examining a letter found."""
    response_id = item.response.id
    award = db.get(LetterAward, effect_id)
    if award is not None and award.response_id == response_id:
        # It records itself in the log.
        letter_awards.take_back(db, actor, award)
        return
    examined = db.get(LetterExamination, effect_id)
    if examined is not None and examined.response_id == response_id:
        # It records itself in the log.
        letter_examinations.take_back(db, actor, examined)
        return
    debt = db.get(OwedAction, effect_id)
    if debt is not None and debt.response_id == response_id:
        for adjustment in db.scalars(
            select(AllowanceAdjustment).where(AllowanceAdjustment.owed_action_id == debt.id)
        ):
            db.delete(adjustment)
        what = f"{NAMES.get(debt.source or '', 'Owed actions')} (−{debt.amount})"
        subject_id = debt.character_id
        db.delete(debt)
    else:
        change = db.get(BackgroundChange, effect_id)
        if change is None:
            raise unprocessable("No such effect on this response.")
        subject_id = change.character_id
        if change.halved_by_response_id == response_id and change.response_id != response_id:
            change.halved_by_response_id = None
            what = "Recovering from overtaxing (the wait halved)"
        elif change.response_id == response_id:
            what = f"{NAMES[change.source]}: {change.trait} {change.delta:+d}"
            if change.source == LOWERED:
                what = lowered_backgrounds.text(db, change)
            db.delete(change)
        else:
            raise unprocessable("No such effect on this response.")
    db.flush()
    audit.record(
        db,
        actor,
        "downtime.effect_removed",
        troupe_id=troupe.id,
        character_id=subject_id,
        what=what,
    )
