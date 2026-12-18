"""Letter awards (#1494): a power over letters that players don't pick from the
letters page. They ask for it in a downtime, and a storyteller awards it from the
response as a downtime effect (horatio.downtime_effects). It is good for one letter,
until the troupe's next cycle opens, then lapses unused. A letter refused or stopped
before delivery gives its award back; one delivered, lost or ended doesn't.

Each kind is turned on by its own troupe option (`letters.LetterSettings`), off by
default: with it off, staff can't award it, and a letter can't use it. A new kind is a
key in `AwardKind` and an `Offer` in `OFFERS`, naming it and its option.

- **hide**: hide a letter away, to be delivered on a date or when staff say
  (horatio.letters: hidden letters).
- **forge** (#1495): write a letter as another character of the troupe, under its seal
  (horatio.letters: forged letters).
- **secret**: secret writing (#1496), a part in cipher or invisible ink beneath what
  anyone can read, read only by those staff say (horatio.letters: secret writing).
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal, cast, get_args

from fastapi import HTTPException, status
from sqlalchemy import exists, select
from sqlalchemy.orm import Session

from horatio import audit
from horatio.models import Character, DowntimeCycle, Letter, LetterAward, Troupe, User

AwardKind = Literal["hide", "secret", "forge"]
KINDS: tuple[AwardKind, ...] = get_args(AwardKind)
HIDE: AwardKind = "hide"
SECRET: AwardKind = "secret"
FORGE: AwardKind = "forge"


@dataclass(frozen=True)
class Offer:
    """A kind of award: what it's called, and the troupe's letter option that turns it
    on (a field of `letters.LetterSettings`)."""

    name: str
    option: str


OFFERS: dict[AwardKind, Offer] = {
    HIDE: Offer("May hide a letter", "hidden"),
    SECRET: Offer("May use secret writing", "secret_writing"),
    FORGE: Offer("May forge a letter", "forgery"),
}


def now() -> datetime:
    return datetime.now(UTC)


def offered(troupe: Troupe) -> list[AwardKind]:
    """The kinds the troupe turned on."""
    from horatio import letters  # imports this module

    found = letters.settings_of(troupe)
    return [k for k in KINDS if getattr(found, OFFERS[k].option)]


def lasting(db: Session, award: LetterAward, at: datetime | None = None) -> bool:
    """Good still: no cycle of its troupe has opened since it was awarded."""
    at = at or now()
    later = db.scalar(
        select(
            exists().where(
                DowntimeCycle.troupe_id == award.troupe_id,
                DowntimeCycle.opened_at > award.awarded_at,
                DowntimeCycle.opened_at <= at,
            )
        )
    )
    return not later


def held(
    db: Session, troupe: Troupe, character: Character, kind: AwardKind | None = None
) -> list[LetterAward]:
    """The character's awards in the troupe good now and not used, oldest first."""
    query = select(LetterAward).where(
        LetterAward.troupe_id == troupe.id,
        LetterAward.character_id == character.id,
        LetterAward.letter_id.is_(None),
    )
    if kind is not None:
        query = query.where(LetterAward.kind == kind)
    found = db.scalars(query.order_by(LetterAward.awarded_at, LetterAward.id))
    return [a for a in found if a.kind in offered(troupe) and lasting(db, a)]


def kinds_held(db: Session, troupe: Troupe, character: Character) -> list[AwardKind]:
    """The kinds the character can use on a letter in the troupe now."""
    found = {a.kind for a in held(db, troupe, character)}
    return [k for k in KINDS if k in found]


def missing(character: Character, kind: AwardKind) -> HTTPException:
    return HTTPException(
        status.HTTP_409_CONFLICT,
        f"{character.name} holds no “{OFFERS[kind].name}” award now: storytellers award it"
        " from a downtime, until the troupe's next cycle opens.",
    )


def award(
    db: Session,
    actor: User,
    troupe: Troupe,
    character: Character,
    kind: AwardKind,
    response_id: uuid.UUID | None,
) -> LetterAward:
    """Award the character `kind`, from a downtime response, until the troupe's next
    cycle opens. Once from each response."""
    if kind not in offered(troupe):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"{troupe.name} doesn't award “{OFFERS[kind].name}”: turn it on under"
            " Settings › Between characters.",
        )
    if response_id is not None and db.scalar(
        select(LetterAward.id).where(
            LetterAward.response_id == response_id, LetterAward.kind == kind
        )
    ):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"“{OFFERS[kind].name}” is awarded from this response already.",
        )
    row = LetterAward(
        troupe_id=troupe.id,
        character_id=character.id,
        kind=kind,
        response_id=response_id,
        awarded_at=now(),
        awarded_by_id=actor.id,
    )
    db.add(row)
    db.flush()
    audit.record(
        db,
        actor,
        "downtime.effect_applied",
        troupe_id=troupe.id,
        character_id=character.id,
        what=f"{OFFERS[kind].name} (until the next cycle opens)",
    )
    return row


def take_back(db: Session, actor: User, row: LetterAward) -> None:
    """Undo an award, unless it went on a letter already."""
    kind = cast(AwardKind, row.kind)
    if row.letter_id is not None:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"“{OFFERS[kind].name}” went on a letter already: end that letter instead.",
        )
    db.delete(row)
    db.flush()
    audit.record(
        db,
        actor,
        "downtime.effect_removed",
        troupe_id=row.troupe_id,
        character_id=row.character_id,
        what=OFFERS[kind].name,
    )


def use(
    db: Session, troupe: Troupe, character: Character, kind: AwardKind, letter: Letter
) -> LetterAward:
    """Put the character's oldest award of `kind` on `letter`, as it is sent."""
    found = held(db, troupe, character, kind)
    if not found:
        raise missing(character, kind)
    found[0].letter_id = letter.id
    db.flush()
    return found[0]


def give_back(db: Session, letter: Letter) -> None:
    """A letter refused or stopped gives its awards back, good until they'd lapse."""
    for row in on_letter(db, letter):
        row.letter_id = None
    db.flush()


def on_letter(db: Session, letter: Letter) -> list[LetterAward]:
    return list(db.scalars(select(LetterAward).where(LetterAward.letter_id == letter.id)))


def from_response(db: Session, response_id: uuid.UUID) -> list[tuple[LetterAward, str]]:
    """The awards made from a response, each with its character's name."""
    return [
        (row, name)
        for row, name in db.execute(
            select(LetterAward, Character.name)
            .join(Character, LetterAward.character_id == Character.id)
            .where(LetterAward.response_id == response_id)
            .order_by(LetterAward.created_at, LetterAward.id)
        )
    ]


def text(db: Session, row: LetterAward, name: str) -> str:
    """An award as staff see it on the response: "May hide a letter: Agnes Wren, until
    the next cycle opens", "(used)" or "(lapsed)"."""
    kind = cast(AwardKind, row.kind)
    words = f"{OFFERS[kind].name}: {name}"
    if row.letter_id is not None:
        return f"{words} (used)"
    if not lasting(db, row):
        return f"{words} (lapsed)"
    return f"{words}, until the next cycle opens"
