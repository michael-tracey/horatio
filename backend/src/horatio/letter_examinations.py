"""Examining a letter (#1495): a character who suspects a letter it holds can have it
examined, but only as a downtime action, "Examine a letter" (horatio.keywords),
offered while the troupe has forgery on (`letters.LetterSettings.forgery`). The
action names the letter, one delivered to the character in the troupe.

Staff resolve it from that action's response, as a downtime effect
(horatio.downtime_effects): what was found is nothing, that it is a forgery (only of
a letter that is one), or who really wrote it (for a forged letter, or one under an
alias or unsigned, its real sender). It shows on the letter for that character alone,
to whoever reads as it, and to staff. Its writer is never told, unless staff choose
to tell them themselves.
"""

import uuid
from typing import Literal, get_args

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, keywords, letters
from horatio.models import Character, Letter, LetterExamination, LetterRecipient, Troupe, User
from horatio.responses import WorkItem

Finding = Literal["nothing", "forgery", "writer"]
FINDINGS: tuple[Finding, ...] = get_args(Finding)
NOTHING, FORGERY, WRITER = "nothing", "forgery", "writer"
FINDING_NAMES: dict[str, str] = {
    NOTHING: "Nothing found",
    FORGERY: "It's a forgery",
    WRITER: "Who really wrote it",
}


def on(troupe: Troupe) -> bool:
    """Characters examine letters while the troupe has forgery on."""
    return letters.settings_of(troupe).forgery


def held(db: Session, troupe_id: uuid.UUID, character_id: uuid.UUID) -> list[Letter]:
    """The letters the character holds in the troupe, newest first: those it can have
    examined. Delivered to it, or passed on to it in a package (#1497), and neither
    burned nor passed on since."""
    received = select(LetterRecipient.letter_id).where(
        LetterRecipient.character_id == character_id,
        LetterRecipient.delivered_at.is_not(None),
        # One it burned is gone for it (#1498).
        LetterRecipient.burned_at.is_(None),
        # So is one it passed on in a package (#1497).
        LetterRecipient.passed_at.is_(None),
    )
    return list(
        db.scalars(
            select(Letter)
            .where(Letter.troupe_id == troupe_id, Letter.id.in_(received))
            .order_by(Letter.delivered_at.desc(), Letter.id)
        )
    )


def examining(db: Session, item: WorkItem) -> Letter | None:
    """The letter the response's action examines: an Examine a letter action naming
    one its character holds. None for any other answer."""
    structured = item.answer.structured
    key = keywords.keyword_of(structured)
    if key is None:
        return None
    found = keywords.by_key(keywords.troupe_keywords(db, item.cycle.troupe_id)).get(key)
    if found is None or not found.asks("letter"):
        return None
    try:
        letter_id = uuid.UUID(str(structured.get(keywords.LETTER)))
    except ValueError:
        return None
    letter = db.get(Letter, letter_id)
    if letter is None or letter.troupe_id != item.cycle.troupe_id:
        return None
    if letter not in held(db, letter.troupe_id, item.character.id):
        return None
    return letter


def words(row: LetterExamination, letter: Letter) -> str:
    """What was found, as the character's player reads it: "Nothing out of the ordinary
    was found.", "It's a forgery.", "It's a forgery, written by Marcus Vale."."""
    if row.finding == FORGERY:
        return "It's a forgery."
    if row.finding == WRITER:
        writer = row.writer_name or "someone no longer known"
        if letter.forged_as_name is not None:
            return f"It's a forgery, written by {writer}."
        return f"It was written by {writer}."
    return "Nothing out of the ordinary was found."


def text(row: LetterExamination, letter: Letter, name: str) -> str:
    """A finding as staff see it on the response: "Examining “A favour” (Agnes Wren):
    It's a forgery."."""
    return f"Examining “{letter.subject}” ({name}): {words(row, letter)}"


def find(
    db: Session, actor: User, troupe: Troupe, item: WorkItem, finding: Finding | None
) -> LetterExamination:
    """Record what examining the letter found, from the action's response: once each."""
    letter = examining(db, item)
    if letter is None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Only an Examine a letter action naming a letter its character holds finds anything.",
        )
    if finding not in FINDINGS:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Choose what was found: nothing, a forgery, or who really wrote it.",
        )
    if finding == FORGERY and letter.forged_as_name is None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "That letter isn't forged: find nothing, or who wrote it.",
        )
    if db.scalar(
        select(LetterExamination.id).where(LetterExamination.response_id == item.response.id)
    ):
        raise HTTPException(
            status.HTTP_409_CONFLICT, "What the examination found is recorded already."
        )
    row = LetterExamination(
        troupe_id=troupe.id,
        letter_id=letter.id,
        character_id=item.character.id,
        response_id=item.response.id,
        finding=finding,
        writer_name=letter.sender_name if finding == WRITER else None,
        found_by_id=actor.id,
    )
    db.add(row)
    db.flush()
    audit.record(
        db,
        actor,
        "downtime.effect_applied",
        troupe_id=troupe.id,
        character_id=item.character.id,
        what=text(row, letter, item.character.name),
    )
    return row


def take_back(db: Session, actor: User, row: LetterExamination) -> None:
    letter = db.get_one(Letter, row.letter_id)
    character = db.get_one(Character, row.character_id)
    what = text(row, letter, character.name)
    db.delete(row)
    db.flush()
    audit.record(
        db,
        actor,
        "downtime.effect_removed",
        troupe_id=row.troupe_id,
        character_id=row.character_id,
        what=what,
    )


def from_response(db: Session, response_id: uuid.UUID) -> list[tuple[LetterExamination, str]]:
    """What examining found from a response, with its character's name and the letter's
    subject, as staff see it there."""
    found: list[tuple[LetterExamination, str]] = []
    for row, name in db.execute(
        select(LetterExamination, Character.name)
        .join(Character, LetterExamination.character_id == Character.id)
        .where(LetterExamination.response_id == response_id)
    ):
        found.append((row, text(row, db.get_one(Letter, row.letter_id), name)))
    return found


def of_letter(
    db: Session, letter: Letter, character_ids: set[uuid.UUID] | None = None
) -> list[tuple[LetterExamination, str]]:
    """What examining the letter found, oldest first, each with its character's name:
    for those characters only, or for all with None (staff)."""
    query = (
        select(LetterExamination, Character.name)
        .join(Character, LetterExamination.character_id == Character.id)
        .where(LetterExamination.letter_id == letter.id)
        .order_by(LetterExamination.created_at, LetterExamination.id)
    )
    if character_ids is not None:
        if not character_ids:
            return []
        query = query.where(LetterExamination.character_id.in_(character_ids))
    return [(row, name) for row, name in db.execute(query)]
