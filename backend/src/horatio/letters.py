"""Letters: characters writing to each other in Horatio (#1473), as well as, or instead
of, private conversations on Discord (horatio.conversations). Set under Settings ›
Between characters (horatio.between_characters), off by default.

**Writing.** A letter is from one character to one or more others of its troupe: its
active characters, home or visiting, and the NPCs its Who's Who lists (archived ones
never), as the conversations' pickers offer them; at most the troupe's most
recipients. It has a subject and a body of formatted text, as posts have. A draft is
kept, and counts for nothing until sent. A reply is always a new letter, to the one
it answers' sender, quoting it and naming it (`Letter.reply_to_id`). A player writes
as their character, or as an NPC assigned to them; the troupe's running staff write
on behalf of any character, whatever the setting. Letters to an NPC go to those it is
assigned to (horatio.npc_assignments), and any running staff can answer as it.

**The allowance.** None, N each downtime cycle, or N each week. Each letter sent
counts once, whatever its recipients, and only those a player sends as their own
player character (`Letter.counts`): an NPC's, and staff's on a character's behalf,
never do. A cycle's allowance renews as a cycle opens: everything sent since the
latest cycle opened counts, so letters sent after one closes count towards it until
the next opens; a troupe that never opened one counts from when letters were turned
on (`Troupe.letters_since`). A week's renews at midnight on Monday on the troupe's
rule clock (horatio.troupe_zones). Staff give a character extra letters for the
period, with a reason (`LetterGrant`). A letter refused, stopped or returned gives
its letter back.

**Delivery.** At once; after a delay of 1 to 168 hours; all together a set number of
days before the open cycle is due, so characters can act on them in their downtimes
(or as a cycle opens, if it opens after that point; letters sent after a batch wait
for the next cycle's); or by hand, when a storyteller presses Deliver. The delivery
worker sends what is due on its rounds (`deliver_due`), as scheduled posts go out, and
in the batch modes staff can press Deliver now. Each recipient's player hears once for
all of a character's letters in a batch ("4 letters arrived for Agnes Wren"). A
recipient who has met Final Death or retired by then (not one Inactive) doesn't get
it: the letter is returned to its sender for them, unread, and its letter given back,
and its other recipients still get it. A sender who has died or retired still has
their letters delivered.

**Staff.** The troupe's running staff read every letter sent (never a draft), with
the troupe's own: a character that moves away keeps its letters, readable by its
player, and the new troupe's staff don't see the old one's. Where the troupe asks for
approval, a sent letter waits for a storyteller to approve or refuse it, with a reason
its sender reads. Before delivery, staff can hold a letter with a note to its sender
and release it later, or stop it: it is returned with the note, and its letter given
back. Staff never edit a letter. Every staff action, and each change to the settings,
is in the troupe's log.

**In-world touches (#1474)**, each turned on apart in the settings, off by default.
A letter can be written in one of its sender's languages (`languages_of`): a
recipient whose character doesn't know it sees who sent it, the seal and "A letter in
Arabic", never its subject or words. That is decided as it is read, so a character
who learns the language later can read it; and it is done here, so the words never
reach a player who can't read them. It can be signed as one of the sender's Alternate
Identities, or left unsigned: its recipients see the alias, or "Unsigned", never the
character, in every answer, notification and export (`knows_sender`). A reply to an
alias reaches the real sender, written to the alias (`LetterRecipient.shown_as`), and
its writer never learns who it was; an unsigned letter can't be answered. It can be
sealed, with a description, and sent by one of the sender's Retainers. Before
delivery staff can, as story and not as a hold, break its seal (it is still
delivered, its recipients see "The seal was broken", and staff can note who opened
it, for staff alone), or waylay its courier: the letter lost (never delivered, and its
letter not given back) or late (until a time staff choose, or the next batch), and
the sender told in story. Staff always read everything, and see the real sender.

**Hidden letters (#1494).** A character awarded "May hide a letter" from its downtime
(horatio.letter_awards, where the troupe turned it on) can hide one away, to be
delivered on a date or when staff say, explaining how it is hidden: where it is, who
holds it. It is sent as any letter (approved first where the troupe asks), then waits,
whatever the troupe's delivery: on a date it goes out at the worker's first round
after, on its own; "when staff say", when a storyteller delivers it. Until then
nothing of it reaches its recipients, nor any notification. Staff see it in the queue,
with its trigger and how it is hidden, and can deliver it, change its trigger, or end
it (found and destroyed, say: never delivered, and its award not given back).

**Forged letters (#1495).** A character awarded "May forge a letter" from its
downtime (where the troupe turned forgery on) can write one as another character of
the troupe, explaining how it is forged: a sample of handwriting, a copied seal, a
scribe. Its recipients see the forged name and the seal that character would press
(kept on the letter as it is sent), as a letter from them would look, and answering
it writes to them. The forged character is never told, never sees it, and hears
nothing of it, on Discord or anywhere. It always waits for a storyteller's approval,
whatever the troupe's setting (unless staff wrote it on the character's behalf), and
staff always see it is forged, who really wrote it and how. A recipient can have a
letter examined, as a downtime action (horatio.letter_examinations).

**Burning (#1498).** Where the troupe lets characters destroy letters, off by default,
a character a letter came to can burn it (`burn`): it is gone for that character, from
its letters, its export, the bell of those who speak for it and any Discord message
still waiting to go (one Discord already has can't be unsent). Its other recipients and
its sender keep theirs, and never learn of it. Staff still read it, marked burned, with
when and by whom. Nobody can undo it.

**Secret writing (#1496).** A character awarded "May use secret writing" can add a
part in cipher or invisible ink beneath what anyone can read, saying how it is hidden
and naming those of its recipients it gave the key to. Only those staff say read it
(`reads_secret`): the key holders once staff confirm them, and any recipient staff
later say found or broke it. Everyone else gets nothing of it, not even a sign that it
is there, in any answer, notification, Discord message or export; a letter waylaid
late still carries it, still hidden. Its sender's side reads it and the key holders
it named, never who else reads it; staff read it all, with how it is hidden.
**Packages (#1497).** Where the troupe turns them on, off by default, a letter can
enclose an item or a letter its sender holds (horatio.letter_packages), going to one
character. Sending one takes a downtime action unless the troupe says otherwise: staff
accept or refuse it from its response, and once accepted it goes out as any letter.
Otherwise the write-letter page encloses it, and it waits for approval as letters do.
What it encloses moves to its recipient as it is delivered, once, and never if it is
refused, stopped or returned; waylaying its courier, staff choose whether it is taken,
and by whom. A letter passed on is gone from the character that passed it.
"""

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta
from typing import Literal

from fastapi import HTTPException, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import ColumnElement, delete, false, func, select, update
from sqlalchemy.orm import Session

from horatio import (
    audit,
    between_characters,
    conversations,
    identities,
    letter_awards,
    letter_packages,
    retainers,
    troupe_zones,
)
from horatio.models import (
    Character,
    DiscordNotice,
    DowntimeCycle,
    EmailNotice,
    Letter,
    LetterGrant,
    LetterRecipient,
    LetterSecretReader,
    Notification,
    NpcAssignment,
    PushDevice,
    PushNotice,
    Troupe,
    User,
)
from horatio.notifications import notify, staff_for
from horatio.permissions import TroupeAction
from horatio.rules.languages import CATEGORY as LANGUAGES
from horatio.sheets import sheet_rows

# Whether the troupe's characters write letters: not at all, freely, or each one
# approved by a storyteller first.
OFF, OPEN, APPROVAL = "off", "open", "approval"
# The allowance: none, or so many each downtime cycle or each week.
NO_LIMIT, PER_CYCLE, PER_WEEK = "none", "cycle", "week"
# How letters go out.
AT_ONCE, DELAY, BEFORE_DUE, BY_HAND = "at_once", "delay", "before_due", "by_hand"
# Where a letter stands.
DRAFT, WAITING, REFUSED, QUEUED = "draft", "waiting", "refused", "queued"
DELIVERED, STOPPED, RETURNED = "delivered", "stopped", "returned"
# Its courier waylaid, and the letter never delivered (#1474).
LOST = "lost"
# A hidden letter staff ended, never delivered (#1494).
ENDED_BY_STAFF = "ended"
# Sent, and not yet out.
UNSENT = (WAITING, QUEUED)
# Out of its sender's hands for good.
ENDED = (DELIVERED, REFUSED, STOPPED, RETURNED, LOST, ENDED_BY_STAFF)
SUBJECT_LIMIT, BODY_LIMIT = 120, 20_000
# How a letter is signed (#1474): by its character, as an alias, or not at all.
CHARACTER, ALIAS, UNSIGNED = "character", "alias", "unsigned"
# What its recipients see of an unsigned letter's sender.
UNSIGNED_WORDS = "Unsigned"
# A waylaid courier: the letter lost, or late.
LATE = "late"
SEAL_LIMIT, NOTE_LIMIT = 200, 1000
# A hidden letter goes out on a date, or when staff say (#1494).
ON_DATE, WHEN_STAFF_SAY = "date", "staff"
HOW_LIMIT = 2000
# Secret writing (#1496): its words, and how it is hidden.
SECRET_LIMIT, METHOD_LIMIT = 5000, 1000
# How a recipient reads it: given the key, or found or broke it.
SECRET_HOW = ("key", "found", "broke")
SECRET_HOW_WORDS = {
    "key": "holding the key",
    "found": "having found it",
    "broke": "having broken it",
}
# The most letters the worker delivers in one round.
PER_ROUND = 500
# Before any cycle or the letters being turned on: the allowance counts from here.
EVER = datetime(1970, 1, 1, tzinfo=UTC)


def now() -> datetime:
    """The current time; tests replace this."""
    return datetime.now(UTC)


def conflict(message: str) -> HTTPException:
    return HTTPException(status.HTTP_409_CONFLICT, message)


def unprocessable(message: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, message)


def forbidden(message: str) -> HTTPException:
    return HTTPException(status.HTTP_403_FORBIDDEN, message)


listed = conversations.listed


# --- the troupe's settings -----------------------------------------------------------------


class LetterSettings(BaseModel):
    """How a troupe's characters write letters, as Settings › Between characters sets
    it. Kept in `Troupe.letters`, only where it differs from these defaults. #1474's
    touches are each off by default: written in a language, signed as an alias or
    unsigned, sealed, and sent by a courier. So is letting characters burn the letters
    they receive (#1498)."""

    model_config = ConfigDict(extra="forbid")

    mode: Literal["off", "open", "approval"] = OFF
    most_recipients: int = Field(default=8, ge=1, le=50)
    allowance: Literal["none", "cycle", "week"] = NO_LIMIT
    allowance_count: int = Field(default=3, ge=1, le=100)
    delivery: Literal["at_once", "delay", "before_due", "by_hand"] = AT_ONCE
    delay_hours: int = Field(default=24, ge=1, le=168)
    days_before: int = Field(default=3, ge=0, le=14)
    languages: bool = False
    aliases: bool = False
    seals: bool = False
    couriers: bool = False
    # Letter awards staff can make from a downtime (horatio.letter_awards), each off by
    # default: hiding a letter (#1494), and secret writing (#1496).
    hidden: bool = False
    secret_writing: bool = False
    burning: bool = False
    # Forging a letter as another character (#1495); and while it is on, examining a
    # letter as a downtime action.
    forgery: bool = False
    # Packages (#1497), off by default: sent as a downtime action, unless this is off.
    packages: bool = False
    package_downtime: bool = True


def settings_of(troupe: Troupe) -> LetterSettings:
    return LetterSettings.model_validate(troupe.letters or {})


MODE_WORDS = {OFF: "off", OPEN: "open", APPROVAL: "needing a storyteller's approval"}


def allowance_words(found: LetterSettings) -> str:
    if found.allowance == NO_LIMIT:
        return "no limit"
    each = "downtime cycle" if found.allowance == PER_CYCLE else "week"
    return f"{found.allowance_count} {'letter' if found.allowance_count == 1 else 'letters'}" + (
        f" each {each}"
    )


def delivery_words(found: LetterSettings) -> str:
    if found.delivery == AT_ONCE:
        return "at once"
    if found.delivery == DELAY:
        return f"{found.delay_hours} {'hour' if found.delay_hours == 1 else 'hours'} after sending"
    if found.delivery == BEFORE_DUE:
        days = found.days_before
        return (
            "together as downtimes are due"
            if days == 0
            else f"together {days} {'day' if days == 1 else 'days'} before downtimes are due"
        )
    return "by hand, by a storyteller"


TOUCH_WORDS = {
    "languages": "in a language",
    "aliases": "under an alias or unsigned",
    "seals": "sealed",
    "couriers": "by courier",
}


def touches_words(found: LetterSettings) -> str:
    """The touches turned on, in words: "in a language, sealed", or "none"."""
    on = [words for key, words in TOUCH_WORDS.items() if getattr(found, key)]
    return ", ".join(on) if on else "none"


def awards_words(found: LetterSettings) -> str:
    """The letter awards staff can make from a downtime, in words: "may hide a
    letter", or "none"."""
    on = [
        offer.name[0].lower() + offer.name[1:]
        for offer in letter_awards.OFFERS.values()
        if getattr(found, offer.option)
    ]
    return ", ".join(on) if on else "none"


def change_settings(db: Session, actor: User, troupe: Troupe, wanted: LetterSettings) -> None:
    """Change the troupe's letters. Turned on, the allowance of a troupe that never
    opened a cycle counts from now. Turned off, letters sent stay as they are and
    still go out; nobody but staff writes more."""
    was = settings_of(troupe)
    if was == wanted:
        return
    if was.mode == OFF and wanted.mode != OFF:
        troupe.letters_since = now()
    troupe.letters = wanted.model_dump(exclude_defaults=True)
    audit.record(
        db,
        actor,
        "letter.settings",
        troupe_id=troupe.id,
        mode=MODE_WORDS[wanted.mode],
        allowance=allowance_words(wanted),
        delivery=delivery_words(wanted),
        most_recipients=wanted.most_recipients,
        touches=touches_words(wanted),
        awards=awards_words(wanted),
        burning=wanted.burning,
        packages=packages_words(wanted),
    )


def packages_words(found: LetterSettings) -> str:
    """Packages, in words (#1497): "off", "each a downtime action", "with letters"."""
    if not found.packages:
        return "off"
    return "each a downtime action" if found.package_downtime else "with letters"


def unavailable(troupe: Troupe) -> str | None:
    """Why nobody but staff can write letters in the troupe, or None."""
    if troupe.archived_at is not None:
        return f"{troupe.name} is archived."
    if settings_of(troupe).mode == OFF:
        return f"{troupe.name} doesn't use letters."
    return None


# --- who is who ----------------------------------------------------------------------------


running = conversations.running
deciding = conversations.deciding
own_characters = conversations.own_characters


def choices(db: Session, troupe: Troupe, as_staff: bool) -> list[Character]:
    """Whom a letter can go to in the troupe, as the conversations' pickers offer them."""
    return conversations.choices(db, troupe, as_staff)


def voices(
    db: Session, character_ids: Iterable[uuid.UUID], troupe_id: uuid.UUID
) -> dict[uuid.UUID, set[uuid.UUID]]:
    """Who reads and writes as each character, by character id: a player character's
    player, and those an NPC is assigned to in the troupe."""
    ids = list(set(character_ids))
    found: dict[uuid.UUID, set[uuid.UUID]] = {c: set() for c in ids}
    if not ids:
        return found
    for character in db.scalars(select(Character).where(Character.id.in_(ids))):
        if character.kind == "pc" and character.player_id:
            found[character.id].add(character.player_id)
    for character_id, user_id in db.execute(
        select(NpcAssignment.character_id, NpcAssignment.user_id).where(
            NpcAssignment.character_id.in_(ids), NpcAssignment.troupe_id == troupe_id
        )
    ):
        found[character_id].add(user_id)
    return found


def recipients(db: Session, letter: Letter) -> list[LetterRecipient]:
    return sorted(
        db.scalars(select(LetterRecipient).where(LetterRecipient.letter_id == letter.id)),
        key=lambda r: (r.character_name.casefold(), str(r.character_id)),
    )


def sender_people(db: Session, letter: Letter) -> set[uuid.UUID]:
    """Whoever speaks for its sender now, and its writer, where that was staff on the
    sender's behalf or the sender is gone. Someone who wrote it as a character of theirs
    reads it no more once it is another's, or the troupe's (#1711)."""
    if letter.sender_id is None:
        return {letter.written_by_id}
    found = voices(db, [letter.sender_id], letter.troupe_id)[letter.sender_id]
    return found | {letter.written_by_id} if letter.on_behalf else found


def on_sender_side(db: Session, user: User, letter: Letter) -> bool:
    if letter.state == DRAFT:
        return letter.written_by_id == user.id
    return user.id in sender_people(db, letter)


def reading_as(db: Session, user: User, letter: Letter) -> list[LetterRecipient]:
    """The recipients `user` reads it as: those it was delivered to whom they speak
    for, and who haven't burned it, nor passed it on in a package (#1497)."""
    found = [
        r
        for r in recipients(db, letter)
        if r.delivered_at and r.character_id and r.burned_at is None and r.passed_at is None
    ]
    if not found:
        return []
    speaking = voices(db, [r.character_id for r in found if r.character_id], letter.troupe_id)
    return [r for r in found if r.character_id and user.id in speaking[r.character_id]]


def staff_reads(db: Session, user: User, letter: Letter) -> bool:
    """The running staff of its troupe read every letter sent."""
    if letter.state == DRAFT:
        return False
    return running(db, user, db.get_one(Troupe, letter.troupe_id))


def may_read(db: Session, user: User, letter: Letter) -> bool:
    return (
        on_sender_side(db, user, letter)
        or staff_reads(db, user, letter)
        or bool(reading_as(db, user, letter))
    )


# --- who sees what of its touches (#1474) --------------------------------------------------


def forged(letter: Letter) -> bool:
    """Forged as another character (#1495)."""
    return letter.forged_as_name is not None


def knows_sender(db: Session, user: User, letter: Letter) -> bool:
    """Whether `user` sees who really sent it: anyone, for one its character signed;
    for one under an alias, unsigned or forged, its sender's side and the troupe's
    staff."""
    return (
        (letter.signature == CHARACTER and not forged(letter))
        or on_sender_side(db, user, letter)
        or staff_reads(db, user, letter)
    )


def shown_sender(letter: Letter) -> str:
    """Who it is from as its recipients see it: the character it was forged as, the
    alias it went under, "Unsigned", or its character."""
    if letter.forged_as_name is not None:
        return letter.forged_as_name
    if letter.signature == ALIAS:
        return letter.alias or UNSIGNED_WORDS
    if letter.signature == UNSIGNED:
        return UNSIGNED_WORDS
    return letter.sender_name


def shown_recipient(row: LetterRecipient) -> str:
    """A recipient as its writer named it: an alias, for a reply to one."""
    return row.shown_as or row.character_name


def languages_of(db: Session, character: Character) -> list[str]:
    """The languages on the character's sheet (its Languages, the specialisations of
    Linguistics, as horatio.rules.languages counts them), in order of name."""
    found: dict[str, str] = {}
    for row in sheet_rows(db, character):
        if row.category.key != LANGUAGES or row.trait.rating == 0:
            continue
        name = (row.trait.detail or "").strip() or row.definition.name
        if name and name != "Custom":
            found.setdefault(name.casefold(), name)
    return sorted(found.values(), key=str.casefold)


def knows_language(db: Session, character: Character, language: str) -> bool:
    return language.casefold() in {n.casefold() for n in languages_of(db, character)}


def can_read(db: Session, user: User, letter: Letter) -> bool:
    """Whether `user` reads its words: always, for one in the everyday tongue, its
    sender's side and staff; otherwise only as a recipient whose character knows its
    language now. Decided as it is read, not as it was sent."""
    if letter.language is None or on_sender_side(db, user, letter):
        return True
    if staff_reads(db, user, letter):
        return True
    ids = {r.character_id for r in reading_as(db, user, letter) if r.character_id}
    if not ids:
        return False
    return any(
        knows_language(db, c, letter.language)
        for c in db.scalars(select(Character).where(Character.id.in_(ids)))
    )


def aliases_of(db: Session, character: Character) -> list[str]:
    """The character's Alternate Identities, by the names on its sheet."""
    seen: dict[str, str] = {}
    for found in identities.read(db, character):
        if found.name.strip():
            seen.setdefault(found.name.strip().casefold(), found.name.strip())
    return list(seen.values())


@dataclass(frozen=True)
class Courier:
    """One of a character's Retainers who can carry a letter: by its name, with its
    row where one is kept (one bought on the sheet may have none yet)."""

    name: str
    retainer_id: uuid.UUID | None


def couriers_of(db: Session, character: Character) -> list[Courier]:
    """The character's named Retainers who are not lost, in the sheet's order."""
    seen: dict[str, Courier] = {}
    for found in retainers.read(db, character):
        name = (found.row.name if found.row else found.name).strip()
        if not name or (found.row is not None and found.row.lost):
            continue
        seen.setdefault(name.casefold(), Courier(name, found.row.id if found.row else None))
    return list(seen.values())


@dataclass(frozen=True)
class Touches:
    """A letter's in-world touches as its writer chose them (#1474)."""

    language: str | None = None
    signature: str = CHARACTER
    alias: str | None = None
    sealed: bool = False
    seal_description: str = ""
    courier: str | None = None


def touches_of(letter: Letter) -> Touches:
    return Touches(
        language=letter.language,
        signature=letter.signature,
        alias=letter.alias,
        sealed=letter.sealed,
        seal_description=letter.seal_description or "",
        courier=letter.courier_name,
    )


def apply_touches(
    db: Session, troupe: Troupe, sender: Character, letter: Letter, touches: Touches
) -> None:
    """Check the touches against the troupe's settings and the sender's sheet now, and
    keep them on the letter: a language it knows, one of its Alternate Identities, a
    seal, one of its Retainers not lost."""
    found = settings_of(troupe)
    language = (touches.language or "").strip() or None
    if language is not None:
        if not found.languages:
            raise unprocessable(f"{troupe.name} doesn't write letters in other languages.")
        known = {n.casefold(): n for n in languages_of(db, sender)}
        if language.casefold() not in known:
            raise unprocessable(f"{sender.name} doesn't know {language}.")
        language = known[language.casefold()]
    alias = None
    if touches.signature not in (CHARACTER, ALIAS, UNSIGNED):
        raise unprocessable("Sign it as the character, as an alias, or not at all.")
    if touches.signature != CHARACTER and not found.aliases:
        raise unprocessable(f"{troupe.name} doesn't use aliases or unsigned letters.")
    if touches.signature == ALIAS:
        wanted = (touches.alias or "").strip()
        names = {n.casefold(): n for n in aliases_of(db, sender)}
        if wanted.casefold() not in names:
            raise unprocessable(
                f"{wanted or 'That'} isn't one of {sender.name}'s Alternate Identities."
            )
        alias = names[wanted.casefold()]
    description = touches.seal_description.strip()
    if touches.sealed and not found.seals:
        raise unprocessable(f"{troupe.name} doesn't seal letters.")
    if len(description) > SEAL_LIMIT:
        raise unprocessable(f"A seal is described in at most {SEAL_LIMIT} characters.")
    courier = None
    wanted_courier = (touches.courier or "").strip()
    if wanted_courier:
        if not found.couriers:
            raise unprocessable(f"{troupe.name} doesn't send letters by courier.")
        courier = next(
            (c for c in couriers_of(db, sender) if c.name.casefold() == wanted_courier.casefold()),
            None,
        )
        if courier is None:
            raise unprocessable(f"That isn't one of {sender.name}'s Retainers who can carry it.")
    letter.language = language
    letter.signature = touches.signature
    letter.alias = alias
    letter.sealed = touches.sealed
    letter.seal_description = description if touches.sealed and description else None
    letter.courier_id = courier.retainer_id if courier else None
    letter.courier_name = courier.name if courier else None


# --- hidden letters (#1494) ------------------------------------------------------------------


@dataclass(frozen=True)
class Hiding:
    """A letter hidden away, as its writer chose: delivered on `until` ("date") or when
    staff say ("staff"), and how it is hidden."""

    trigger: Literal["date", "staff"]
    until: datetime | None = None
    how: str = ""


def hiding_of(letter: Letter) -> Hiding | None:
    if letter.hidden_trigger is None:
        return None
    return Hiding(
        trigger=ON_DATE if letter.hidden_trigger == ON_DATE else WHEN_STAFF_SAY,
        until=letter.hidden_until,
        how=letter.hidden_how or "",
    )


def checked_trigger(trigger: str, until: datetime | None) -> datetime | None:
    """The date a hidden letter goes out on, checked: one still to come, for a date."""
    if trigger not in (ON_DATE, WHEN_STAFF_SAY):
        raise unprocessable("Choose a date, or when staff say.")
    if trigger == WHEN_STAFF_SAY:
        return None
    if until is None or until <= now():
        raise unprocessable("Choose a date still to come.")
    return until


def apply_hiding(
    db: Session,
    troupe: Troupe,
    sender: Character,
    letter: Letter,
    hiding: Hiding | None,
    *,
    sending: bool,
) -> None:
    """Check a hidden letter against the troupe's settings and the sender's award now,
    and keep it on the letter. Sending, it must say how it is hidden."""
    if hiding is None:
        letter.hidden_trigger = letter.hidden_until = letter.hidden_how = None
        return
    if letter_awards.HIDE not in letter_awards.offered(troupe):
        raise unprocessable(f"{troupe.name} doesn't hide letters.")
    if not letter_awards.held(db, troupe, sender, letter_awards.HIDE):
        raise letter_awards.missing(sender, letter_awards.HIDE)
    until = checked_trigger(hiding.trigger, hiding.until)
    how = hiding.how.strip()
    if len(how) > HOW_LIMIT:
        raise unprocessable(f"How it is hidden is said in at most {HOW_LIMIT:,} characters.")
    if "\x00" in how:
        raise unprocessable("That text has a character Horatio can't keep.")
    if sending and not how:
        raise unprocessable("Say how the letter is hidden: where it is, who holds it.")
    letter.hidden_trigger = hiding.trigger
    letter.hidden_until = until
    letter.hidden_how = how or None


def hidden_waits(letter: Letter, at: datetime) -> bool:
    """Hidden, and not yet to go: for staff to say, or its date not yet come."""
    if letter.hidden_trigger == WHEN_STAFF_SAY:
        return True
    return letter.hidden_trigger == ON_DATE and (
        letter.hidden_until is None or letter.hidden_until > at
    )


# --- forged letters (#1495) -----------------------------------------------------------------


@dataclass(frozen=True)
class Forging:
    """A letter written as another character of the troupe (`as_id`), as its writer
    chose, and how it is forged."""

    as_id: uuid.UUID
    how: str = ""


def forging_of(letter: Letter) -> Forging | None:
    if letter.forged_as_id is None:
        return None
    return Forging(as_id=letter.forged_as_id, how=letter.forged_how or "")


def apply_forging(
    db: Session,
    troupe: Troupe,
    sender: Character,
    letter: Letter,
    forging: Forging | None,
    *,
    as_staff: bool,
    sending: bool,
) -> None:
    """Check a forged letter against the troupe's settings, the sender's award and its
    touches now, and keep it on the letter: as a character of the troupe, signed as
    them. Sending, it must say how it is forged."""
    if forging is None:
        letter.forged_as_id = letter.forged_as_name = letter.forged_how = None
        return
    if letter_awards.FORGE not in letter_awards.offered(troupe):
        raise unprocessable(f"{troupe.name} doesn't forge letters.")
    if not letter_awards.held(db, troupe, sender, letter_awards.FORGE):
        raise letter_awards.missing(sender, letter_awards.FORGE)
    if forging.as_id == sender.id:
        raise unprocessable(f"{sender.name} can't forge a letter as themselves.")
    character = next((c for c in choices(db, troupe, as_staff) if c.id == forging.as_id), None)
    if character is None:
        raise unprocessable(f"Choose a character of {troupe.name} to write as.")
    if letter.signature != CHARACTER:
        raise unprocessable(
            f"A forged letter is signed as {character.name}: not under an alias, nor unsigned."
        )
    how = forging.how.strip()
    if len(how) > HOW_LIMIT:
        raise unprocessable(f"How it is forged is said in at most {HOW_LIMIT:,} characters.")
    if "\x00" in how:
        raise unprocessable("That text has a character Horatio can't keep.")
    if sending and not how:
        raise unprocessable(
            "Say how the letter is forged: a sample of handwriting, a copied seal, a scribe."
        )
    letter.forged_as_id = character.id
    letter.forged_as_name = character.name
    letter.forged_how = how or None


def forged_to(letter: Letter, to: Sequence[Character]) -> None:
    """A forged letter never goes to the character it is forged as, who never sees it."""
    if letter.forged_as_id is not None and any(c.id == letter.forged_as_id for c in to):
        raise unprocessable(f"A letter forged as {letter.forged_as_name} can't go to them.")


# --- secret writing (#1496) -----------------------------------------------------------------


@dataclass(frozen=True)
class Secret:
    """A letter's secret writing, as its writer chose: its words, how it is hidden, and
    those of its recipients given the key."""

    text: str = ""
    method: str = ""
    keys: tuple[uuid.UUID, ...] = ()


def apply_secret(
    db: Session,
    troupe: Troupe,
    sender: Character,
    letter: Letter,
    secret: Secret | None,
    *,
    sending: bool,
) -> None:
    """Check secret writing against the troupe's settings and the sender's award now,
    and keep it on the letter. Sending, it must be written and say how it is hidden."""
    if secret is None:
        letter.secret = letter.secret_method = None
        return
    if letter_awards.SECRET not in letter_awards.offered(troupe):
        raise unprocessable(f"{troupe.name} doesn't use secret writing.")
    if not letter_awards.held(db, troupe, sender, letter_awards.SECRET):
        raise letter_awards.missing(sender, letter_awards.SECRET)
    text, method = secret.text.strip(), secret.method.strip()
    if len(text) > SECRET_LIMIT:
        raise unprocessable(f"Secret writing is at most {SECRET_LIMIT:,} characters.")
    if len(method) > METHOD_LIMIT:
        raise unprocessable(f"How it is hidden is said in at most {METHOD_LIMIT:,} characters.")
    if "\x00" in text or "\x00" in method:
        raise unprocessable("That text has a character Horatio can't keep.")
    if sending and not text:
        raise unprocessable("Write the secret writing, or leave it out.")
    if sending and not method:
        raise unprocessable("Say how the writing is hidden: a cipher, invisible ink, a code.")
    letter.secret = text
    letter.secret_method = method or None


def secret_of(letter: Letter, keys: Sequence[uuid.UUID] = ()) -> Secret | None:
    if letter.secret is None:
        return None
    return Secret(text=letter.secret, method=letter.secret_method or "", keys=tuple(keys))


def secret_readers(db: Session, letter: Letter) -> list[LetterSecretReader]:
    return list(
        db.scalars(
            select(LetterSecretReader)
            .where(LetterSecretReader.letter_id == letter.id)
            .order_by(LetterSecretReader.created_at, LetterSecretReader.id)
        )
    )


def set_secret_keys(
    db: Session, letter: Letter, keys: Sequence[uuid.UUID], to: Sequence[Character]
) -> None:
    """Those of its recipients its writer gave the key to, on a letter not yet sent:
    none without secret writing."""
    for row in secret_readers(db, letter):
        db.delete(row)
    db.flush()
    if letter.secret is None:
        return
    ids = {c.id for c in to}
    wanted = list(dict.fromkeys(keys))
    if any(k not in ids for k in wanted):
        raise unprocessable("Only those the letter is to can be given the key.")
    for character_id in wanted:
        db.add(LetterSecretReader(letter_id=letter.id, character_id=character_id, named=True))
    db.flush()


def secret_keys(db: Session, letter: Letter) -> list[uuid.UUID]:
    """The recipients its writer gave the key to."""
    return [r.character_id for r in secret_readers(db, letter) if r.named]


def reads_secret(db: Session, user: User, letter: Letter) -> bool:
    """Whether `user` reads its secret writing: its sender's side and staff always; a
    recipient only as a character staff said reads it, and only if it reads the
    letter's language."""
    if letter.secret is None:
        return False
    if on_sender_side(db, user, letter) or staff_reads(db, user, letter):
        return True
    ids = {r.character_id for r in reading_as(db, user, letter) if r.character_id}
    if not ids or not can_read(db, user, letter):
        return False
    return any(r.allowed_at and r.character_id in ids for r in secret_readers(db, letter))


def secret_read_by(db: Session, letter: Letter, character: Character) -> bool:
    """Whether the character reads its secret writing, as its export shows it."""
    if letter.secret is None:
        return False
    if letter.sender_id == character.id:
        return True
    return any(r.allowed_at and r.character_id == character.id for r in secret_readers(db, letter))


def secret_recipient(db: Session, letter: Letter, character_id: uuid.UUID) -> LetterRecipient:
    if letter.secret is None or letter.state == DRAFT:
        raise conflict("This letter has no secret writing.")
    if letter.state not in (*UNSENT, DELIVERED):
        raise conflict("Only a letter on its way or delivered can have its secret writing read.")
    found = next((r for r in recipients(db, letter) if r.character_id == character_id), None)
    if found is None:
        raise unprocessable("Only those the letter is to can read its secret writing.")
    return found


def let_read_secret(
    db: Session, actor: User, letter: Letter, character_id: uuid.UUID, how: str
) -> None:
    """Staff say one of its recipients reads its secret writing: holding the key its
    writer gave, or having found or broken it. Delivered to it already, its player
    hears, unless it burned the letter; its sender never does."""
    recipient = secret_recipient(db, letter, character_id)
    if how not in SECRET_HOW:
        raise unprocessable("Say how they read it: holding the key, or found or broke it.")
    row = next((r for r in secret_readers(db, letter) if r.character_id == character_id), None)
    if row is None:
        row = LetterSecretReader(letter_id=letter.id, character_id=character_id, named=False)
        db.add(row)
    row.how = how
    row.allowed_at = now()
    row.allowed_by_id = actor.id
    db.flush()
    audit.record(
        db,
        actor,
        "letter.secret_read",
        troupe_id=letter.troupe_id,
        character_id=letter.sender_id,
        letter=described(letter, names_of(db, letter)),
        reader=recipient.character_name,
        how=SECRET_HOW_WORDS[how],
    )
    # Not delivered yet, it shows as it arrives; burned (#1498), it's gone for them.
    if recipient.delivered_at is None or recipient.burned_at is not None:
        return
    people = voices(db, [character_id], letter.troupe_id)[character_id]
    sender = shown_sender(letter)
    which = "an unsigned letter" if sender == UNSIGNED_WORDS else f"the letter from {sender}"
    notify(
        db,
        people,
        "letter.secret",
        f"{recipient.character_name} can read the secret writing in {which}.",
        f"/letters/{letter.id}",
        troupe_id=letter.troupe_id,
        character_id=character_id,
    )


def stop_reading_secret(db: Session, actor: User, letter: Letter, character_id: uuid.UUID) -> None:
    """Staff take back one recipient's reading of its secret writing. One its writer
    gave the key to stays named, for staff to confirm again."""
    recipient = secret_recipient(db, letter, character_id)
    row = next((r for r in secret_readers(db, letter) if r.character_id == character_id), None)
    if row is None or row.allowed_at is None:
        raise conflict(f"{recipient.character_name} doesn't read its secret writing.")
    if row.named:
        row.how = row.allowed_at = row.allowed_by_id = None
    else:
        db.delete(row)
    db.flush()
    audit.record(
        db,
        actor,
        "letter.secret_unread",
        troupe_id=letter.troupe_id,
        character_id=letter.sender_id,
        letter=described(letter, names_of(db, letter)),
        reader=recipient.character_name,
    )


# --- the allowance -------------------------------------------------------------------------


def week_began(troupe: Troupe, at: datetime) -> datetime:
    """Midnight on the Monday of `at`'s week, on the troupe's rule clock."""
    zone = troupe_zones.rule_zone(troupe)
    day = at.astimezone(zone).date()
    return datetime.combine(day - timedelta(days=day.weekday()), time.min, zone)


def period_start(db: Session, troupe: Troupe, at: datetime | None = None) -> datetime:
    """When the allowance's current period began: this week, or the latest cycle to
    open, or with none the letters being turned on."""
    at = at or now()
    found = settings_of(troupe)
    if found.allowance == PER_WEEK:
        return week_began(troupe, at)
    opened = db.scalar(
        select(func.max(DowntimeCycle.opened_at)).where(
            DowntimeCycle.troupe_id == troupe.id,
            DowntimeCycle.opened_at.is_not(None),
            DowntimeCycle.opened_at <= at,
        )
    )
    return opened or troupe.letters_since or EVER


@dataclass(frozen=True)
class Allowance:
    """A character's letters this period: so many, extra given, and so many used."""

    kind: str
    count: int
    extra: int
    used: int
    since: datetime

    @property
    def total(self) -> int:
        return self.count + self.extra

    @property
    def left(self) -> int:
        return max(0, self.total - self.used)

    @property
    def period(self) -> str:
        return "this cycle" if self.kind == PER_CYCLE else "this week"

    def words(self) -> str:
        noun = "letter" if self.total == 1 else "letters"
        return f"{self.left} of {self.total} {noun} left {self.period}"


def allowance(
    db: Session, troupe: Troupe, character: Character, at: datetime | None = None
) -> Allowance | None:
    """The character's allowance in the troupe now, or None where there's no limit."""
    found = settings_of(troupe)
    if found.allowance == NO_LIMIT:
        return None
    since = period_start(db, troupe, at)
    used = db.scalar(
        select(func.count(Letter.id)).where(
            Letter.troupe_id == troupe.id,
            Letter.sender_id == character.id,
            Letter.counts.is_(True),
            Letter.sent_at >= since,
        )
    )
    extra = db.scalar(
        select(func.coalesce(func.sum(LetterGrant.count), 0)).where(
            LetterGrant.troupe_id == troupe.id,
            LetterGrant.character_id == character.id,
            LetterGrant.period_start == since,
        )
    )
    return Allowance(found.allowance, found.allowance_count, int(extra or 0), used or 0, since)


def grant(
    db: Session, actor: User, troupe: Troupe, character: Character, count: int, reason: str
) -> LetterGrant:
    """Give a character extra letters for the current period, with a reason."""
    if settings_of(troupe).allowance == NO_LIMIT:
        raise conflict(f"{troupe.name}'s letters have no limit.")
    row = LetterGrant(
        troupe_id=troupe.id,
        character_id=character.id,
        period_start=period_start(db, troupe),
        count=count,
        reason=reason.strip(),
        granted_by_id=actor.id,
    )
    db.add(row)
    db.flush()
    audit.record(
        db,
        actor,
        "letter.extra",
        troupe_id=troupe.id,
        character_id=character.id,
        count=count,
        reason=reason.strip(),
    )
    return row


def grants_in(db: Session, troupe: Troupe) -> list[LetterGrant]:
    """The extra letters given this period, newest first."""
    return list(
        db.scalars(
            select(LetterGrant)
            .where(
                LetterGrant.troupe_id == troupe.id,
                LetterGrant.period_start == period_start(db, troupe),
            )
            .order_by(LetterGrant.created_at.desc(), LetterGrant.id)
        )
    )


# --- writing -------------------------------------------------------------------------------


@dataclass(frozen=True)
class Writing:
    """As whom someone writes for a character in a troupe: as its own (its player, or
    one an NPC is assigned to), or on its behalf, as the troupe's running staff."""

    as_player: bool
    on_behalf: bool


def writing(db: Session, user: User, character: Character, troupe: Troupe) -> Writing:
    as_player = character.id in {c.id for c in own_characters(db, user, troupe)}
    return Writing(as_player, not as_player and running(db, user, troupe))


def why_not_writing(db: Session, user: User, character: Character, troupe: Troupe) -> str | None:
    """Why `user` can't send a letter as the character in the troupe now, or None."""
    how = writing(db, user, character, troupe)
    if troupe.archived_at is not None:
        return f"{troupe.name} is archived."
    if how.on_behalf:
        return None
    if not how.as_player:
        return "Only its player, or the troupe's staff, write its letters."
    if character.status != "active":
        return f"{character.name} is retired."
    if settings_of(troupe).mode == OFF:
        return f"{troupe.name} doesn't use letters."
    if between_characters.is_stopped(troupe, user):
        return between_characters.stopped_words(troupe)
    return None


def checked_text(subject: str, body: str, *, sending: bool) -> tuple[str, str]:
    subject, body = subject.strip(), body.strip()
    if len(subject) > SUBJECT_LIMIT:
        raise unprocessable(f"A subject is at most {SUBJECT_LIMIT} characters.")
    if len(body) > BODY_LIMIT:
        raise unprocessable(f"A letter is at most {BODY_LIMIT:,} characters.")
    if "\x00" in subject or "\x00" in body:
        raise unprocessable("That text has a character Horatio can't keep.")
    if sending and not subject:
        raise unprocessable("Give the letter a subject.")
    if sending and not body:
        raise unprocessable("Write something in the letter.")
    return subject, body


def checked_recipients(
    db: Session,
    troupe: Troupe,
    sender: Character,
    to: Sequence[Character],
    as_staff: bool,
    *,
    sending: bool,
    hidden: int = 0,
) -> list[Character]:
    """The characters it is to, checked; `hidden` more are written to by an alias."""
    found = sorted({c.id: c for c in to}.values(), key=lambda c: (c.name.casefold(), str(c.id)))
    if any(c.id == sender.id for c in found):
        raise unprocessable(f"{sender.name} can't write to themselves.")
    most = settings_of(troupe).most_recipients
    if len(found) + hidden > most:
        raise unprocessable(f"{troupe.name} allows at most {most} recipients for one letter.")
    if sending and not found and not hidden:
        raise unprocessable("Choose who the letter is to.")
    can = {c.id for c in choices(db, troupe, as_staff)}
    outside = [c.name for c in found if c.id not in can]
    if outside:
        raise unprocessable(f"{listed(outside)} can't be written to in {troupe.name}.")
    return found


def answered_alias(db: Session, letter: Letter) -> tuple[uuid.UUID, str, str] | None:
    """For a reply to a letter under an alias: its real sender (id and name) and the
    alias, whom the reply goes to. None for any other letter."""
    if letter.reply_to_id is None:
        return None
    answered = db.get(Letter, letter.reply_to_id)
    if answered is None or answered.signature != ALIAS or answered.sender_id is None:
        return None
    return answered.sender_id, answered.sender_name, answered.alias or UNSIGNED_WORDS


def set_recipients(db: Session, letter: Letter, to: Sequence[Character]) -> None:
    """Its recipients: those chosen, and for a reply to an alias, the alias's real
    sender, written to as the alias."""
    for row in recipients(db, letter):
        db.delete(row)
    db.flush()
    for character in to:
        db.add(
            LetterRecipient(
                letter_id=letter.id, character_id=character.id, character_name=character.name
            )
        )
    alias = answered_alias(db, letter)
    if alias is not None:
        db.add(
            LetterRecipient(
                letter_id=letter.id,
                character_id=alias[0],
                character_name=alias[1],
                shown_as=alias[2],
            )
        )
    db.flush()


def write(
    db: Session,
    actor: User,
    troupe: Troupe,
    sender: Character,
    to: Sequence[Character],
    subject: str,
    body: str,
    *,
    reply_to: Letter | None = None,
    send_now: bool = False,
    touches: Touches | None = None,
    hiding: Hiding | None = None,
    secret: Secret | None = None,
    forging: Forging | None = None,
) -> Letter:
    """A new letter from `sender`, kept as a draft, or sent at once with `send_now`.
    A reply names the letter it answers, which the sender must have received; an
    unsigned one can't be answered."""
    how = writing(db, actor, sender, troupe)
    if not how.as_player and not how.on_behalf:
        raise forbidden("Only its player, or the troupe's staff, write its letters.")
    hidden = 0
    if reply_to is not None:
        if reply_to.signature == UNSIGNED:
            raise unprocessable("An unsigned letter can't be answered.")
        hidden = 1 if reply_to.signature == ALIAS and reply_to.sender_id else 0
        received = any(
            r.character_id == sender.id and r.delivered_at for r in recipients(db, reply_to)
        )
        readable = how.on_behalf or bool(reading_as(db, actor, reply_to))
        if reply_to.troupe_id != troupe.id or not received or not readable:
            raise unprocessable(f"{sender.name} didn't receive the letter it answers.")
    subject, body = checked_text(subject, body, sending=False)
    to = checked_recipients(db, troupe, sender, to, how.on_behalf, sending=False, hidden=hidden)
    letter = Letter(
        troupe_id=troupe.id,
        sender_id=sender.id,
        sender_name=sender.name,
        written_by_id=actor.id,
        on_behalf=how.on_behalf,
        subject=subject,
        body=body,
        state=DRAFT,
        reply_to_id=reply_to.id if reply_to else None,
    )
    apply_touches(db, troupe, sender, letter, touches or Touches())
    apply_hiding(db, troupe, sender, letter, hiding, sending=False)
    apply_secret(db, troupe, sender, letter, secret, sending=False)
    apply_forging(db, troupe, sender, letter, forging, as_staff=how.on_behalf, sending=False)
    forged_to(letter, to)
    db.add(letter)
    db.flush()
    set_recipients(db, letter, to)
    set_secret_keys(db, letter, secret.keys if secret else (), to)
    if send_now:
        send(db, actor, letter)
    return letter


def edit(
    db: Session,
    actor: User,
    letter: Letter,
    to: Sequence[Character],
    subject: str,
    body: str,
    touches: Touches | None = None,
    hiding: Hiding | None = None,
    secret: Secret | None = None,
    forging: Forging | None = None,
) -> None:
    """Change a draft: only its writer, and only while it is a draft."""
    if letter.state != DRAFT or letter.written_by_id != actor.id:
        raise conflict("Only a draft can be changed, by whoever is writing it.")
    troupe = db.get_one(Troupe, letter.troupe_id)
    sender = db.get(Character, letter.sender_id) if letter.sender_id else None
    if sender is None:
        raise conflict("The character it is from is gone.")
    letter.subject, letter.body = checked_text(subject, body, sending=False)
    apply_touches(db, troupe, sender, letter, touches or Touches())
    apply_hiding(db, troupe, sender, letter, hiding, sending=False)
    apply_secret(db, troupe, sender, letter, secret, sending=False)
    apply_forging(db, troupe, sender, letter, forging, as_staff=letter.on_behalf, sending=False)
    hidden = 1 if answered_alias(db, letter) else 0
    to = checked_recipients(db, troupe, sender, to, letter.on_behalf, sending=False, hidden=hidden)
    forged_to(letter, to)
    set_recipients(db, letter, to)
    set_secret_keys(db, letter, secret.keys if secret else (), to)


def discard(db: Session, actor: User, letter: Letter) -> None:
    if letter.state != DRAFT or letter.written_by_id != actor.id:
        raise conflict("Only a draft can be thrown away, by whoever is writing it.")
    db.delete(letter)
    db.flush()


def send(db: Session, actor: User, letter: Letter) -> None:
    """Send a draft: checked as it is now, against the troupe's settings, the sender's
    allowance and the players stopped. It is sealed now, with the seal it keeps (#1491),
    and waits for approval, or for delivery, or (at once) is delivered now. A hidden
    one takes its sender's award now (#1494), as does one with secret writing (#1496),
    and a forged one, which always waits for approval (#1495)."""
    from horatio import signets  # imports this module

    if letter.state != DRAFT or letter.written_by_id != actor.id:
        raise conflict("This letter has been sent already.")
    troupe = db.get_one(Troupe, letter.troupe_id)
    sender = db.get(Character, letter.sender_id) if letter.sender_id else None
    if sender is None:
        raise conflict("The character it is from is gone.")
    how = writing(db, actor, sender, troupe)
    why = why_not_writing(db, actor, sender, troupe)
    if why:
        stopped = how.as_player and between_characters.is_stopped(troupe, actor)
        raise forbidden(why) if stopped or not how.as_player else conflict(why)
    letter.on_behalf = how.on_behalf
    letter.subject, letter.body = checked_text(letter.subject, letter.body, sending=True)
    apply_touches(db, troupe, sender, letter, touches_of(letter))
    apply_hiding(db, troupe, sender, letter, hiding_of(letter), sending=True)
    keys = secret_keys(db, letter)
    apply_secret(db, troupe, sender, letter, secret_of(letter, keys), sending=True)
    if forged(letter) and letter.forged_as_id is None:
        # Never sent as its writer's own once the character it was forged as is gone.
        raise conflict(f"{letter.forged_as_name}, whom it is forged as, is gone.")
    apply_forging(
        db, troupe, sender, letter, forging_of(letter), as_staff=how.on_behalf, sending=True
    )
    to_ids = [
        r.character_id for r in recipients(db, letter) if r.character_id and r.shown_as is None
    ]
    to = list(db.scalars(select(Character).where(Character.id.in_(to_ids)))) if to_ids else []
    hidden = 1 if answered_alias(db, letter) else 0
    to = checked_recipients(db, troupe, sender, to, how.on_behalf, sending=True, hidden=hidden)
    forged_to(letter, to)
    set_recipients(db, letter, to)
    set_secret_keys(db, letter, keys, to)
    found = settings_of(troupe)
    counts = sender.kind == "pc" and not how.on_behalf
    if counts:
        left = allowance(db, troupe, sender)
        if left is not None and left.left <= 0:
            raise conflict(f"{sender.name} has no letters left {left.period}.")
    if letter.hidden_trigger is not None:
        letter_awards.use(db, troupe, sender, letter_awards.HIDE, letter)
    if letter.secret is not None:
        letter_awards.use(db, troupe, sender, letter_awards.SECRET, letter)
    if forged(letter):
        letter_awards.use(db, troupe, sender, letter_awards.FORGE, letter)
    at = now()
    letter.sent_at = at
    letter.counts = counts
    signets.press(db, letter)
    # A forgery always waits for a storyteller to see it first (#1495).
    wait = (found.mode == APPROVAL or forged(letter)) and not how.on_behalf
    if how.on_behalf:
        audit.record(
            db,
            actor,
            "letter.sent_on_behalf",
            troupe_id=troupe.id,
            character_id=sender.id,
            letter=described(letter, [c.name for c in to]),
        )
    if wait:
        letter.state = WAITING
        notify(
            db,
            [u for u in staff_for(db, troupe, TroupeAction.MANAGE_CONVERSATIONS) if u != actor.id],
            "letter.waiting",
            f"{sender.name} {forged_words(letter)} to {listed([c.name for c in to])}: it"
            " waits for your approval.",
            f"/troupes/{troupe.id}/letters",
            troupe_id=troupe.id,
        )
        db.flush()
        return
    queue(db, letter, at)


def forged_words(letter: Letter) -> str:
    """What its sender did, for staff: "wrote a letter", or "forged a letter as Agnes
    Wren"."""
    if letter.forged_as_name is not None:
        return f"forged a letter as {letter.forged_as_name}"
    return "wrote a letter"


def described(letter: Letter, names: Sequence[str]) -> str:
    """A letter as the log names it: Agnes Wren's letter "A favour" to Marcus Vale, or
    one forged, "forged as Agnes Wren"."""
    forged_as = f", forged as {letter.forged_as_name}," if forged(letter) else ""
    return f"{letter.sender_name}'s letter “{letter.subject}”{forged_as} to {listed(list(names))}"


def queue(db: Session, letter: Letter, at: datetime) -> None:
    """Ready to go out: delivered now where the troupe delivers at once and it isn't
    held or hidden, otherwise when the worker finds it due."""
    letter.state = QUEUED
    letter.queued_at = at
    db.flush()
    troupe = db.get_one(Troupe, letter.troupe_id)
    if settings_of(troupe).delivery == AT_ONCE and goes_at_once(letter, at):
        deliver(db, [letter], at)


def goes_at_once(letter: Letter, at: datetime) -> bool:
    """Not held, late or hidden: where the troupe delivers at once, it goes now."""
    return letter.held_at is None and not late(letter, at) and not hidden_waits(letter, at)


def late(letter: Letter, at: datetime) -> bool:
    """Its courier waylaid, and held until a time not yet come."""
    return letter.late_until is not None and letter.late_until > at


# --- staff -----------------------------------------------------------------------------------


def names_of(db: Session, letter: Letter) -> list[str]:
    return [r.character_name for r in recipients(db, letter)]


def tell(db: Session, letter: Letter, kind: str, summary: str) -> None:
    notify(
        db,
        sender_people(db, letter),
        kind,
        summary,
        f"/letters/{letter.id}",
        troupe_id=letter.troupe_id,
        character_id=letter.sender_id,
    )


def approve(db: Session, actor: User, letter: Letter) -> None:
    """A storyteller approves a letter: it goes out as the troupe delivers them."""
    if letter.state != WAITING:
        raise conflict("This letter isn't waiting for approval.")
    at = now()
    letter.decided_by_id = actor.id
    letter.decided_at = at
    audit.record(
        db,
        actor,
        "letter.approved",
        troupe_id=letter.troupe_id,
        character_id=letter.sender_id,
        letter=described(letter, names_of(db, letter)),
    )
    tell(
        db,
        letter,
        "letter.approved",
        f"The storytellers approved {letter.sender_name}'s letter “{letter.subject}”.",
    )
    queue(db, letter, at)


def refuse(db: Session, actor: User, letter: Letter, reason: str) -> None:
    """A storyteller refuses a letter, with a reason its sender reads; its letter is
    given back."""
    if letter.state != WAITING:
        raise conflict("This letter isn't waiting for approval.")
    reason = reason.strip()
    end(letter, REFUSED, actor, reason)
    letter_awards.give_back(db, letter)
    letter_packages.stays(db, letter)
    audit.record(
        db,
        actor,
        "letter.refused",
        troupe_id=letter.troupe_id,
        character_id=letter.sender_id,
        letter=described(letter, names_of(db, letter)),
        reason=reason,
    )
    tell(
        db,
        letter,
        "letter.refused",
        f"The storytellers refused {letter.sender_name}'s letter “{letter.subject}”."
        + (f" They said: {reason}" if reason else ""),
    )


def end(letter: Letter, state: str, actor: User | None, note: str | None) -> None:
    letter.state = state
    letter.counts = False
    letter.held_at = None
    letter.held_by_id = None
    letter.note = note or None
    letter.ended_at = now()
    letter.ended_by_id = actor.id if actor else None


def hold(db: Session, actor: User, letter: Letter, note: str) -> None:
    """Hold a letter not yet delivered, with a note to its sender, until released."""
    if letter.state not in UNSENT:
        raise conflict("Only a letter not yet delivered can be held.")
    if letter.held_at is not None:
        raise conflict("This letter is held already.")
    letter.held_at = now()
    letter.held_by_id = actor.id
    letter.note = note.strip() or None
    audit.record(
        db,
        actor,
        "letter.held",
        troupe_id=letter.troupe_id,
        character_id=letter.sender_id,
        letter=described(letter, names_of(db, letter)),
        reason=note.strip(),
    )
    tell(
        db,
        letter,
        "letter.held",
        f"The storytellers are holding {letter.sender_name}'s letter “{letter.subject}”."
        + (f" They said: {note.strip()}" if note.strip() else ""),
    )


def release(db: Session, actor: User, letter: Letter) -> None:
    """Release a held letter: it goes out as the troupe delivers them."""
    if letter.held_at is None or letter.state not in UNSENT:
        raise conflict("This letter isn't held.")
    letter.held_at = None
    letter.held_by_id = None
    letter.note = None
    audit.record(
        db,
        actor,
        "letter.released",
        troupe_id=letter.troupe_id,
        character_id=letter.sender_id,
        letter=described(letter, names_of(db, letter)),
    )
    tell(
        db,
        letter,
        "letter.released",
        f"The storytellers released {letter.sender_name}'s letter “{letter.subject}”.",
    )
    troupe = db.get_one(Troupe, letter.troupe_id)
    at = now()
    at_once = settings_of(troupe).delivery == AT_ONCE
    if letter.state == QUEUED and at_once and goes_at_once(letter, at):
        deliver(db, [letter], at)


def stop(db: Session, actor: User, letter: Letter, note: str) -> None:
    """Stop a letter before delivery: it is returned to its sender with the note, and
    its letter given back."""
    if letter.state not in UNSENT:
        raise conflict("Only a letter not yet delivered can be stopped.")
    note = note.strip()
    end(letter, STOPPED, actor, note)
    letter_awards.give_back(db, letter)
    letter_packages.stays(db, letter)
    audit.record(
        db,
        actor,
        "letter.stopped",
        troupe_id=letter.troupe_id,
        character_id=letter.sender_id,
        letter=described(letter, names_of(db, letter)),
        reason=note,
    )
    tell(
        db,
        letter,
        "letter.stopped",
        f"The storytellers stopped {letter.sender_name}'s letter “{letter.subject}”: it"
        " comes back to you, and doesn't count." + (f" They said: {note}" if note else ""),
    )


def deliver_one(db: Session, actor: User, letter: Letter) -> None:
    """Deliver one letter waiting to go out, now, as a storyteller presses Deliver."""
    if letter.state != QUEUED or letter.held_at is not None:
        raise conflict("Only a letter waiting to be delivered, and not held, can go now.")
    audit.record(
        db,
        actor,
        "letter.delivered_by_hand",
        troupe_id=letter.troupe_id,
        character_id=letter.sender_id,
        letter=described(letter, names_of(db, letter)),
    )
    deliver(db, [letter], now())


def hidden_due(at: datetime) -> ColumnElement[bool]:
    """Not hidden, or hidden till a date come by `at`: a hidden letter waits for its
    date, or for staff to deliver it by hand."""
    return Letter.hidden_trigger.is_(None) | (
        (Letter.hidden_trigger == ON_DATE) & (Letter.hidden_until <= at)
    )


def waiting_to_go(db: Session, troupe: Troupe) -> list[Letter]:
    """The letters waiting to be delivered and not held or hidden, oldest first."""
    return list(
        db.scalars(
            select(Letter)
            .where(
                Letter.troupe_id == troupe.id,
                Letter.state == QUEUED,
                Letter.held_at.is_(None),
                Letter.late_until.is_(None) | (Letter.late_until <= now()),
                hidden_due(now()),
            )
            .order_by(Letter.queued_at, Letter.id)
            .with_for_update(of=Letter)
        )
    )


def deliver_now(db: Session, actor: User, troupe: Troupe) -> int:
    """Deliver every letter waiting to go out and not held, now. Returns how many."""
    found = waiting_to_go(db, troupe)
    if found:
        audit.record(db, actor, "letter.delivered_now", troupe_id=troupe.id, count=len(found))
        deliver(db, found, now())
    return len(found)


# --- staff, as story (#1474) ----------------------------------------------------------------


def break_seal(db: Session, actor: User, letter: Letter, note: str) -> None:
    """Break a sealed letter's seal before delivery, as a story event: it is still
    delivered, and its recipients see the seal was broken. The note (who opened it)
    is for staff alone; its sender isn't told."""
    if letter.state not in UNSENT:
        raise conflict("Only a letter not yet delivered can have its seal broken.")
    if not letter.sealed:
        raise conflict("This letter isn't sealed.")
    if letter.seal_broken_at is not None:
        raise conflict("Its seal is broken already.")
    note = note.strip()
    letter.seal_broken_at = now()
    letter.seal_broken_by_id = actor.id
    letter.seal_note = note or None
    audit.record(
        db,
        actor,
        "letter.seal_broken",
        troupe_id=letter.troupe_id,
        character_id=letter.sender_id,
        letter=described(letter, names_of(db, letter)),
        reason=note,
    )


def waylay(
    db: Session,
    actor: User,
    letter: Letter,
    fate: Literal["lost", "late"],
    until: datetime | None,
    message: str,
    *,
    taken: bool = False,
    taker: Character | None = None,
) -> None:
    """Waylay a letter's courier on the way, as a story event: the letter lost (never
    delivered, and its letter not given back), or late, until `until` or, with none,
    the troupe's next batch. Its sender is told in story, in staff's words or "Your
    courier Maria didn't return". Nothing marks the Retainer lost: staff do that on
    its page if they want.

    A package's enclosure (#1497) is `taken`, by `taker` or by nobody named, or not:
    then a late letter still brings it, and a lost one leaves it with its sender."""
    if letter.state != QUEUED:
        raise conflict("Only a letter on its way can have its courier waylaid.")
    if not letter.courier_name:
        raise conflict("This letter has no courier.")
    at = now()
    troupe = db.get_one(Troupe, letter.troupe_id)
    courier = letter.courier_name
    if fate == LOST:
        words = message.strip() or f"Your courier {courier} didn't return."
        letter.state = LOST
        letter.held_at = None
        letter.held_by_id = None
        letter.ended_at = at
        letter.ended_by_id = actor.id
        fate_words = "the letter was lost"
    else:
        found = settings_of(troupe)
        if until is not None:
            if until <= at:
                raise unprocessable("Choose a time still to come.")
            letter.late_until = until
            fate_words = f"the letter is late, until {until.astimezone(UTC):%-d %b %Y %H:%M} UTC"
        elif found.delivery in (BEFORE_DUE, BY_HAND):
            batch = batch_at(db, troupe, found) if found.delivery == BEFORE_DUE else None
            # Past this cycle's batch, so it goes with the next one's.
            letter.queued_at = batch + timedelta(microseconds=1) if batch and batch > at else at
            fate_words = "the letter is late, until the next batch"
        else:
            raise unprocessable(
                f"{troupe.name} delivers letters {delivery_words(found)}: choose when it arrives."
            )
        words = message.strip() or f"Your courier {courier} is delayed."
    if taken:
        fate_words += f"; {letter_packages.take(db, actor, letter, taker, at)}"
    elif fate == LOST:
        letter_packages.stays(db, letter)
    letter.waylaid = fate
    letter.waylaid_at = at
    letter.waylaid_by_id = actor.id
    letter.waylaid_message = words
    audit.record(
        db,
        actor,
        "letter.waylaid",
        troupe_id=letter.troupe_id,
        character_id=letter.sender_id,
        letter=described(letter, names_of(db, letter)),
        fate=fate_words,
    )
    tell(db, letter, "letter.waylaid", f"{letter.sender_name}'s letter “{letter.subject}”: {words}")


def change_hidden(
    db: Session, actor: User, letter: Letter, trigger: str, until: datetime | None
) -> None:
    """Change when a hidden letter not yet delivered goes out: on a date, or when staff
    say (#1494). Its sender isn't told."""
    if letter.hidden_trigger is None:
        raise conflict("This letter isn't hidden.")
    if letter.state not in UNSENT:
        raise conflict("Only a hidden letter not yet delivered can change when it goes.")
    letter.hidden_until = checked_trigger(trigger, until)
    letter.hidden_trigger = trigger
    audit.record(
        db,
        actor,
        "letter.hidden_changed",
        troupe_id=letter.troupe_id,
        character_id=letter.sender_id,
        letter=described(letter, names_of(db, letter)),
        trigger=trigger_words(letter),
    )


def trigger_words(letter: Letter) -> str:
    """When a hidden letter goes, in words: "on 1 Jan 2027 20:00 UTC", "when staff say"."""
    if letter.hidden_trigger == ON_DATE and letter.hidden_until is not None:
        return f"on {letter.hidden_until.astimezone(UTC):%-d %b %Y %H:%M} UTC"
    return "when staff say"


def end_hidden(db: Session, actor: User, letter: Letter, note: str) -> None:
    """End a hidden letter not yet delivered, as story (found and destroyed, say): it
    is never delivered, and its letter and award aren't given back. Its sender is
    told, with the note (#1494)."""
    if letter.hidden_trigger is None:
        raise conflict("This letter isn't hidden: stop it instead.")
    if letter.state not in UNSENT:
        raise conflict("Only a hidden letter not yet delivered can be ended.")
    note = note.strip()
    counts = letter.counts
    end(letter, ENDED_BY_STAFF, actor, note)
    letter.counts = counts
    letter_packages.stays(db, letter)
    audit.record(
        db,
        actor,
        "letter.hidden_ended",
        troupe_id=letter.troupe_id,
        character_id=letter.sender_id,
        letter=described(letter, names_of(db, letter)),
        reason=note,
    )
    tell(
        db,
        letter,
        "letter.ended",
        f"{letter.sender_name}'s hidden letter “{letter.subject}” will never be delivered."
        + (f" The storytellers said: {note}" if note else ""),
    )


# --- delivering --------------------------------------------------------------------------


def gone(character: Character | None) -> str | None:
    """Why a recipient can't have a letter now, or None: met Final Death, or retired
    (not Inactive, who still gets it)."""
    if character is None:
        return "retired"
    if character.status != "retired" or character.left_reason == "inactive":
        return None
    return "final_death" if character.left_reason == "final_death" else "retired"


def deliver(db: Session, letters: Sequence[Letter], at: datetime) -> None:
    """Deliver letters: to each recipient still in the story, and back to the sender
    for one who has died or retired, which gives the letter back. Each recipient's
    people hear once for all of a character's letters."""
    arrived: dict[uuid.UUID, list[Letter]] = {}
    troupes: dict[uuid.UUID, uuid.UUID] = {}
    for letter in letters:
        rows = recipients(db, letter)
        ids = [r.character_id for r in rows if r.character_id]
        found = {c.id: c for c in db.scalars(select(Character).where(Character.id.in_(ids)))}
        returned: list[tuple[str, str]] = []
        delivered = False
        for row in rows:
            if row.delivered_at or row.returned_at:
                continue
            character = found.get(row.character_id) if row.character_id else None
            why = gone(character)
            if why:
                row.returned_at = at
                row.returned_why = why
                returned.append((shown_recipient(row), why))
                continue
            assert character is not None
            row.delivered_at = at
            delivered = True
            arriving = arrived.setdefault(character.id, [])
            if letter not in arriving:
                arriving.append(letter)
            troupes[character.id] = letter.troupe_id
        letter.delivered_at = at
        if delivered:
            letter.state = DELIVERED
            letter_packages.arrive(db, letter, at)
        else:
            end(letter, RETURNED, None, None)
            letter_packages.stays(db, letter)
        if returned:
            letter.counts = False
            tell(
                db,
                letter,
                "letter.returned",
                f"{letter.sender_name}'s letter “{letter.subject}” couldn't be delivered to"
                f" {listed([n for n, _ in returned])}, who "
                + ("has" if len(returned) == 1 else "have")
                + " left the story. It comes back unread, and doesn't count.",
            )
    db.flush()
    for character_id, found_letters in arrived.items():
        tell_recipient(db, character_id, troupes[character_id], found_letters)


def tell_recipient(
    db: Session, character_id: uuid.UUID, troupe_id: uuid.UUID, found: Sequence[Letter]
) -> None:
    """One notification for all a character's letters in a batch, to its player or
    those its NPC is assigned to (with none, the troupe's storytellers)."""
    character = db.get_one(Character, character_id)
    people = voices(db, [character_id], troupe_id)[character_id]
    if not people and character.kind == "npc":
        people = set(
            staff_for(db, db.get_one(Troupe, troupe_id), TroupeAction.MANAGE_CONVERSATIONS)
        )
    if len(found) == 1 and found[0].signature == UNSIGNED:
        summary = f"An unsigned letter arrived for {character.name}."
        link = f"/letters/{found[0].id}"
    elif len(found) == 1:
        summary = f"A letter arrived for {character.name} from {shown_sender(found[0])}."
        link = f"/letters/{found[0].id}"
    else:
        summary = f"{len(found)} letters arrived for {character.name}."
        link = f"/characters/{character.id}/letters"
    notify(
        db,
        people,
        "letter.arrived",
        summary,
        link,
        troupe_id=troupe_id,
        character_id=character.id,
        content=lambda person: discord_text(db, person, found),
    )


def discord_text(db: Session, user: User, found: Sequence[Letter]) -> str:
    """The letters as a Discord message tells `user` of them (#1484): each as the
    letter's page shows it them (`api.letters.letter_out`), so never more: an alias or
    "Unsigned" for its sender, for one in a language their character doesn't know,
    that and no words, and its secret writing (#1496) only where they read it."""
    from horatio.api.letters import letter_out  # imports this module

    parts: list[str] = []
    for letter in found:
        seen = letter_out(db, user, letter)
        lines = [f"**From:** {seen.sender_name}"]
        if seen.subject:
            lines.append(f"**Subject:** {seen.subject}")
        if seen.sealed:
            seal = f"Sealed: {seen.seal_description}" if seen.seal_description else "Sealed"
            lines.append(f"*{seal}{'. The seal was broken.' if seen.seal_broken else '.'}*")
        if seen.courier_name:
            lines.append(f"*Brought by {seen.courier_name}.*")
        if seen.unreadable:
            lines.append(f"\nA letter in {seen.language}, which can't be read.")
        elif seen.body.strip():
            lines.append(f"\n{seen.body.strip()}")
        if seen.secret:
            lines.append(f"\n*Secret writing:* {seen.secret.strip()}")
        parts.append("\n".join(lines))
    return "\n\n———\n\n".join(parts)


def batch_at(db: Session, troupe: Troupe, found: LetterSettings) -> datetime | None:
    """When the open cycle's batch goes out: its days before it is due, or as it
    opened if that was later. None with no cycle open."""
    cycle = db.scalar(
        select(DowntimeCycle).where(
            DowntimeCycle.troupe_id == troupe.id, DowntimeCycle.status == "open"
        )
    )
    if cycle is None:
        return None
    at = cycle.closes_at - timedelta(days=found.days_before)
    return max(at, cycle.opened_at) if cycle.opened_at else at


def due_in(db: Session, troupe: Troupe, at: datetime) -> list[Letter]:
    """The troupe's letters due to go out at `at`, as its delivery setting says. A
    hidden one goes on its date, whatever the delivery, or when staff deliver it
    (#1494)."""
    found = settings_of(troupe)
    query = select(Letter).where(
        Letter.troupe_id == troupe.id, Letter.state == QUEUED, Letter.held_at.is_(None)
    )
    plain = Letter.hidden_trigger.is_(None)
    # A letter whose courier was made late waits for its time, then goes whatever
    # the troupe's delivery (#1474).
    on_time = Letter.late_until.is_(None)
    arrived_late = Letter.late_until.is_not(None) & (Letter.late_until <= at)
    date_come = (
        (Letter.hidden_trigger == ON_DATE) & (Letter.hidden_until <= at) & (on_time | arrived_late)
    )
    if found.delivery == BY_HAND:
        query = query.where((plain & arrived_late) | date_come)
    elif found.delivery == DELAY:
        delayed = on_time & (Letter.queued_at <= at - timedelta(hours=found.delay_hours))
        query = query.where((plain & (delayed | arrived_late)) | date_come)
    elif found.delivery == BEFORE_DUE:
        batch = batch_at(db, troupe, found)
        batch_due = (
            on_time & (Letter.queued_at <= batch) if batch is not None and at >= batch else false()
        )
        query = query.where((plain & (batch_due | arrived_late)) | date_come)
    else:
        query = query.where((plain & (on_time | arrived_late)) | date_come)
    return list(
        db.scalars(
            query.order_by(Letter.queued_at, Letter.id)
            .limit(PER_ROUND)
            .with_for_update(of=Letter, skip_locked=True)
        )
    )


def deliver_due(db: Session, at: datetime | None = None) -> int:
    """Deliver every troupe's letters whose time has come, a troupe at a time, each in
    its own transaction. An archived troupe's wait. Returns how many."""
    at = at or now()
    troupe_ids = list(
        db.scalars(
            select(Letter.troupe_id)
            .join(Troupe, Troupe.id == Letter.troupe_id)
            .where(
                Letter.state == QUEUED,
                Letter.held_at.is_(None),
                Troupe.archived_at.is_(None),
            )
            .distinct()
        )
    )
    delivered = 0
    for troupe_id in troupe_ids:
        troupe = db.get_one(Troupe, troupe_id)
        found = due_in(db, troupe, at)
        if found:
            deliver(db, found, at)
            delivered += len(found)
        db.commit()
    return delivered


def deliver_due_now() -> int:
    """`deliver_due` in a session of its own, for the worker."""
    from horatio.db import get_sessionmaker

    with get_sessionmaker()() as db:
        return deliver_due(db)


@dataclass(frozen=True)
class NextDelivery:
    """When the troupe's letters waiting go out, for its staff: a time, where there is
    one, and in words."""

    at: datetime | None
    words: str


def next_delivery(db: Session, troupe: Troupe) -> NextDelivery:
    found = settings_of(troupe)
    if found.delivery == AT_ONCE:
        return NextDelivery(None, "Letters go out as soon as they're sent.")
    if found.delivery == BY_HAND:
        return NextDelivery(None, "Letters go out when a storyteller presses Deliver.")
    if found.delivery == DELAY:
        first = db.scalar(
            select(func.min(Letter.queued_at)).where(
                Letter.troupe_id == troupe.id,
                Letter.state == QUEUED,
                Letter.held_at.is_(None),
                Letter.hidden_trigger.is_(None),
            )
        )
        hours = found.delay_hours
        words = f"Each letter goes out {hours} {'hour' if hours == 1 else 'hours'} after it's sent."
        return NextDelivery(first + timedelta(hours=hours) if first else None, words)
    batch = batch_at(db, troupe, found)
    if batch is None:
        return NextDelivery(
            None,
            "Letters go out together once a downtime cycle opens, "
            + (
                "as it's due."
                if found.days_before == 0
                else f"{found.days_before} {'day' if found.days_before == 1 else 'days'}"
                " before it's due."
            ),
        )
    if now() >= batch:
        return NextDelivery(
            None,
            "This cycle's letters have gone out: letters sent since go out with the next cycle's.",
        )
    return NextDelivery(batch, "Letters go out together, before downtimes are due.")


GoesOutKind = Literal["at", "batch", "by_hand", "held", "late", "approval", "hidden"]


@dataclass(frozen=True)
class GoesOut:
    """When one letter waiting goes out, for its staff (#1483): `at` a time of its own
    (at once, after a delay, or a late courier's time come); with the `batch` (at its
    time, or with the next cycle's where `at` is None); `by_hand`; `held`; `late` (its
    courier waylaid until `at`, or until the next batch where `at` is None); once a
    storyteller approves it (`approval`); or `hidden` (#1494), till its date `at`, or
    till staff deliver it where `at` is None."""

    kind: GoesOutKind
    at: datetime | None = None


def goes_out(
    letter: Letter, found: LetterSettings, batch: datetime | None, at: datetime
) -> GoesOut:
    """When `letter` goes out, as `due_in` would find it due: `batch` is the troupe's
    open cycle's batch time (`batch_at`), worked out once for all its letters."""
    if letter.state == WAITING:
        return GoesOut("approval")
    if letter.held_at is not None:
        return GoesOut("held")
    if hidden_waits(letter, at):
        return GoesOut("hidden", letter.hidden_until)
    if letter.hidden_trigger == ON_DATE:
        # Its date come: it goes at the next round, whatever the troupe's delivery.
        return GoesOut("at", letter.hidden_until)
    if letter.late_until is not None:
        # A late courier's time: it goes at the next round once that has come.
        return (
            GoesOut("late", letter.late_until)
            if letter.late_until > at
            else GoesOut("at", letter.late_until)
        )
    queued = letter.queued_at or letter.sent_at or at
    if found.delivery == DELAY:
        return GoesOut("at", queued + timedelta(hours=found.delay_hours))
    if found.delivery == BY_HAND:
        return GoesOut("late" if letter.waylaid == LATE else "by_hand")
    if found.delivery == BEFORE_DUE:
        # Sent after this cycle's batch (or made late past it), it waits for the next.
        this_one = batch if batch is not None and queued <= batch else None
        return GoesOut("late" if letter.waylaid == LATE else "batch", this_one)
    return GoesOut("at", queued)


# --- reading -------------------------------------------------------------------------------


def mark_read(db: Session, user: User, letter: Letter) -> None:
    """Opened by those a recipient's letter came to: read (its sender never knows)."""
    at = now()
    for row in reading_as(db, user, letter):
        if row.read_at is None:
            row.read_at = at


def of_character(db: Session, character: Character) -> list[Letter]:
    """Every letter from the character, and every one delivered to it and not burned,
    newest first."""
    received = select(LetterRecipient.letter_id).where(
        LetterRecipient.character_id == character.id,
        LetterRecipient.delivered_at.is_not(None),
        LetterRecipient.burned_at.is_(None),
        LetterRecipient.passed_at.is_(None),
    )
    return list(
        db.scalars(
            select(Letter)
            .where((Letter.sender_id == character.id) | Letter.id.in_(received))
            .order_by(
                func.coalesce(Letter.delivered_at, Letter.sent_at, Letter.updated_at).desc(),
                Letter.id,
            )
        )
    )


# --- burning (#1498) ------------------------------------------------------------------------


def burn(db: Session, actor: User, letter: Letter, character_id: uuid.UUID) -> None:
    """A character a letter came to burns it, by its player or one its NPC is assigned
    to, where the troupe lets characters destroy letters: gone for that character, and
    from the notifications of those who speak for it (`forget`). Its other recipients
    and its sender keep theirs. Staff still read it, marked burned. It can't be undone."""
    troupe = db.get_one(Troupe, letter.troupe_id)
    if not settings_of(troupe).burning:
        raise conflict(f"{troupe.name} doesn't let characters destroy letters.")
    rows = [r for r in reading_as(db, actor, letter) if r.character_id == character_id]
    if not rows:
        raise forbidden("Only a character the letter came to can burn it.")
    if any(
        e.kind == letter_packages.LETTER
        and e.enclosed_letter_id == letter.id
        and e.from_character_id == character_id
        for e in letter_packages.on_their_way(db, troupe.id)
    ):
        raise conflict("It's enclosed in a package on its way: it can't be burned now.")
    at = now()
    for row in rows:
        row.burned_at = at
        row.burned_by_id = actor.id
    db.flush()
    forget(db, letter, character_id)
    audit.record(
        db,
        actor,
        "letter.burned",
        troupe_id=troupe.id,
        character_id=character_id,
        letter=described(letter, names_of(db, letter)),
    )


def forget(db: Session, letter: Letter, character_id: uuid.UUID) -> None:
    """Take a burned letter out of the notifications of those who speak for the
    character: the bell's line that it arrived, and what still waits to go by email,
    push or Discord. A Discord message for a batch of letters goes as a line and a
    link, without their words. One already sent can't be taken back."""
    people = voices(db, [character_id], letter.troupe_id)[character_id]
    if not people:
        return
    link = f"/letters/{letter.id}"
    db.execute(
        delete(Notification).where(
            Notification.user_id.in_(people),
            Notification.character_id == character_id,
            Notification.link == link,
        )
    )
    # Someone who still reads it as another character it came to keeps its messages.
    gone = {p for p in people if not reading_as(db, db.get_one(User, p), letter)}
    if gone:
        db.execute(
            delete(DiscordNotice).where(DiscordNotice.user_id.in_(gone), DiscordNotice.link == link)
        )
        db.execute(
            delete(EmailNotice).where(EmailNotice.user_id.in_(gone), EmailNotice.link == link)
        )
        db.execute(
            delete(PushNotice).where(
                PushNotice.device_id.in_(select(PushDevice.id).where(PushDevice.user_id.in_(gone))),
                PushNotice.link == link,
            )
        )
    db.execute(
        update(DiscordNotice)
        .where(
            DiscordNotice.user_id.in_(people),
            DiscordNotice.link == f"/characters/{character_id}/letters",
        )
        .values(content=None)
    )


def waiting_count(db: Session, troupe: Troupe) -> int:
    """Letters waiting for the troupe's storytellers to approve."""
    return (
        db.scalar(
            select(func.count(Letter.id)).where(
                Letter.troupe_id == troupe.id, Letter.state == WAITING
            )
        )
        or 0
    )
