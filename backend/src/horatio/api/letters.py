"""Letters between characters (#1473, horatio.letters): a character's letters and
writing one, from its page and the Play View; a letter's own page; and the staff's
side under Game night › Letters: those waiting for approval, waiting to go out and
delivered, holding, stopping, delivering and extra letters, hidden letters (#1494), and
who reads a letter's secret writing (#1496). Forged letters (#1495) show their
recipients the forged name, and what examining one found to the character who had it
examined. And the troupe's settings
Between characters (horatio.between_characters): conversations, letters and the
players stopped from both."""

import uuid
from datetime import UTC, datetime
from typing import Literal, cast

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import (
    between_characters,
    conversations,
    letter_awards,
    letter_examinations,
    letter_packages,
    letters,
    locations,
    signets,
)
from horatio.api.conversations import (
    ConversationChoiceOut,
    ConversationPlayerOut,
    ConversationSettingsOut,
    ConversationStopIn,
    choice_list,
    players_in,
    settings_out,
    troupes_of,
)
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.conversation_storage import NOT_SET_UP, storage
from horatio.letter_awards import AwardKind
from horatio.models import Character, Letter, LetterRecipient, LetterSecretReader, Troupe, User
from horatio.permissions import playable_character

router = APIRouter(tags=["letters"])

State = Literal[
    "draft", "waiting", "refused", "queued", "delivered", "stopped", "returned", "lost", "ended"
]
Signature = Literal["character", "alias", "unsigned"]
Trigger = Literal["date", "staff"]
SecretHow = Literal["key", "found", "broke"]


class LetterSettingsOut(letters.LetterSettings):
    pass


class LetterRecipientOut(BaseModel):
    # None where the viewer doesn't know who it is: a reply to an alias, for its writer.
    character_id: uuid.UUID | None
    name: str
    # Returned to the sender unread, as it had died or retired by then: "final_death"
    # or "retired".
    returned_why: str | None
    # For staff: burned by its character (#1498), when and by whom.
    burned_at: datetime | None
    burned_by: str | None
    # Passed on to it in a package (#1497): shown only to staff and those who speak for
    # it, never to its sender or other recipients. For staff, when it passed it on.
    in_package: bool = False
    passed_at: datetime | None = None


class LetterSummaryOut(BaseModel):
    id: uuid.UUID
    troupe_id: uuid.UUID
    troupe_name: str
    sender_id: uuid.UUID | None
    sender_name: str
    recipients: list[LetterRecipientOut]
    subject: str
    state: State
    sent_at: datetime | None
    delivered_at: datetime | None
    # Held by staff before delivery.
    held: bool
    # For a letter received: whether the character it came to has opened it.
    unread: bool
    # What staff said to the sender, for the sender's side and staff.
    note: str | None
    # For staff: who wrote it, where it isn't the character's player.
    written_by: str | None
    on_behalf: bool
    # #1474. The language it is written in (None: the troupe's everyday tongue), and
    # whether the viewer can't read it: then its subject and words are empty.
    language: str | None
    unreadable: bool
    # Signed by nobody: its sender shows as "Unsigned". A letter under an alias shows
    # the alias as its sender, to its recipients, with no id.
    unsigned: bool
    # The alias it went under, for its sender's side and staff.
    signed_as: str | None
    sealed: bool
    seal_description: str | None
    # The Retainer carrying it.
    courier_name: str | None
    # Its courier waylaid: "lost" or "late", for its sender's side and staff.
    waylaid: Literal["lost", "late"] | None
    # What it encloses (#1497): for its sender's side and staff, and once it arrived,
    # for its recipient. "Silver dagger", or a letter: “A favour”, from Agnes Wren.
    enclosed: str | None = None
    # #1494. Hidden away, for its sender's side and staff alone: delivered on
    # `hidden_until` ("date") or when staff say ("staff"), and how it is hidden.
    hidden: Trigger | None
    hidden_until: datetime | None
    hidden_how: str | None
    # #1495. Forged as another character, and how, for its sender's side and staff.
    # Its recipients see the forged character as its sender.
    forged_as: str | None
    forged_as_id: uuid.UUID | None
    forged_how: str | None
    # #1496. It has secret writing the viewer reads: its sender's side, staff, and those
    # staff said read it. False for everyone else, who never learn it is there.
    secret_writing: bool


class LetterFindingOut(BaseModel):
    """What examining a letter found (#1495), for the character who had it examined
    and staff."""

    character_name: str
    finding: letter_examinations.Finding
    # "It's a forgery, written by Marcus Vale."
    words: str


class LetterSecretReaderOut(BaseModel):
    """One of a letter's recipients and its secret writing, for staff (#1496)."""

    character_id: uuid.UUID
    name: str
    # Its writer gave it the key.
    named: bool
    # Staff said it reads it, and how: holding the key, or found or broke it.
    how: SecretHow | None


class LetterReplyToOut(BaseModel):
    id: uuid.UUID
    subject: str
    sender_name: str
    # Whether the viewer may open it.
    readable: bool


class EnclosureOut(BaseModel):
    """What a package encloses (#1497), as the viewer sees it."""

    kind: Literal["item", "letter"]
    name: str
    # The letter enclosed, where the viewer may open it.
    letter_id: uuid.UUID | None
    # For its sender's side and staff: where it stands, in words.
    state: Literal["waiting", "arrived", "stayed", "taken", "gone", "refused"] | None
    where: str | None
    # For its sender's side and staff: what it is, as `EnclosableOut.key` names it.
    key: str | None = None


class LetterOut(LetterSummaryOut):
    body: str
    enclosure: EnclosureOut | None = None
    # Waylaying its courier, staff can have its enclosure taken by one of these (#1497).
    takers: list[ConversationChoiceOut] = []
    # Its seal, as those it came to see it (#1477).
    seal: signets.Seal
    # #1474. Its seal broken by staff, for its recipients and staff; who opened it,
    # for staff alone.
    seal_broken: bool
    seal_note: str | None
    # For its sender's side and staff: what the sender was told of a waylaid courier;
    # for staff, until when a late one waits.
    waylaid_message: str | None
    late_until: datetime | None
    reply_to: LetterReplyToOut | None
    # The characters the viewer can answer it as: those it came to whom they speak for.
    reply_as: list[ConversationChoiceOut]
    # Those it came to that the viewer can burn it as, where the troupe lets characters
    # destroy letters (#1498).
    burn_as: list[ConversationChoiceOut]
    # A draft its writer is working on.
    can_edit: bool
    # For the troupe's staff.
    can_decide: bool
    can_hold: bool
    can_release: bool
    can_stop: bool
    can_deliver: bool
    can_break_seal: bool
    can_waylay: bool
    # A hidden letter not yet delivered (#1494): change when it goes, or end it.
    can_change_hidden: bool
    can_end: bool
    # #1495. What examining it found: for those who read as the character who had it
    # examined, theirs; for staff, all.
    examined: list[LetterFindingOut]
    # #1496. Its secret writing, for those who read it (else None); how it is hidden,
    # and the recipients its writer gave the key to, for its sender's side and staff;
    # and for staff, each recipient and whether it reads it.
    secret: str | None
    secret_method: str | None
    secret_keys: list[uuid.UUID]
    secret_readers: list[LetterSecretReaderOut]
    can_let_read: bool


class EnclosableOut(BaseModel):
    """Something the character can enclose: `key` is "item:<id>" or "letter:<id>"."""

    key: str
    kind: Literal["item", "letter"]
    name: str


class LetterTroupeOut(BaseModel):
    troupe_id: uuid.UUID
    troupe_name: str
    # Why nobody but staff writes letters there now, or None.
    unavailable: str | None
    # Why the viewer can't send one as the character now, or None when they can.
    why_not: str | None
    mode: Literal["off", "open", "approval"]
    most_recipients: int
    # How its letters go out, for the sending animation (#1475).
    delivery: Literal["at_once", "delay", "before_due", "by_hand"]
    as_player: bool
    on_behalf: bool
    # "2 of 3 letters left this cycle", where the troupe limits them and they count.
    allowance: str | None
    left: int | None
    # #1474: what the writer can choose where the troupe turned each on, else None
    # (or false): the character's languages, its Alternate Identities (and so signing
    # it unsigned), a seal, and its Retainers who can carry it.
    languages: list[str] | None
    aliases: list[str] | None
    seals: bool
    couriers: list[str] | None
    # #1494: the letter awards the character holds now, good until the troupe's next
    # cycle opens, for those who write as it: "hide", to hide a letter away; "secret",
    # secret writing (#1496).
    awards: list[AwardKind]
    # #1497: what a letter can enclose, where the troupe sends packages with letters
    # (not as a downtime action); else None.
    enclosable: list[EnclosableOut] | None = None


class CharacterLettersOut(BaseModel):
    troupes: list[LetterTroupeOut]
    received: list[LetterSummaryOut]
    sent: list[LetterSummaryOut]
    # Sent, and not yet delivered: waiting for approval or to go out.
    waiting: list[LetterSummaryOut]
    drafts: list[LetterSummaryOut]
    unread: int
    # Its signet (#1475), for those who write as it; and whether the viewer may change
    # it, which they may only where one of its troupes uses letters.
    signet: signets.Signet
    can_change_signet: bool
    # Its Computer rating, for the sending animation.
    computer: int


class LetterIn(BaseModel):
    to: list[uuid.UUID] = Field(default=[], max_length=50)
    subject: str = Field(default="", max_length=letters.SUBJECT_LIMIT + 100)
    body: str = Field(default="", max_length=letters.BODY_LIMIT + 1000)
    # #1474, where the troupe turned each on.
    language: str | None = Field(default=None, max_length=200)
    signature: Signature = "character"
    alias: str | None = Field(default=None, max_length=200)
    sealed: bool = False
    seal_description: str = Field(default="", max_length=letters.SEAL_LIMIT + 100)
    # One of the character's Retainers, by name.
    courier: str | None = Field(default=None, max_length=200)
    # #1494, with the award: hidden away, delivered on `hidden_until` ("date") or when
    # staff say ("staff"), and how it is hidden.
    hidden: Trigger | None = None
    hidden_until: datetime | None = None
    hidden_how: str = Field(default="", max_length=letters.HOW_LIMIT + 100)
    # #1497, where the troupe sends packages with letters: what it encloses, as
    # `EnclosableOut.key` names it; None for nothing.
    enclose: str | None = Field(default=None, max_length=200)
    # #1495, with the award: forged as another character of the troupe, and how.
    forged_as: uuid.UUID | None = None
    forged_how: str = Field(default="", max_length=letters.HOW_LIMIT + 100)

    def forging(self) -> letters.Forging | None:
        if self.forged_as is None:
            return None
        return letters.Forging(as_id=self.forged_as, how=self.forged_how)

    # #1496, with the award: secret writing (None: none), how it is hidden, and the
    # recipients given the key.
    secret: str | None = Field(default=None, max_length=letters.SECRET_LIMIT + 1000)
    secret_method: str = Field(default="", max_length=letters.METHOD_LIMIT + 100)
    secret_keys: list[uuid.UUID] = Field(default=[], max_length=50)

    def secret_writing(self) -> letters.Secret | None:
        if self.secret is None:
            return None
        return letters.Secret(
            text=self.secret, method=self.secret_method, keys=tuple(self.secret_keys)
        )

    def hiding(self) -> letters.Hiding | None:
        if self.hidden is None:
            return None
        return letters.Hiding(trigger=self.hidden, until=self.hidden_until, how=self.hidden_how)

    def touches(self) -> letters.Touches:
        return letters.Touches(
            language=self.language,
            signature=self.signature,
            alias=self.alias,
            sealed=self.sealed,
            seal_description=self.seal_description,
            courier=self.courier,
        )


class LetterNew(LetterIn):
    troupe_id: uuid.UUID
    reply_to_id: uuid.UUID | None = None
    # Send it at once rather than keep it as a draft.
    send: bool = False


class LetterNote(BaseModel):
    note: str = Field(default="", max_length=1000)


class LetterBurnIn(BaseModel):
    # The character it came to, burning it.
    character_id: uuid.UUID


class LetterSealIn(BaseModel):
    # Who opened it, for staff alone.
    note: str = Field(default="", max_length=letters.NOTE_LIMIT)


class LetterWaylayIn(BaseModel):
    fate: Literal["lost", "late"]
    # A late letter: until when. None: the troupe's next batch.
    until: datetime | None = None
    # What its sender is told, in story; empty for "Your courier Maria didn't return".
    message: str = Field(default="", max_length=letters.NOTE_LIMIT)
    # A package's enclosure taken (#1497), by `taken_by` or with none, by nobody named.
    enclosure_taken: bool = False
    taken_by: uuid.UUID | None = None


class LetterHiddenIn(BaseModel):
    """When a hidden letter goes out: on `until` ("date"), or when staff say."""

    trigger: Trigger
    until: datetime | None = None


class LetterSecretReadIn(BaseModel):
    """How a recipient reads a letter's secret writing: holding the key its writer
    gave, or having found or broken it."""

    how: SecretHow


class LetterGrantIn(BaseModel):
    character_id: uuid.UUID
    count: int = Field(ge=1, le=20)
    reason: str = Field(default="", max_length=1000)


class LetterGrantOut(BaseModel):
    id: uuid.UUID
    character_id: uuid.UUID
    character_name: str
    count: int
    reason: str
    by: str
    at: datetime


class LetterCharacterOut(BaseModel):
    id: uuid.UUID
    name: str
    kind: str
    # Its allowance now, where the troupe limits them: "2 of 3 letters left this cycle".
    allowance: str | None


class NextDeliveryOut(BaseModel):
    at: datetime | None
    words: str


class StaffLetterOut(LetterSummaryOut):
    """A letter not yet out, for its troupe's staff, with when it goes (#1483)."""

    # When it goes out: at a time of its own ("at"), with the troupe's batch, when a
    # storyteller delivers it ("by_hand"), held, late (its courier waylaid), or once
    # approved. `goes_out_at` is that time, where there is one: for "batch" and "late"
    # with none, the next cycle's batch.
    # Hidden (#1494): till its date, or with none, till staff deliver it.
    goes_out: Literal["at", "batch", "by_hand", "held", "late", "approval", "hidden"]
    goes_out_at: datetime | None
    # When it was sent, to wait for delivery or approval.
    queued_at: datetime | None


class StaffLettersOut(BaseModel):
    settings: LetterSettingsOut
    # Whether the viewer approves and refuses letters.
    can_decide: bool
    unavailable: str | None
    # Oldest first.
    waiting: list[StaffLetterOut]
    # Soonest to go out first; those with no time of their own after, then held ones.
    queued: list[StaffLetterOut]
    delivered: list[LetterSummaryOut]
    # Refused, stopped or returned.
    ended: list[LetterSummaryOut]
    next_delivery: NextDeliveryOut
    # The troupe's characters, to filter by and to give extra letters.
    characters: list[LetterCharacterOut]
    grants: list[LetterGrantOut]


class BetweenConversationsOut(ConversationSettingsOut):
    # Why conversations can't be had for want of Discord, or None; held in Horatio
    # (#1510), always None.
    needs: str | None
    # Why no conversation can close here, its history kept, or None.
    closing_waits: str | None


class StoppedOut(BaseModel):
    user_id: uuid.UUID
    name: str
    handle: str
    reason: str
    by: str
    at: datetime


class BetweenCharactersOut(BaseModel):
    # Whether the viewer changes the settings and stops players.
    can_decide: bool
    conversations: BetweenConversationsOut
    letters: LetterSettingsOut
    stopped: list[StoppedOut]
    # The troupe's players, to stop one.
    players: list[ConversationPlayerOut]


# --- reading -------------------------------------------------------------------------------


def recipients_out(
    db: Session, user: User, letter: Letter, staff: bool
) -> list[LetterRecipientOut]:
    """Who it is to. One written to as an alias (a reply to one) shows as the alias,
    with no id, to all but staff and those who speak for its character."""
    rows = letters.recipients(db, letter)
    hidden = [r.character_id for r in rows if r.shown_as and r.character_id]
    speaking = letters.voices(db, hidden, letter.troupe_id) if hidden and not staff else {}

    def seen(row: LetterRecipient) -> bool:
        if not row.shown_as or staff:
            return True
        return row.character_id is not None and user.id in speaking.get(row.character_id, set())

    passed = [r.character_id for r in rows if r.via_letter_id and r.character_id]
    holding = letters.voices(db, passed, letter.troupe_id) if passed and not staff else {}

    def listed(row: LetterRecipient) -> bool:
        """One passed it in a package, only for staff and those who speak for it."""
        if row.via_letter_id is None or staff:
            return True
        return row.character_id is not None and user.id in holding.get(row.character_id, set())

    burners = {r.burned_by_id for r in rows if r.burned_by_id} if staff else set()
    named = (
        {u.id: u.display_name for u in db.scalars(select(User).where(User.id.in_(burners)))}
        if burners
        else {}
    )
    return [
        LetterRecipientOut(
            character_id=r.character_id if seen(r) else None,
            name=r.character_name if seen(r) else letters.shown_recipient(r),
            returned_why=r.returned_why,
            burned_at=r.burned_at if staff else None,
            burned_by=named.get(r.burned_by_id) if staff and r.burned_by_id else None,
            in_package=r.via_letter_id is not None,
            passed_at=r.passed_at if staff else None,
        )
        for r in rows
        if listed(r)
    ]


def summary_fields(db: Session, user: User, letter: Letter, staff: bool) -> dict[str, object]:
    troupe = db.get_one(Troupe, letter.troupe_id)
    mine = letters.reading_as(db, user, letter)
    sender_side = letters.on_sender_side(db, user, letter)
    knows = (
        staff
        or sender_side
        or (letter.signature == letters.CHARACTER and not letters.forged(letter))
    )
    readable = letters.can_read(db, user, letter)
    writer = (
        db.get(User, letter.written_by_id)
        if staff and (letter.on_behalf or letter.sender_id is None)
        else None
    )
    return {
        "id": letter.id,
        "troupe_id": troupe.id,
        "troupe_name": troupe.name,
        # A forged letter's recipients see the character it was forged as (#1495).
        "sender_id": letter.sender_id if knows else letter.forged_as_id,
        "sender_name": letter.sender_name if knows else letters.shown_sender(letter),
        "recipients": recipients_out(db, user, letter, staff),
        "subject": letter.subject if readable else "",
        "state": letter.state,
        "sent_at": letter.sent_at,
        "delivered_at": letter.delivered_at,
        "held": letter.held_at is not None and (sender_side or staff),
        "unread": bool(mine) and any(r.read_at is None for r in mine),
        "note": letter.note if sender_side or staff else None,
        "written_by": writer.display_name if writer else None,
        "on_behalf": letter.on_behalf and (sender_side or staff),
        "language": letter.language,
        "unreadable": not readable,
        "unsigned": letter.signature == letters.UNSIGNED,
        "signed_as": letter.alias if letter.signature == letters.ALIAS and knows else None,
        "sealed": letter.sealed,
        "seal_description": letter.seal_description if letter.sealed else None,
        "courier_name": letter.courier_name,
        "waylaid": letter.waylaid if sender_side or staff else None,
        "hidden": letter.hidden_trigger if sender_side or staff else None,
        "hidden_until": letter.hidden_until if sender_side or staff else None,
        "hidden_how": letter.hidden_how if sender_side or staff else None,
        "forged_as": letter.forged_as_name if sender_side or staff else None,
        "forged_as_id": letter.forged_as_id if sender_side or staff else None,
        "forged_how": letter.forged_how if sender_side or staff else None,
        "secret_writing": letters.reads_secret(db, user, letter),
        "enclosed": enclosed_words(db, letter, sender_side or staff, bool(mine)),
    }


def enclosed_words(db: Session, letter: Letter, knows: bool, received: bool) -> str | None:
    """What it encloses (#1497), for its sender's side and staff; for those it came to,
    once it arrived with them."""
    found = letter_packages.of_letter(db, letter)
    if found is None or not (knows or (received and found.state == letter_packages.ARRIVED)):
        return None
    return found.name


def enclosure_out(
    db: Session, user: User, letter: Letter, knows: bool, received: bool
) -> EnclosureOut | None:
    found = letter_packages.of_letter(db, letter)
    if found is None or not (knows or (received and found.state == letter_packages.ARRIVED)):
        return None
    enclosed = (
        db.get(Letter, found.enclosed_letter_id) if found.enclosed_letter_id is not None else None
    )
    return EnclosureOut(
        kind="letter" if found.kind == letter_packages.LETTER else "item",
        name=found.name,
        letter_id=enclosed.id if enclosed and letters.may_read(db, user, enclosed) else None,
        state=found.state if knows else None,  # type: ignore[arg-type]
        where=letter_packages.where_words(found) if knows else None,
        key=letter_packages.key_of(found.kind, found_id)
        if knows and (found_id := found.item_id or found.enclosed_letter_id)
        else None,
    )


def summary_out(db: Session, user: User, letter: Letter) -> LetterSummaryOut:
    staff = letters.staff_reads(db, user, letter)
    return LetterSummaryOut.model_validate(summary_fields(db, user, letter, staff))


def letter_out(db: Session, user: User, letter: Letter) -> LetterOut:
    troupe = db.get_one(Troupe, letter.troupe_id)
    staff = letters.staff_reads(db, user, letter)
    reply_to = db.get(Letter, letter.reply_to_id) if letter.reply_to_id else None
    mine = letters.reading_as(db, user, letter)
    sender_side = letters.on_sender_side(db, user, letter)
    readable = letters.can_read(db, user, letter)
    reply_readable = reply_to is not None and letters.may_read(db, user, reply_to)
    theirs = list(
        db.scalars(
            select(Character).where(
                Character.id.in_([r.character_id for r in mine if r.character_id])
            )
        )
    )
    answering = [c for c in theirs if c.status == "active"]
    unsent = letter.state in letters.UNSENT
    told = sender_side or staff
    readers = letters.secret_readers(db, letter) if letter.secret is not None and told else []
    return LetterOut.model_validate(
        {
            **summary_fields(db, user, letter, staff),
            "body": letter.body if readable else "",
            "seal": signets.seal_of(db, letter),
            "seal_broken": letter.seal_broken_at is not None and (staff or bool(mine)),
            "seal_note": letter.seal_note if staff else None,
            "waylaid_message": letter.waylaid_message if sender_side or staff else None,
            "late_until": letter.late_until if staff else None,
            "reply_to": LetterReplyToOut(
                id=reply_to.id,
                subject=reply_to.subject if letters.can_read(db, user, reply_to) else "",
                sender_name=reply_to.sender_name
                if letters.knows_sender(db, user, reply_to)
                else letters.shown_sender(reply_to),
                readable=reply_readable,
            )
            if reply_to
            else None,
            "reply_as": choice_list(db, troupe, answering)
            if letter.state == letters.DELIVERED
            and letter.sender_id
            and letter.signature != letters.UNSIGNED
            and troupe.archived_at is None
            else [],
            "burn_as": choice_list(db, troupe, theirs)
            if letters.settings_of(troupe).burning
            else [],
            "can_edit": letter.state == letters.DRAFT and letter.written_by_id == user.id,
            "can_decide": letter.state == letters.WAITING and letters.deciding(db, user, troupe),
            "can_hold": staff and unsent and letter.held_at is None,
            "can_release": staff and unsent and letter.held_at is not None,
            "can_stop": staff and unsent,
            "can_deliver": staff and letter.state == letters.QUEUED and letter.held_at is None,
            "can_break_seal": staff and unsent and letter.sealed and letter.seal_broken_at is None,
            "can_waylay": staff and letter.state == letters.QUEUED and bool(letter.courier_name),
            "can_change_hidden": staff and unsent and letter.hidden_trigger is not None,
            "can_end": staff and unsent and letter.hidden_trigger is not None,
            "examined": [
                LetterFindingOut(
                    character_name=name,
                    finding=row.finding,  # type: ignore[arg-type]
                    words=letter_examinations.words(row, letter),
                )
                for row, name in letter_examinations.of_letter(
                    db,
                    letter,
                    None if staff else {r.character_id for r in mine if r.character_id},
                )
            ],
            "secret": letter.secret if letters.reads_secret(db, user, letter) else None,
            "secret_method": letter.secret_method if told else None,
            "secret_keys": [r.character_id for r in readers if r.named],
            "secret_readers": secret_readers_out(db, letter, readers) if staff else [],
            "can_let_read": staff
            and letter.secret is not None
            and letter.state in (*letters.UNSENT, letters.DELIVERED),
            "enclosure": enclosure_out(db, user, letter, sender_side or staff, bool(mine)),
            "takers": choice_list(
                db,
                troupe,
                [c for c in letters.choices(db, troupe, as_staff=True) if c.id != letter.sender_id],
            )
            if staff
            and letter.state == letters.QUEUED
            and letter.courier_name
            and letter_packages.of_letter(db, letter) is not None
            else [],
        }
    )


def secret_readers_out(
    db: Session, letter: Letter, readers: list[LetterSecretReader]
) -> list[LetterSecretReaderOut]:
    """Each of its recipients and its secret writing, for staff (#1496)."""
    by_id = {r.character_id: r for r in readers}
    found: list[LetterSecretReaderOut] = []
    for row in letters.recipients(db, letter):
        if row.character_id is None or any(f.character_id == row.character_id for f in found):
            continue
        reader = by_id.get(row.character_id)
        found.append(
            LetterSecretReaderOut(
                character_id=row.character_id,
                name=row.character_name,
                named=bool(reader and reader.named),
                how=cast(SecretHow, reader.how) if reader and reader.allowed_at else None,
            )
        )
    return found


def seen_letter(db: Session, user: User, letter_id: uuid.UUID, *, lock: bool = False) -> Letter:
    letter = db.get(Letter, letter_id, with_for_update=lock, populate_existing=lock)
    if letter is None or not letters.may_read(db, user, letter):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such letter.")
    return letter


def troupe_out(db: Session, user: User, character: Character, troupe: Troupe) -> LetterTroupeOut:
    found = letters.settings_of(troupe)
    how = letters.writing(db, user, character, troupe)
    left = letters.allowance(db, troupe, character) if how.as_player else None
    counts = character.kind == "pc" and how.as_player
    writes = how.as_player or how.on_behalf
    return LetterTroupeOut(
        troupe_id=troupe.id,
        troupe_name=troupe.name,
        unavailable=letters.unavailable(troupe),
        why_not=letters.why_not_writing(db, user, character, troupe),
        mode=found.mode,
        most_recipients=found.most_recipients,
        delivery=found.delivery,
        as_player=how.as_player,
        on_behalf=how.on_behalf,
        allowance=left.words() if left is not None and counts else None,
        left=left.left if left is not None and counts else None,
        languages=letters.languages_of(db, character) if writes and found.languages else None,
        aliases=letters.aliases_of(db, character) if writes and found.aliases else None,
        seals=writes and found.seals,
        couriers=[c.name for c in letters.couriers_of(db, character)]
        if writes and found.couriers
        else None,
        awards=letter_awards.kinds_held(db, troupe, character) if writes else [],
        enclosable=[
            EnclosableOut(key=c.key, kind=c.kind, name=c.name)
            for c in letter_packages.choices(db, troupe, character)
        ]
        if writes and letter_packages.with_letters(troupe)
        else None,
    )


@router.get("/characters/{character_id}/letters")
def character_letters(
    character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> CharacterLettersOut:
    """A character's letters, for those who write as it and the staff of the troupes
    they went through: received, sent, waiting to go out, and the viewer's drafts; and
    whether they can write another in each of its troupes."""
    character = playable_character(db, user, character_id)
    its_troupes = troupes_of(db, character)
    troupes = [troupe_out(db, user, character, t) for t in its_troupes]
    found = [lt for lt in letters.of_character(db, character) if letters.may_read(db, user, lt)]
    received = [
        lt
        for lt in found
        if any(
            r.character_id == character.id
            and r.delivered_at
            and r.burned_at is None
            and r.passed_at is None
            for r in letters.recipients(db, lt)
        )
    ]
    own = [lt for lt in found if lt.sender_id == character.id]
    outs = {lt.id: summary_out(db, user, lt) for lt in found}
    shown_received = [outs[lt.id] for lt in received]
    return CharacterLettersOut(
        troupes=troupes,
        received=shown_received,
        sent=[outs[lt.id] for lt in own if lt.state in letters.ENDED],
        waiting=[outs[lt.id] for lt in own if lt.state in letters.UNSENT],
        drafts=[
            outs[lt.id] for lt in own if lt.state == letters.DRAFT and lt.written_by_id == user.id
        ],
        unread=sum(1 for out in shown_received if out.unread),
        signet=signets.of(character),
        can_change_signet=signets.may_change(db, user, character, its_troupes),
        computer=locations.rating_of(db, character, "skills", "Computer"),
    )


@router.put("/characters/{character_id}/signet")
def change_signet(
    character_id: uuid.UUID, body: signets.SignetChoice, db: DbSession, user: CurrentUser
) -> signets.Signet:
    """Choose the character's signet, the seal on its letters: its initial, style and
    wax, each left out for the default. Only where one of its troupes uses letters, by
    its player or that troupe's running staff."""
    character = playable_character(db, user, character_id)
    if not signets.may_change(db, user, character, troupes_of(db, character)):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "A signet is chosen only where the character's troupe uses letters, by its"
            " player or the troupe's staff.",
        )
    signets.change(db, user, character, body)
    db.commit()
    return signets.of(character)


def writing_troupe(db: Session, user: User, character: Character, troupe_id: uuid.UUID) -> Troupe:
    troupe = next((t for t in troupes_of(db, character) if t.id == troupe_id), None)
    if troupe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"{character.name} isn't in that troupe.")
    how = letters.writing(db, user, character, troupe)
    if not how.as_player and not how.on_behalf:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Only its player, or the troupe's staff, write its letters."
        )
    return troupe


@router.get("/characters/{character_id}/letters/choices")
def letter_choices(
    character_id: uuid.UUID, troupe_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[ConversationChoiceOut]:
    """Whom the character can write to in the troupe: its other characters, as the
    troupe's pickers offer them, and for staff every one."""
    character = playable_character(db, user, character_id)
    troupe = writing_troupe(db, user, character, troupe_id)
    how = letters.writing(db, user, character, troupe)
    found = letters.choices(db, troupe, as_staff=how.on_behalf)
    return choice_list(db, troupe, [c for c in found if c.id != character.id])


def characters_by_id(db: Session, ids: list[uuid.UUID]) -> list[Character]:
    found = list(db.scalars(select(Character).where(Character.id.in_(ids)))) if ids else []
    if len(found) != len(set(ids)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such character.")
    return found


@router.post("/characters/{character_id}/letters")
def write_letter(
    character_id: uuid.UUID, body: LetterNew, db: DbSession, user: CurrentUser
) -> LetterOut:
    """Write a letter as the character: kept as a draft, or sent at once. A reply names
    the letter it answers."""
    character = playable_character(db, user, character_id)
    troupe = writing_troupe(db, user, character, body.troupe_id)
    reply_to = None
    if body.reply_to_id:
        reply_to = seen_letter(db, user, body.reply_to_id)
    letter = letters.write(
        db,
        user,
        troupe,
        character,
        characters_by_id(db, body.to),
        body.subject,
        body.body,
        reply_to=reply_to,
        send_now=body.send and not body.enclose,
        touches=body.touches(),
        hiding=body.hiding(),
        forging=body.forging(),
        secret=body.secret_writing(),
    )
    if body.enclose:
        # A package (#1497): enclosed in the draft, then sent.
        letter_packages.enclose(db, letter, body.enclose)
        if body.send:
            letter_packages.check_sending(db, letter)
            letters.send(db, user, letter)
    db.commit()
    return letter_out(db, user, letter)


@router.get("/letters/{letter_id}")
def read_letter(letter_id: uuid.UUID, db: DbSession, user: CurrentUser) -> LetterOut:
    """One letter, for its sender's side, those it came to and the troupe's staff.
    Opened by one it came to, it is read."""
    letter = seen_letter(db, user, letter_id)
    out = letter_out(db, user, letter)
    if out.unread:
        letters.mark_read(db, user, letter)
        db.commit()
    return out


@router.put("/letters/{letter_id}")
def edit_letter(
    letter_id: uuid.UUID, body: LetterIn, db: DbSession, user: CurrentUser
) -> LetterOut:
    """Change a draft."""
    letter = seen_letter(db, user, letter_id, lock=True)
    letters.edit(
        db,
        user,
        letter,
        characters_by_id(db, body.to),
        body.subject,
        body.body,
        body.touches(),
        body.hiding(),
        body.secret_writing(),
        forging=body.forging(),
    )
    letter_packages.enclose(db, letter, body.enclose)
    db.commit()
    return letter_out(db, user, letter)


@router.delete("/letters/{letter_id}", status_code=status.HTTP_204_NO_CONTENT)
def discard_letter(letter_id: uuid.UUID, db: DbSession, user: CurrentUser) -> None:
    """Throw a draft away."""
    letter = seen_letter(db, user, letter_id, lock=True)
    letters.discard(db, user, letter)
    db.commit()


@router.post("/letters/{letter_id}/send")
def send_letter(letter_id: uuid.UUID, db: DbSession, user: CurrentUser) -> LetterOut:
    """Send a draft."""
    letter = seen_letter(db, user, letter_id, lock=True)
    letter_packages.check_sending(db, letter)
    letters.send(db, user, letter)
    db.commit()
    return letter_out(db, user, letter)


@router.post("/letters/{letter_id}/burn", status_code=status.HTTP_204_NO_CONTENT)
def burn_letter(letter_id: uuid.UUID, body: LetterBurnIn, db: DbSession, user: CurrentUser) -> None:
    """Burn a letter as a character it came to, where the troupe lets characters destroy
    letters (#1498): gone for that character, kept for staff. It can't be undone."""
    letter = seen_letter(db, user, letter_id, lock=True)
    letters.burn(db, user, letter, body.character_id)
    db.commit()


# --- staff on one letter -------------------------------------------------------------------


def staff_letter(
    db: Session, user: User, letter_id: uuid.UUID, *, deciding: bool = False
) -> Letter:
    letter = seen_letter(db, user, letter_id, lock=True)
    troupe = db.get_one(Troupe, letter.troupe_id)
    allowed = (
        letters.deciding(db, user, troupe) if deciding else letters.staff_reads(db, user, letter)
    )
    if not allowed:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Only the troupe's storytellers approve letters."
            if deciding
            else "Only the troupe's staff do that.",
        )
    return letter


@router.post("/letters/{letter_id}/approve")
def approve_letter(letter_id: uuid.UUID, db: DbSession, user: CurrentUser) -> LetterOut:
    letter = staff_letter(db, user, letter_id, deciding=True)
    letters.approve(db, user, letter)
    db.commit()
    return letter_out(db, user, letter)


@router.post("/letters/{letter_id}/refuse")
def refuse_letter(
    letter_id: uuid.UUID, body: LetterNote, db: DbSession, user: CurrentUser
) -> LetterOut:
    letter = staff_letter(db, user, letter_id, deciding=True)
    letters.refuse(db, user, letter, body.note)
    db.commit()
    return letter_out(db, user, letter)


@router.post("/letters/{letter_id}/hold")
def hold_letter(
    letter_id: uuid.UUID, body: LetterNote, db: DbSession, user: CurrentUser
) -> LetterOut:
    """Hold a letter before delivery, with a note its sender reads."""
    letter = staff_letter(db, user, letter_id)
    letters.hold(db, user, letter, body.note)
    db.commit()
    return letter_out(db, user, letter)


@router.post("/letters/{letter_id}/release")
def release_letter(letter_id: uuid.UUID, db: DbSession, user: CurrentUser) -> LetterOut:
    letter = staff_letter(db, user, letter_id)
    letters.release(db, user, letter)
    db.commit()
    return letter_out(db, user, letter)


@router.post("/letters/{letter_id}/stop")
def stop_letter(
    letter_id: uuid.UUID, body: LetterNote, db: DbSession, user: CurrentUser
) -> LetterOut:
    """Stop a letter before delivery: it goes back to its sender with the note."""
    letter = staff_letter(db, user, letter_id)
    letters.stop(db, user, letter, body.note)
    db.commit()
    return letter_out(db, user, letter)


@router.post("/letters/{letter_id}/deliver")
def deliver_letter(letter_id: uuid.UUID, db: DbSession, user: CurrentUser) -> LetterOut:
    """Deliver one letter waiting to go out, now."""
    letter = staff_letter(db, user, letter_id)
    letters.deliver_one(db, user, letter)
    db.commit()
    return letter_out(db, user, letter)


@router.post("/letters/{letter_id}/break-seal")
def break_letter_seal(
    letter_id: uuid.UUID, body: LetterSealIn, db: DbSession, user: CurrentUser
) -> LetterOut:
    """Break a sealed letter's seal before delivery, as story (#1474): it is still
    delivered, its recipients see the seal was broken, and the note is for staff."""
    letter = staff_letter(db, user, letter_id)
    letters.break_seal(db, user, letter, body.note)
    db.commit()
    return letter_out(db, user, letter)


@router.post("/letters/{letter_id}/waylay")
def waylay_letter(
    letter_id: uuid.UUID, body: LetterWaylayIn, db: DbSession, user: CurrentUser
) -> LetterOut:
    """Waylay a letter's courier on the way, as story (#1474): lost, or late."""
    letter = staff_letter(db, user, letter_id)
    taker = None
    if body.enclosure_taken and body.taken_by is not None:
        troupe = db.get_one(Troupe, letter.troupe_id)
        taker = next(
            (
                c
                for c in letters.choices(db, troupe, as_staff=True)
                if c.id == body.taken_by and c.id != letter.sender_id
            ),
            None,
        )
        if taker is None:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"That isn't one of {troupe.name}'s characters.",
            )
    letters.waylay(
        db,
        user,
        letter,
        body.fate,
        body.until,
        body.message,
        taken=body.enclosure_taken,
        taker=taker,
    )
    db.commit()
    return letter_out(db, user, letter)


@router.put("/letters/{letter_id}/hidden")
def change_hidden_letter(
    letter_id: uuid.UUID, body: LetterHiddenIn, db: DbSession, user: CurrentUser
) -> LetterOut:
    """Change when a hidden letter goes out: on a date, or when staff say (#1494)."""
    letter = staff_letter(db, user, letter_id)
    letters.change_hidden(db, user, letter, body.trigger, body.until)
    db.commit()
    return letter_out(db, user, letter)


@router.post("/letters/{letter_id}/end")
def end_hidden_letter(
    letter_id: uuid.UUID, body: LetterNote, db: DbSession, user: CurrentUser
) -> LetterOut:
    """End a hidden letter before delivery, as story (found and destroyed, say): never
    delivered, with a note its sender reads (#1494)."""
    letter = staff_letter(db, user, letter_id)
    letters.end_hidden(db, user, letter, body.note)
    db.commit()
    return letter_out(db, user, letter)


@router.put("/letters/{letter_id}/secret-readers/{character_id}")
def let_read_secret(
    letter_id: uuid.UUID,
    character_id: uuid.UUID,
    body: LetterSecretReadIn,
    db: DbSession,
    user: CurrentUser,
) -> LetterOut:
    """Say one of its recipients reads its secret writing (#1496): a key holder its
    writer named, or one who found or broke it."""
    letter = staff_letter(db, user, letter_id)
    letters.let_read_secret(db, user, letter, character_id, body.how)
    db.commit()
    return letter_out(db, user, letter)


@router.delete("/letters/{letter_id}/secret-readers/{character_id}")
def stop_reading_secret(
    letter_id: uuid.UUID, character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> LetterOut:
    """Take back one recipient's reading of its secret writing (#1496)."""
    letter = staff_letter(db, user, letter_id)
    letters.stop_reading_secret(db, user, letter, character_id)
    db.commit()
    return letter_out(db, user, letter)


# --- the staff's side ------------------------------------------------------------------------


def staff_of(db: Session, user: User, troupe_id: uuid.UUID, *, deciding: bool = False) -> Troupe:
    troupe = db.get(Troupe, troupe_id)
    if troupe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such troupe.")
    allowed = letters.deciding(db, user, troupe) if deciding else letters.running(db, user, troupe)
    if not allowed:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Only the troupe's storytellers do that."
            if deciding
            else "Only the troupe's staff see its letters.",
        )
    return troupe


# The most delivered and ended letters the staff's list shows.
SHOWN = 200


@router.get("/troupes/{troupe_id}/letters")
def staff_letters(
    troupe_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
    character_id: uuid.UUID | None = None,
) -> StaffLettersOut:
    """The troupe's letters, for its running staff, by one character (from it or to
    it) if asked: waiting for approval (oldest first), waiting to go out (each with
    when it goes, soonest first, #1483), delivered, and refused, stopped or returned
    (the latest first)."""
    troupe = staff_of(db, user, troupe_id)
    query = select(Letter).where(Letter.troupe_id == troupe.id, Letter.state != letters.DRAFT)
    if character_id is not None:
        query = query.where(
            (Letter.sender_id == character_id)
            | Letter.id.in_(
                select(LetterRecipient.letter_id).where(
                    LetterRecipient.character_id == character_id
                )
            )
        )
    found = list(db.scalars(query.order_by(Letter.sent_at.desc(), Letter.id)))

    def out(state: tuple[str, ...]) -> list[LetterSummaryOut]:
        chosen = sorted(
            (lt for lt in found if lt.state in state),
            key=lambda lt: lt.delivered_at or lt.ended_at or lt.sent_at or lt.created_at,
            reverse=True,
        )[:SHOWN]
        return [summary_out(db, user, lt) for lt in chosen]

    found_settings = letters.settings_of(troupe)
    batch = (
        letters.batch_at(db, troupe, found_settings)
        if found_settings.delivery == letters.BEFORE_DUE
        else None
    )
    at = letters.now()

    def unsent(state: str) -> list[StaffLetterOut]:
        chosen = [
            (lt, letters.goes_out(lt, found_settings, batch, at))
            for lt in found
            if lt.state == state
        ]
        # Soonest first: a time of its own, then those waiting for something with none
        # (the next batch, a storyteller's hand), held ones last; oldest sent first within.
        last = datetime.max.replace(tzinfo=UTC)

        def order(pair: tuple[Letter, letters.GoesOut]) -> tuple[int, datetime, datetime, str]:
            letter, going = pair
            rank = 2 if going.kind == "held" else 0 if going.at is not None else 1
            sent = letter.queued_at or letter.sent_at or letter.created_at
            return (rank, going.at or last, sent, str(letter.id))

        return [
            StaffLetterOut.model_validate(
                {
                    **summary_fields(db, user, lt, letters.staff_reads(db, user, lt)),
                    "goes_out": going.kind,
                    "goes_out_at": going.at,
                    "queued_at": lt.queued_at or lt.sent_at,
                }
            )
            for lt, going in sorted(chosen, key=order)
        ]

    characters = conversations.choices(db, troupe, as_staff=True)
    grants = letters.grants_in(db, troupe)
    names = {c.id: c.name for c in characters}
    givers = {
        u.id: u.display_name
        for u in db.scalars(select(User).where(User.id.in_({g.granted_by_id for g in grants})))
    }
    next_one = letters.next_delivery(db, troupe)
    return StaffLettersOut(
        settings=LetterSettingsOut.model_validate(letters.settings_of(troupe).model_dump()),
        can_decide=letters.deciding(db, user, troupe),
        unavailable=letters.unavailable(troupe),
        waiting=unsent(letters.WAITING),
        queued=unsent(letters.QUEUED),
        delivered=out((letters.DELIVERED,)),
        ended=out(
            (
                letters.REFUSED,
                letters.STOPPED,
                letters.RETURNED,
                letters.LOST,
                letters.ENDED_BY_STAFF,
            )
        ),
        next_delivery=NextDeliveryOut(at=next_one.at, words=next_one.words),
        characters=[
            LetterCharacterOut(
                id=c.id,
                name=c.name,
                kind=c.kind,
                allowance=allowance.words()
                if c.kind == "pc" and (allowance := letters.allowance(db, troupe, c))
                else None,
            )
            for c in characters
        ],
        grants=[
            LetterGrantOut(
                id=g.id,
                character_id=g.character_id,
                character_name=names.get(g.character_id)
                or db.get_one(Character, g.character_id).name,
                count=g.count,
                reason=g.reason,
                by=givers.get(g.granted_by_id, "Someone"),
                at=g.created_at,
            )
            for g in grants
        ],
    )


class DeliveredOut(BaseModel):
    delivered: int


@router.post("/troupes/{troupe_id}/letters/deliver")
def deliver_troupe_letters(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> DeliveredOut:
    """Deliver every letter waiting to go out and not held, now."""
    troupe = staff_of(db, user, troupe_id)
    count = letters.deliver_now(db, user, troupe)
    db.commit()
    return DeliveredOut(delivered=count)


@router.post("/troupes/{troupe_id}/letters/extra", status_code=status.HTTP_201_CREATED)
def give_extra_letters(
    troupe_id: uuid.UUID, body: LetterGrantIn, db: DbSession, user: CurrentUser
) -> None:
    """Give a character extra letters for the current period, with a reason."""
    troupe = staff_of(db, user, troupe_id)
    character = db.get(Character, body.character_id)
    if character is None or character.id not in {
        c.id for c in conversations.choices(db, troupe, as_staff=True)
    }:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such character in this troupe.")
    letters.grant(db, user, troupe, character, body.count, body.reason)
    db.commit()


@router.put("/troupes/{troupe_id}/letters/settings", status_code=status.HTTP_204_NO_CONTENT)
def change_letter_settings(
    troupe_id: uuid.UUID, body: letters.LetterSettings, db: DbSession, user: CurrentUser
) -> None:
    """Whether the troupe's characters write letters, the allowance and delivery: the
    troupe's storytellers."""
    troupe = staff_of(db, user, troupe_id, deciding=True)
    letters.change_settings(db, user, troupe, body)
    db.commit()


# --- between characters ----------------------------------------------------------------------


@router.get("/troupes/{troupe_id}/between-characters")
def between_characters_settings(
    troupe_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> BetweenCharactersOut:
    """The troupe's settings Between characters, for its running staff: private
    conversations on Discord, letters, and the players stopped from both."""
    troupe = staff_of(db, user, troupe_id)
    rules = conversations.rules_of(troupe)
    stopped = between_characters.stopped_of(troupe)
    ids = [uuid.UUID(k) for k in stopped] + [
        uuid.UUID(s["by"]) for s in stopped.values() if s.get("by")
    ]
    people = {u.id: u for u in db.scalars(select(User).where(User.id.in_(ids)))} if ids else {}
    listed = [
        StoppedOut(
            user_id=uuid.UUID(key),
            name=people[uuid.UUID(key)].display_name,
            handle=people[uuid.UUID(key)].handle,
            reason=str(s.get("reason") or ""),
            by=people[uuid.UUID(s["by"])].display_name
            if s.get("by") and uuid.UUID(s["by"]) in people
            else "Someone",
            at=datetime.fromisoformat(s["at"]),
        )
        for key, s in stopped.items()
        if uuid.UUID(key) in people
    ]
    return BetweenCharactersOut(
        can_decide=letters.deciding(db, user, troupe),
        conversations=BetweenConversationsOut(
            **settings_out(db, troupe, rules).model_dump(),
            needs=conversations.no_server(db, troupe)
            if conversations.place_of(db, troupe) == conversations.DISCORD
            else None,
            closing_waits=NOT_SET_UP if storage() is None else None,
        ),
        letters=LetterSettingsOut.model_validate(letters.settings_of(troupe).model_dump()),
        stopped=sorted(listed, key=lambda s: s.name.casefold()),
        players=[
            ConversationPlayerOut(id=p.id, name=p.display_name, handle=p.handle)
            for p in players_in(db, troupe)
        ],
    )


@router.put(
    "/troupes/{troupe_id}/between-characters/stopped/{user_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def stop_player(
    troupe_id: uuid.UUID,
    user_id: uuid.UUID,
    body: ConversationStopIn,
    db: DbSession,
    user: CurrentUser,
) -> None:
    """Stop one player from asking for conversations and sending letters, with a reason
    only staff see."""
    troupe = staff_of(db, user, troupe_id, deciding=True)
    player = db.get(User, user_id)
    if player is None or player not in players_in(db, troupe):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such player in this troupe.")
    between_characters.stop(db, user, troupe, player, body.reason)
    db.commit()


@router.delete(
    "/troupes/{troupe_id}/between-characters/stopped/{user_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def allow_player(
    troupe_id: uuid.UUID, user_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> None:
    """Let a stopped player ask and write again."""
    troupe = staff_of(db, user, troupe_id, deciding=True)
    player = db.get(User, user_id)
    if player is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such player.")
    between_characters.allow(db, user, troupe, player)
    db.commit()
