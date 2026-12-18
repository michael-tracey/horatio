"""Packages (#1497): a letter with something enclosed, where the troupe turns them on
under Settings › Between characters (`letters.LetterSettings.packages`), off by
default. What can be enclosed is one thing the sender holds in the letter's troupe:

- **an item** (horatio.equipment), held by the sender, a character of the troupe's
  own, for a character of the troupe's own, as equipment passes between characters;
- **a letter** delivered to the sender and still theirs (not burned, nor passed on),
  which its recipient then reads as the sender could: so letters are handed on. A
  hidden letter not yet gone is in nobody's hands, so it can't be.

A package goes to one character. **Sending one takes a downtime action**
(`package_downtime`, on by default): the downtime form offers "Send a package"
(horatio.keywords), whose answer is the letter, with who it goes to, its subject and
what is enclosed; staff accept or refuse it from its response (`accept`, `refuse`).
Accepted, the letter is sent at once, needing no approval and counting for nothing
against the allowance, and waits to go out as the troupe delivers letters. With the
option off, the write-letter page offers "Enclose something" (`enclose`), and the
package goes through the troupe's usual approval.

**The enclosure moves only on delivery** (`arrive`), once: its row is locked, and it
moves only while it is still waiting, whoever delivers it (the worker, a storyteller's
Deliver or Deliver now). Until then it stays with its sender, and nothing else can
enclose it. Refused, stopped, returned or ended, it never leaves (`stays`). One no
longer its sender's when the letter arrives (given away, discarded, taken back) is
`gone`, and the letter arrives without it. Waylaying a package's courier (#1474),
staff choose whether the enclosure is taken, and by whom (`take`)."""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import TYPE_CHECKING, Any, Literal

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, equipment, keywords
from horatio.models import (
    Character,
    EquipmentItem,
    Letter,
    LetterEnclosure,
    LetterRecipient,
    Troupe,
    User,
)

if TYPE_CHECKING:
    from horatio.responses import WorkItem

Kind = Literal["item", "letter"]
ITEM: Kind = "item"
LETTER: Kind = "letter"
WAITING, ARRIVED, STAYED, TAKEN, GONE, REFUSED = (
    "waiting",
    "arrived",
    "stayed",
    "taken",
    "gone",
    "refused",
)


def unprocessable(message: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, message)


def conflict(message: str) -> HTTPException:
    return HTTPException(status.HTTP_409_CONFLICT, message)


# --- the troupe's options ------------------------------------------------------------------


def on(troupe: Troupe) -> bool:
    """The troupe uses letters, and packages with them."""
    from horatio import letters

    found = letters.settings_of(troupe)
    return found.mode != letters.OFF and found.packages


def by_downtime(troupe: Troupe) -> bool:
    """Packages are sent as a downtime action."""
    from horatio import letters

    return on(troupe) and letters.settings_of(troupe).package_downtime


def with_letters(troupe: Troupe) -> bool:
    """Packages are sent from the write-letter page, as letters are."""
    from horatio import letters

    return on(troupe) and not letters.settings_of(troupe).package_downtime


# --- what a character can enclose --------------------------------------------------------


@dataclass(frozen=True)
class Choice:
    """Something the character can enclose: `key` is "item:<id>" or "letter:<id>"."""

    key: str
    kind: Kind
    name: str


def key_of(kind: str, found_id: uuid.UUID) -> str:
    return f"{kind}:{found_id}"


def parsed(key: str) -> tuple[Kind, uuid.UUID]:
    kind, _, raw = key.partition(":")
    try:
        found_id = uuid.UUID(raw)
    except ValueError:
        found_id = None
    if found_id is None or kind not in (ITEM, LETTER):
        raise unprocessable("Choose something your character holds to enclose.")
    return ITEM if kind == ITEM else LETTER, found_id


def on_their_way(
    db: Session, troupe_id: uuid.UUID, but: Letter | None = None
) -> list[LetterEnclosure]:
    """The troupe's enclosures in letters sent and not yet delivered (or, with `but`,
    in any letter but that one, drafts aside): nothing else can enclose them."""
    from horatio import letters

    query = (
        select(LetterEnclosure)
        .join(Letter, Letter.id == LetterEnclosure.letter_id)
        .where(
            LetterEnclosure.troupe_id == troupe_id,
            LetterEnclosure.state == WAITING,
            Letter.state.in_(letters.UNSENT),
        )
    )
    if but is not None:
        query = query.where(Letter.id != but.id)
    return list(db.scalars(query))


def items_held(db: Session, troupe: Troupe, character: Character) -> list[EquipmentItem]:
    """The character's items it can enclose: held, as one of the troupe's own."""
    if equipment.home_of(character) != troupe.id:
        return []
    return list(equipment.items_of(db, character))


def letters_held(db: Session, troupe: Troupe, character: Character) -> list[Letter]:
    """The troupe's letters delivered to the character and still its own: not burned
    (#1498), nor passed on, newest first. A hidden letter not yet gone (#1494) was
    delivered to nobody, so it is never here."""
    rows = select(LetterRecipient.letter_id).where(
        LetterRecipient.character_id == character.id,
        LetterRecipient.delivered_at.is_not(None),
        LetterRecipient.burned_at.is_(None),
        LetterRecipient.passed_at.is_(None),
    )
    return list(
        db.scalars(
            select(Letter)
            .where(Letter.troupe_id == troupe.id, Letter.id.in_(rows))
            .order_by(Letter.delivered_at.desc(), Letter.id)
        )
    )


def letter_name(db: Session, character: Character, letter: Letter) -> str:
    """A letter as the character holding it reads it: “A favour”, from Agnes Wren; or
    A letter in Arabic, from ..., in a language it doesn't know (#1474)."""
    from horatio import letters

    readable = letter.language is None or letters.knows_language(db, character, letter.language)
    subject = f"“{letter.subject}”" if readable else f"A letter in {letter.language}"
    return f"{subject}, from {letters.shown_sender(letter)}"


def choices(
    db: Session, troupe: Troupe, character: Character, but: Letter | None = None
) -> list[Choice]:
    """What the character can enclose in the troupe now: its items, then its letters,
    leaving out any on their way in another package already."""
    busy = {(e.kind, e.item_id or e.enclosed_letter_id) for e in on_their_way(db, troupe.id, but)}
    found = [
        Choice(key_of(ITEM, i.id), ITEM, i.name)
        for i in items_held(db, troupe, character)
        if (ITEM, i.id) not in busy
    ]
    found += [
        Choice(key_of(LETTER, lt.id), LETTER, letter_name(db, character, lt))
        for lt in letters_held(db, troupe, character)
        if (LETTER, lt.id) not in busy
    ]
    return found


def recipients(db: Session, troupe: Troupe, character: Character) -> list[Character]:
    """Whom the character's package can go to, as the letters' pickers offer players
    them (horatio.letters.choices)."""
    from horatio import letters

    return [c for c in letters.choices(db, troupe, as_staff=False) if c.id != character.id]


def chosen(
    db: Session, troupe: Troupe, character: Character, key: str, but: Letter | None = None
) -> Choice:
    """The thing `key` names, if the character can enclose it now."""
    parsed(key)
    found = next((c for c in choices(db, troupe, character, but) if c.key == key), None)
    if found is None:
        raise unprocessable(
            f"{character.name} doesn't hold that to enclose now, or it is on its way in"
            " another package."
        )
    return found


def check_recipient(db: Session, troupe: Troupe, choice: Choice, to: Sequence[Character]) -> None:
    """A package goes to one character; an item, to one of the troupe's own."""
    if len(to) != 1:
        raise unprocessable("A package goes to one character.")
    if choice.kind == ITEM and equipment.home_of(to[0]) != troupe.id:
        raise unprocessable(
            f"An item goes only to a character of {troupe.name}'s own, as equipment passes."
        )


# --- on a letter, from the write-letter page --------------------------------------------------


def of_letter(db: Session, letter: Letter, *, lock: bool = False) -> LetterEnclosure | None:
    query = select(LetterEnclosure).where(LetterEnclosure.letter_id == letter.id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    return db.scalar(query)


def enclose(db: Session, letter: Letter, key: str | None) -> None:
    """Enclose something in a draft, or with no `key`, nothing: where the troupe sends
    packages with letters, not as a downtime action."""
    from horatio import letters

    found = of_letter(db, letter)
    if not key:
        if found is not None:
            db.delete(found)
            db.flush()
        return
    troupe = db.get_one(Troupe, letter.troupe_id)
    if by_downtime(troupe):
        raise unprocessable(f"In {troupe.name} a package is sent as a downtime action.")
    if not on(troupe):
        raise unprocessable(f"{troupe.name} doesn't send packages.")
    sender = db.get(Character, letter.sender_id) if letter.sender_id else None
    if sender is None:
        raise letters.conflict("The character it is from is gone.")
    choice = chosen(db, troupe, sender, key, but=letter)
    kind, found_id = parsed(choice.key)
    if found is None:
        found = LetterEnclosure(
            troupe_id=troupe.id, letter_id=letter.id, from_name=sender.name, kind=kind, name=""
        )
        db.add(found)
    found.kind = kind
    found.from_character_id = sender.id
    found.from_name = sender.name
    found.item_id = found_id if kind == ITEM else None
    found.enclosed_letter_id = found_id if kind == LETTER else None
    found.name = choice.name
    found.state = WAITING
    db.flush()


def check_sending(db: Session, letter: Letter) -> None:
    """Before a draft with an enclosure is sent: the troupe still sends packages with
    letters, its sender still holds it, nothing else carries it, and it goes to one
    character (an item, to one of the troupe's own)."""
    found = of_letter(db, letter)
    if found is None:
        return
    troupe = db.get_one(Troupe, letter.troupe_id)
    if not with_letters(troupe):
        raise unprocessable(
            f"{troupe.name} doesn't send packages with letters now: take out what is enclosed."
        )
    sender = db.get(Character, letter.sender_id) if letter.sender_id else None
    if sender is None:
        raise conflict("The character it is from is gone.")
    choice = chosen(db, troupe, sender, key_of(found.kind, enclosed_id(found)), but=letter)
    rows = db.scalars(select(LetterRecipient).where(LetterRecipient.letter_id == letter.id))
    ids = [r.character_id for r in rows if r.character_id]
    to = list(db.scalars(select(Character).where(Character.id.in_(ids)))) if ids else []
    check_recipient(db, troupe, choice, to)
    found.name = choice.name


def enclosed_id(row: LetterEnclosure) -> uuid.UUID:
    found = row.item_id if row.kind == ITEM else row.enclosed_letter_id
    if found is None:
        raise conflict("What was enclosed is no longer kept.")
    return found


# --- moving it -------------------------------------------------------------------------------


def stays(db: Session, letter: Letter) -> None:
    """Its letter refused, stopped, returned, lost or ended: what it encloses never
    leaves its sender."""
    from horatio import letters

    found = of_letter(db, letter, lock=True)
    if found is not None and found.state == WAITING:
        found.state = STAYED
        found.settled_at = letters.now()
        db.flush()


def held_row(db: Session, letter_id: uuid.UUID, character_id: uuid.UUID) -> LetterRecipient | None:
    """The row by which the character holds a letter still, locked."""
    return db.scalar(
        select(LetterRecipient)
        .where(
            LetterRecipient.letter_id == letter_id,
            LetterRecipient.character_id == character_id,
            LetterRecipient.delivered_at.is_not(None),
            LetterRecipient.burned_at.is_(None),
            LetterRecipient.passed_at.is_(None),
        )
        .order_by(LetterRecipient.delivered_at, LetterRecipient.id)
        .limit(1)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def held_item(db: Session, row: LetterEnclosure) -> EquipmentItem | None:
    """The enclosed item, locked, if its sender still holds it."""
    if row.item_id is None or row.from_character_id is None:
        return None
    item = db.scalar(
        select(EquipmentItem)
        .where(EquipmentItem.id == row.item_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if item is None or item.status != "held" or item.character_id != row.from_character_id:
        return None
    return item


def hand_over(
    db: Session,
    row: LetterEnclosure,
    letter: Letter,
    to: Character | None,
    at: datetime,
    actor: User | None,
    reason: str,
) -> bool:
    """Move the enclosure from its sender to `to` (None: out of play, taken by nobody
    named). False when it isn't the sender's to move any more."""
    troupe = db.get_one(Troupe, row.troupe_id)
    source = db.get(Character, row.from_character_id) if row.from_character_id else None
    if source is None:
        return False
    if row.kind == ITEM:
        item = held_item(db, row)
        if item is None:
            return False
        if to is None:
            item.status = "taken_back"
            equipment.record(db, item, "taken_back", actor, troupe, before=source, reason=reason)
        else:
            item.character_id = to.id
            equipment.record(
                db, item, "passed", actor, troupe, before=source, after=to, reason=reason
            )
        return True
    held = held_row(db, enclosed_id(row), source.id)
    if held is None:
        return False
    held.passed_at = at
    if to is not None:
        db.add(
            LetterRecipient(
                letter_id=held.letter_id,
                character_id=to.id,
                character_name=to.name,
                delivered_at=at,
                via_letter_id=letter.id,
            )
        )
    db.flush()
    return True


def arrive(db: Session, letter: Letter, at: datetime) -> None:
    """The letter is delivered: what it encloses moves to its recipient, once. Its row
    is locked, so a second delivery at the same moment finds it moved already."""
    found = of_letter(db, letter, lock=True)
    if found is None or found.state != WAITING:
        return
    received = [
        r
        for r in db.scalars(select(LetterRecipient).where(LetterRecipient.letter_id == letter.id))
        if r.delivered_at is not None and r.character_id is not None
    ]
    to = db.get(Character, received[0].character_id) if received else None
    if to is None:
        found.state = STAYED
    elif hand_over(db, found, letter, to, at, None, f"In a package, the letter “{letter.subject}”"):
        found.state = ARRIVED
        found.to_character_id = to.id
        found.to_name = to.name
    else:
        found.state = GONE
    found.settled_at = at
    db.flush()


def take(db: Session, actor: User, letter: Letter, taker: Character | None, at: datetime) -> str:
    """Waylaying the courier, staff take what the package encloses: to `taker`, or out
    of play with nobody named. Returns what the troupe's log says of it."""
    found = of_letter(db, letter, lock=True)
    if found is None:
        raise unprocessable("This letter encloses nothing to take.")
    if found.state != WAITING:
        raise conflict("What it encloses has gone already.")
    troupe = db.get_one(Troupe, letter.troupe_id)
    if taker is not None and found.kind == ITEM and equipment.home_of(taker) != troupe.id:
        raise unprocessable(
            f"An item goes only to a character of {troupe.name}'s own, as equipment passes."
        )
    reason = f"Taken from the courier carrying the letter “{letter.subject}”"
    if not hand_over(db, found, letter, taker, at, actor, reason):
        raise conflict(f"{found.from_name} no longer holds what was enclosed.")
    found.state = TAKEN
    found.settled_at = at
    found.settled_by_id = actor.id
    found.to_character_id = taker.id if taker else None
    found.to_name = taker.name if taker else None
    db.flush()
    return f"{found.name} taken" + (f" by {taker.name}" if taker else "")


# --- as a downtime action --------------------------------------------------------------------


@dataclass(frozen=True)
class Asked:
    """What a Send a package action asks for, as its answer gives it."""

    to_id: uuid.UUID | None
    subject: str
    body: str
    key: str


def asked(db: Session, item: "WorkItem") -> Asked | None:
    """The package a response's action asks to send: a Send a package action. None for
    any other answer."""
    structured: Mapping[str, Any] = item.answer.structured
    if keywords.keyword_of(structured) != keywords.SEND_PACKAGE:
        return None
    raw = structured.get(keywords.PACKAGE_TO)
    try:
        to_id = uuid.UUID(str(raw)) if raw else None
    except ValueError:
        to_id = None
    return Asked(
        to_id=to_id,
        subject=keywords.text(structured, keywords.PACKAGE_SUBJECT),
        body=item.answer.body,
        key=keywords.text(structured, keywords.ENCLOSE),
    )


def decided(db: Session, response_id: uuid.UUID) -> LetterEnclosure | None:
    return db.scalar(select(LetterEnclosure).where(LetterEnclosure.response_id == response_id))


def deciding(db: Session, item: "WorkItem") -> tuple[Troupe, Asked]:
    """The response's package, locked, for staff to decide once."""
    from horatio.models import Response

    troupe = db.get_one(Troupe, item.cycle.troupe_id)
    if not by_downtime(troupe):
        raise conflict(f"{troupe.name} doesn't send packages as a downtime action now.")
    found = asked(db, item)
    if found is None:
        raise unprocessable("Only a Send a package action sends a package.")
    db.scalar(select(Response.id).where(Response.id == item.response.id).with_for_update())
    if decided(db, item.response.id) is not None:
        raise conflict("This package is decided already.")
    return troupe, found


def accept(db: Session, actor: User, item: "WorkItem") -> Letter:
    """Staff accept a Send a package action: its letter is sent now, as its character
    (needing no approval, and not counting against the allowance), and waits to go
    out as the troupe delivers letters; what it encloses moves when it is delivered."""
    from horatio import letters, signets

    troupe, found = deciding(db, item)
    sender = item.character
    to = db.get(Character, found.to_id) if found.to_id else None
    if to is None:
        raise unprocessable("The action doesn't say who the package goes to.")
    if letters.gone(to) or to.status != "active":
        raise conflict(f"{to.name} has left the story: refuse the package.")
    if to.id == sender.id or all(c.id != to.id for c in letters.choices(db, troupe, True)):
        raise unprocessable(f"{to.name} can't be written to in {troupe.name}: refuse the package.")
    if not found.key:
        raise unprocessable("The action doesn't say what is enclosed.")
    subject, body = letters.checked_text(found.subject, found.body, sending=True)
    choice = chosen(db, troupe, sender, found.key)
    check_recipient(db, troupe, choice, [to])
    at = letters.now()
    letter = Letter(
        troupe_id=troupe.id,
        sender_id=sender.id,
        sender_name=sender.name,
        written_by_id=sender.player_id if sender.kind == "pc" and sender.player_id else actor.id,
        subject=subject,
        body=body,
        state=letters.DRAFT,
        sent_at=at,
        counts=False,
        decided_by_id=actor.id,
        decided_at=at,
    )
    db.add(letter)
    db.flush()
    letters.set_recipients(db, letter, [to])
    kind, found_id = parsed(choice.key)
    db.add(
        LetterEnclosure(
            troupe_id=troupe.id,
            letter_id=letter.id,
            response_id=item.response.id,
            kind=kind,
            from_character_id=sender.id,
            from_name=sender.name,
            item_id=found_id if kind == ITEM else None,
            enclosed_letter_id=found_id if kind == LETTER else None,
            name=choice.name,
            settled_by_id=actor.id,
        )
    )
    db.flush()
    signets.press(db, letter)
    audit.record(
        db,
        actor,
        "letter.package_accepted",
        troupe_id=troupe.id,
        character_id=sender.id,
        letter=letters.described(letter, [to.name]),
        enclosed=choice.name,
    )
    letters.queue(db, letter, at)
    return letter


def refuse(db: Session, actor: User, item: "WorkItem") -> None:
    """Staff refuse a Send a package action: no letter goes, and nothing moves."""
    from horatio import letters

    troupe, found = deciding(db, item)
    sender = item.character
    choice = (
        next((c for c in choices(db, troupe, sender) if c.key == found.key), None)
        if found.key
        else None
    )
    kind, found_id = parsed(choice.key) if choice else (ITEM, None)
    name = choice.name if choice else "something no longer held" if found.key else "nothing"
    at = letters.now()
    db.add(
        LetterEnclosure(
            troupe_id=troupe.id,
            response_id=item.response.id,
            kind=kind,
            from_character_id=sender.id,
            from_name=sender.name,
            item_id=found_id if kind == ITEM else None,
            enclosed_letter_id=found_id if kind == LETTER else None,
            name=name,
            state=REFUSED,
            settled_at=at,
            settled_by_id=actor.id,
        )
    )
    db.flush()
    audit.record(
        db,
        actor,
        "letter.package_refused",
        troupe_id=troupe.id,
        character_id=sender.id,
        subject=found.subject,
        enclosed=name,
    )


# --- in words --------------------------------------------------------------------------------


def where_words(row: LetterEnclosure) -> str:
    """Where an enclosure stands, for its sender's side and staff."""
    if row.state == ARRIVED:
        return f"Arrived with {row.to_name}."
    if row.state == STAYED:
        return f"Stayed with {row.from_name}: it never went."
    if row.state == TAKEN:
        return (
            f"Taken by {row.to_name} when the courier was waylaid."
            if row.to_name
            else "Taken when the courier was waylaid."
        )
    if row.state == GONE:
        return f"{row.from_name} no longer held it when the letter arrived, so it didn't go."
    if row.state == REFUSED:
        return "Refused by the storytellers: nothing was sent."
    return f"With {row.from_name} until the letter is delivered."
