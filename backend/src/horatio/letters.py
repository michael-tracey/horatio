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

Room is kept for #1474's touches in the settings (`LetterSettings`) and on a letter:
languages, aliases and unsigned letters, seals and couriers.
"""

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta
from typing import Literal

from fastapi import HTTPException, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from horatio import audit, between_characters, conversations, troupe_zones
from horatio.models import (
    Character,
    DowntimeCycle,
    Letter,
    LetterGrant,
    LetterRecipient,
    NpcAssignment,
    Troupe,
    User,
)
from horatio.notifications import notify, staff_for
from horatio.permissions import TroupeAction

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
# Sent, and not yet out.
UNSENT = (WAITING, QUEUED)
# Out of its sender's hands for good.
ENDED = (DELIVERED, REFUSED, STOPPED, RETURNED)
SUBJECT_LIMIT, BODY_LIMIT = 120, 20_000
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
    toggles (languages, aliases, seals, couriers) go here too, each off by default."""

    model_config = ConfigDict(extra="forbid")

    mode: Literal["off", "open", "approval"] = OFF
    most_recipients: int = Field(default=8, ge=1, le=50)
    allowance: Literal["none", "cycle", "week"] = NO_LIMIT
    allowance_count: int = Field(default=3, ge=1, le=100)
    delivery: Literal["at_once", "delay", "before_due", "by_hand"] = AT_ONCE
    delay_hours: int = Field(default=24, ge=1, le=168)
    days_before: int = Field(default=3, ge=0, le=14)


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
    )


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
    """Its writer, and whoever speaks for its sender now."""
    found = {letter.written_by_id}
    if letter.sender_id:
        found |= voices(db, [letter.sender_id], letter.troupe_id)[letter.sender_id]
    return found


def on_sender_side(db: Session, user: User, letter: Letter) -> bool:
    if letter.state == DRAFT:
        return letter.written_by_id == user.id
    return user.id in sender_people(db, letter)


def reading_as(db: Session, user: User, letter: Letter) -> list[LetterRecipient]:
    """The recipients `user` reads it as: those it was delivered to whom they speak
    for."""
    found = [r for r in recipients(db, letter) if r.delivered_at and r.character_id]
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
) -> list[Character]:
    found = sorted({c.id: c for c in to}.values(), key=lambda c: (c.name.casefold(), str(c.id)))
    if any(c.id == sender.id for c in found):
        raise unprocessable(f"{sender.name} can't write to themselves.")
    most = settings_of(troupe).most_recipients
    if len(found) > most:
        raise unprocessable(f"{troupe.name} allows at most {most} recipients for one letter.")
    if sending and not found:
        raise unprocessable("Choose who the letter is to.")
    can = {c.id for c in choices(db, troupe, as_staff)}
    outside = [c.name for c in found if c.id not in can]
    if outside:
        raise unprocessable(f"{listed(outside)} can't be written to in {troupe.name}.")
    return found


def set_recipients(db: Session, letter: Letter, to: Sequence[Character]) -> None:
    for row in recipients(db, letter):
        db.delete(row)
    db.flush()
    for character in to:
        db.add(
            LetterRecipient(
                letter_id=letter.id, character_id=character.id, character_name=character.name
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
) -> Letter:
    """A new letter from `sender`, kept as a draft, or sent at once with `send_now`.
    A reply names the letter it answers, which the sender must have received."""
    how = writing(db, actor, sender, troupe)
    if not how.as_player and not how.on_behalf:
        raise forbidden("Only its player, or the troupe's staff, write its letters.")
    if reply_to is not None:
        received = any(
            r.character_id == sender.id and r.delivered_at for r in recipients(db, reply_to)
        )
        readable = how.on_behalf or bool(reading_as(db, actor, reply_to))
        if reply_to.troupe_id != troupe.id or not received or not readable:
            raise unprocessable(f"{sender.name} didn't receive the letter it answers.")
    subject, body = checked_text(subject, body, sending=False)
    to = checked_recipients(db, troupe, sender, to, how.on_behalf, sending=False)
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
    db.add(letter)
    db.flush()
    set_recipients(db, letter, to)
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
) -> None:
    """Change a draft: only its writer, and only while it is a draft."""
    if letter.state != DRAFT or letter.written_by_id != actor.id:
        raise conflict("Only a draft can be changed, by whoever is writing it.")
    troupe = db.get_one(Troupe, letter.troupe_id)
    sender = db.get(Character, letter.sender_id) if letter.sender_id else None
    if sender is None:
        raise conflict("The character it is from is gone.")
    letter.subject, letter.body = checked_text(subject, body, sending=False)
    set_recipients(
        db, letter, checked_recipients(db, troupe, sender, to, letter.on_behalf, sending=False)
    )


def discard(db: Session, actor: User, letter: Letter) -> None:
    if letter.state != DRAFT or letter.written_by_id != actor.id:
        raise conflict("Only a draft can be thrown away, by whoever is writing it.")
    db.delete(letter)
    db.flush()


def send(db: Session, actor: User, letter: Letter) -> None:
    """Send a draft: checked as it is now, against the troupe's settings, the sender's
    allowance and the players stopped. It waits for approval, or for delivery, or (at
    once) is delivered now."""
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
    to_ids = [r.character_id for r in recipients(db, letter) if r.character_id]
    to = list(db.scalars(select(Character).where(Character.id.in_(to_ids)))) if to_ids else []
    to = checked_recipients(db, troupe, sender, to, how.on_behalf, sending=True)
    set_recipients(db, letter, to)
    found = settings_of(troupe)
    counts = sender.kind == "pc" and not how.on_behalf
    if counts:
        left = allowance(db, troupe, sender)
        if left is not None and left.left <= 0:
            raise conflict(f"{sender.name} has no letters left {left.period}.")
    at = now()
    letter.sent_at = at
    letter.counts = counts
    wait = found.mode == APPROVAL and not how.on_behalf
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
            f"{sender.name} wrote a letter to {listed([c.name for c in to])}: it waits for"
            " your approval.",
            f"/troupes/{troupe.id}/letters",
            troupe_id=troupe.id,
        )
        db.flush()
        return
    queue(db, letter, at)


def described(letter: Letter, names: Sequence[str]) -> str:
    """A letter as the log names it: Agnes Wren's letter "A favour" to Marcus Vale."""
    return f"{letter.sender_name}'s letter “{letter.subject}” to {listed(list(names))}"


def queue(db: Session, letter: Letter, at: datetime) -> None:
    """Ready to go out: delivered now where the troupe delivers at once and it isn't
    held, otherwise when the worker finds it due."""
    letter.state = QUEUED
    letter.queued_at = at
    db.flush()
    troupe = db.get_one(Troupe, letter.troupe_id)
    if settings_of(troupe).delivery == AT_ONCE and letter.held_at is None:
        deliver(db, [letter], at)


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
    if letter.state == QUEUED and settings_of(troupe).delivery == AT_ONCE:
        deliver(db, [letter], now())


def stop(db: Session, actor: User, letter: Letter, note: str) -> None:
    """Stop a letter before delivery: it is returned to its sender with the note, and
    its letter given back."""
    if letter.state not in UNSENT:
        raise conflict("Only a letter not yet delivered can be stopped.")
    note = note.strip()
    end(letter, STOPPED, actor, note)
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


def waiting_to_go(db: Session, troupe: Troupe) -> list[Letter]:
    """The letters waiting to be delivered and not held, oldest first."""
    return list(
        db.scalars(
            select(Letter)
            .where(
                Letter.troupe_id == troupe.id,
                Letter.state == QUEUED,
                Letter.held_at.is_(None),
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
                returned.append((row.character_name, why))
                continue
            assert character is not None
            row.delivered_at = at
            delivered = True
            arrived.setdefault(character.id, []).append(letter)
            troupes[character.id] = letter.troupe_id
        letter.delivered_at = at
        if delivered:
            letter.state = DELIVERED
        else:
            end(letter, RETURNED, None, None)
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
    if len(found) == 1:
        summary = f"A letter arrived for {character.name} from {found[0].sender_name}."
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
    )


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
    """The troupe's letters due to go out at `at`, as its delivery setting says."""
    found = settings_of(troupe)
    query = select(Letter).where(
        Letter.troupe_id == troupe.id, Letter.state == QUEUED, Letter.held_at.is_(None)
    )
    if found.delivery == BY_HAND:
        return []
    if found.delivery == DELAY:
        query = query.where(Letter.queued_at <= at - timedelta(hours=found.delay_hours))
    elif found.delivery == BEFORE_DUE:
        batch = batch_at(db, troupe, found)
        if batch is None or at < batch:
            return []
        query = query.where(Letter.queued_at <= batch)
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
                Letter.troupe_id == troupe.id, Letter.state == QUEUED, Letter.held_at.is_(None)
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


# --- reading -------------------------------------------------------------------------------


def mark_read(db: Session, user: User, letter: Letter) -> None:
    """Opened by those a recipient's letter came to: read (its sender never knows)."""
    at = now()
    for row in reading_as(db, user, letter):
        if row.read_at is None:
            row.read_at = at


def of_character(db: Session, character: Character) -> list[Letter]:
    """Every letter from the character, and every one delivered to it, newest first."""
    received = select(LetterRecipient.letter_id).where(
        LetterRecipient.character_id == character.id, LetterRecipient.delivered_at.is_not(None)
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
