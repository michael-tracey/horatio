"""Any background staff lower for a while (#1373). Attacks from other characters can
lower a background for a time: as a general rule a lost dot comes back after two games
or a month, whichever is longer, so three dots take six games or three months (MET: VtM
core p. 98).

Staff lower one from a downtime response (horatio.downtime_effects) or from the
character's page, saying how many dots, why, and how they come back:

- **book**: a dot back for every two games played and every month passed since, by
  the troupe's clock (horatio.influence_effects.games_since and a_month_on), the
  slower of the two counting;
- **date**: all back on a date;
- **staff**: all back when staff say.

Staff can give the dots back early from the character's page. The lowered rating is
what counts while it lasts: the Play View's uses a game and Herd, and the downtime
allowance and feeding worked out from the sheet when a cycle opens. It never goes below
0 and never changes the sheet, so nothing is refunded or charged.

Influences keep their own attacks (horatio.influence_effects), and Generation is never
lost for a while, so neither is lowered here. A quest's consequence (#1378) lowers a
background through `lower`, as staff do.
"""

import uuid
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal, get_args

from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, influence, request_cache, troupe_zones
from horatio.models import BackgroundChange, Character, Troupe, User
from horatio.sheets import sheet_rows, unprocessable

LOWERED = "lowered"
Recovery = Literal["book", "date", "staff"]
RECOVERIES: tuple[Recovery, ...] = get_args(Recovery)
# The book's recovery: a dot back for every two games and every month (p. 98).
GAMES_A_DOT = 2
# Never lowered here: Generation, and the influences, which their own attacks lower.
KEPT_OUT = frozenset({"Generation", *influence.TRAITS.values()})


def now() -> datetime:
    return datetime.now(UTC)


@dataclass(frozen=True)
class Choice:
    """A background staff can lower: its rating on the sheet and as it stands now."""

    trait: str
    detail: str
    rating: int
    now: int


def choices(db: Session, character: Character) -> list[Choice]:
    """The character's backgrounds staff can lower, in sheet order: those it holds,
    still above 0 as they stand now."""
    from horatio import downtime_effects

    standing = {(c.trait, c.detail): c.now for c in downtime_effects.changed(db, character)}
    found: list[Choice] = []
    for row in sheet_rows(db, character):
        name = row.definition.name
        if row.category.key != "backgrounds" or name in KEPT_OUT:
            continue
        rating = row.trait.rating or 0
        detail = row.trait.detail or ""
        stands = standing.get((name, detail), rating)
        if rating > 0 and stands > 0:
            found.append(Choice(name, detail, rating, stands))
    return found


def lowered_by(db: Session, character: Character) -> dict[tuple[str, str], int]:
    """How far staff have each background down now, by (trait, detail): a negative
    number, less any dots already back. Only staff's lowering counts towards uses and
    allowances; Crafts, Performance and overtaxing show on the sheet alone."""
    from horatio import downtime_effects

    def read(ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, tuple[BackgroundChange, ...]]:
        rows: dict[uuid.UUID, list[BackgroundChange]] = {}
        for change in db.scalars(
            select(BackgroundChange).where(
                BackgroundChange.character_id.in_(ids),
                BackgroundChange.source == LOWERED,
                BackgroundChange.ended_at.is_(None),
            )
        ):
            rows.setdefault(change.character_id, []).append(change)
        return {k: tuple(v) for k, v in rows.items()}

    found: dict[tuple[str, str], int] = defaultdict(int)
    for change in request_cache.per_character(db, "lowered_by", character.id, read, ()):
        held = downtime_effects.lasting(db, change)
        if held.active:
            found[(change.trait, change.detail)] += change.delta + held.returned
    return dict(found)


def rating_now(rating: int, lowered: int) -> int:
    """A rating as it stands with what staff have lowered: never below 0."""
    return max(0, rating + lowered)


def named(trait: str, detail: str) -> str:
    return f"{trait} ({detail})" if detail else trait


def recovery_text(db: Session, change: BackgroundChange) -> str:
    """How its dots come back, for the response's list and the log: a date on the troupe's
    clock (horatio.troupe_zones.rule_day, #1771)."""
    if change.recovery == "book":
        return "a dot back every two games or a month"
    if change.recovery == "date":
        assert change.ends_at is not None
        day = troupe_zones.rule_day(db.get(Troupe, change.troupe_id), change.ends_at)
        return f"all back on {day.isoformat()}"
    return "until staff give it back"


def text(db: Session, change: BackgroundChange) -> str:
    """ "Herd −1, lowered: a dot back every two games or a month"."""
    what = named(change.trait, change.detail)
    return f"{what} −{-change.delta}, lowered: {recovery_text(db, change)}"


def lower(
    db: Session,
    actor: User,
    character: Character,
    troupe: Troupe,
    *,
    trait: str,
    dots: int,
    reason: str,
    recovery: Recovery,
    detail: str = "",
    until: datetime | None = None,
    reason_shown: bool = False,
    response_id: uuid.UUID | None = None,
) -> BackgroundChange:
    """Lower one of the character's backgrounds for a while, by `dots`, to no less than
    0. The caller checks the actor may (horatio.permissions.TroupeAction.ADJUST_ALLOWANCES)."""
    reason = reason.strip()
    if not reason:
        raise unprocessable("Say why the background is lowered.")
    if recovery not in RECOVERIES:
        raise unprocessable("Choose how the dots come back.")
    if trait in KEPT_OUT:
        if trait in influence.TRAITS.values():
            raise unprocessable("Influences are lowered by influence attacks, not here.")
        raise unprocessable(f"{trait} can't be lowered for a while.")
    choice = next(
        (c for c in choices(db, character) if (c.trait, c.detail) == (trait, detail)), None
    )
    if choice is None:
        raise unprocessable(f"{character.name} has no {named(trait, detail)} left to lower.")
    if dots < 1:
        raise unprocessable("Lower it by at least 1 dot.")
    if dots > choice.now:
        raise unprocessable(
            f"{named(trait, detail)} is at {choice.now} now; it can lose no more than that."
        )
    starts = now()
    if recovery == "date":
        if until is None or until <= starts:
            raise unprocessable("Choose a date still to come for the dots to come back.")
    else:
        until = None
    change = BackgroundChange(
        character_id=character.id,
        troupe_id=troupe.id,
        trait=trait,
        detail=detail,
        delta=-dots,
        source=LOWERED,
        recovery=recovery,
        reason=reason,
        reason_shown=reason_shown,
        response_id=response_id,
        starts_at=starts,
        ends_at=until,
        added_by=actor.id,
    )
    db.add(change)
    db.flush()
    audit.record(
        db,
        actor,
        "background.lowered",
        troupe_id=troupe.id,
        character_id=character.id,
        # Not why: its player reads the character's log, and staff may keep it back.
        what=text(db, change),
    )
    return change


def give_back(db: Session, actor: User, change: BackgroundChange) -> None:
    """Staff give a lowered background's dots back now, before their time."""
    from horatio import downtime_effects

    if change.source != LOWERED or not downtime_effects.lasting(db, change).active:
        raise unprocessable("That background isn't lowered now.")
    change.ended_at = now()
    change.ended_by = actor.id
    db.flush()
    audit.record(
        db,
        actor,
        "background.given_back",
        troupe_id=change.troupe_id,
        character_id=change.character_id,
        what=named(change.trait, change.detail),
    )
