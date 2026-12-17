"""Letters between characters (#1473, horatio.letters): a character's letters and
writing one, from its page and the Play View; a letter's own page; and the staff's
side under Game night › Letters: those waiting for approval, waiting to go out and
delivered, holding, stopping, delivering and extra letters. And the troupe's settings
Between characters (horatio.between_characters): conversations, letters and the
players stopped from both."""

import uuid
from datetime import datetime
from typing import Literal

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import between_characters, conversations, letters, locations, signets
from horatio.api.conversations import (
    ConversationChoiceOut,
    ConversationPlayerOut,
    ConversationSettingsOut,
    ConversationStopIn,
    choice_list,
    players_in,
    troupes_of,
)
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.conversation_storage import NOT_SET_UP, storage
from horatio.models import Character, Letter, LetterRecipient, Troupe, User
from horatio.permissions import playable_character

router = APIRouter(tags=["letters"])

State = Literal["draft", "waiting", "refused", "queued", "delivered", "stopped", "returned"]


class LetterSettingsOut(letters.LetterSettings):
    pass


class LetterRecipientOut(BaseModel):
    character_id: uuid.UUID | None
    name: str
    # Returned to the sender unread, as it had died or retired by then: "final_death"
    # or "retired".
    returned_why: str | None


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


class LetterReplyToOut(BaseModel):
    id: uuid.UUID
    subject: str
    sender_name: str
    # Whether the viewer may open it.
    readable: bool


class LetterOut(LetterSummaryOut):
    body: str
    # Its seal, as those it came to see it (#1477).
    seal: signets.Seal
    reply_to: LetterReplyToOut | None
    # The characters the viewer can answer it as: those it came to whom they speak for.
    reply_as: list[ConversationChoiceOut]
    # A draft its writer is working on.
    can_edit: bool
    # For the troupe's staff.
    can_decide: bool
    can_hold: bool
    can_release: bool
    can_stop: bool
    can_deliver: bool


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


class LetterNew(LetterIn):
    troupe_id: uuid.UUID
    reply_to_id: uuid.UUID | None = None
    # Send it at once rather than keep it as a draft.
    send: bool = False


class LetterNote(BaseModel):
    note: str = Field(default="", max_length=1000)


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


class StaffLettersOut(BaseModel):
    settings: LetterSettingsOut
    # Whether the viewer approves and refuses letters.
    can_decide: bool
    unavailable: str | None
    waiting: list[LetterSummaryOut]
    queued: list[LetterSummaryOut]
    delivered: list[LetterSummaryOut]
    # Refused, stopped or returned.
    ended: list[LetterSummaryOut]
    next_delivery: NextDeliveryOut
    # The troupe's characters, to filter by and to give extra letters.
    characters: list[LetterCharacterOut]
    grants: list[LetterGrantOut]


class BetweenConversationsOut(ConversationSettingsOut):
    # Why conversations can't be had for want of Discord, or None.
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


def summary_fields(db: Session, user: User, letter: Letter, staff: bool) -> dict[str, object]:
    troupe = db.get_one(Troupe, letter.troupe_id)
    rows = letters.recipients(db, letter)
    mine = letters.reading_as(db, user, letter)
    sender_side = letters.on_sender_side(db, user, letter)
    writer = (
        db.get(User, letter.written_by_id)
        if staff and (letter.on_behalf or letter.sender_id is None)
        else None
    )
    return {
        "id": letter.id,
        "troupe_id": troupe.id,
        "troupe_name": troupe.name,
        "sender_id": letter.sender_id,
        "sender_name": letter.sender_name,
        "recipients": [
            LetterRecipientOut(
                character_id=r.character_id, name=r.character_name, returned_why=r.returned_why
            )
            for r in rows
        ],
        "subject": letter.subject,
        "state": letter.state,
        "sent_at": letter.sent_at,
        "delivered_at": letter.delivered_at,
        "held": letter.held_at is not None and (sender_side or staff),
        "unread": bool(mine) and any(r.read_at is None for r in mine),
        "note": letter.note if sender_side or staff else None,
        "written_by": writer.display_name if writer else None,
        "on_behalf": letter.on_behalf and (sender_side or staff),
    }


def summary_out(db: Session, user: User, letter: Letter) -> LetterSummaryOut:
    staff = letters.staff_reads(db, user, letter)
    return LetterSummaryOut.model_validate(summary_fields(db, user, letter, staff))


def letter_out(db: Session, user: User, letter: Letter) -> LetterOut:
    troupe = db.get_one(Troupe, letter.troupe_id)
    staff = letters.staff_reads(db, user, letter)
    reply_to = db.get(Letter, letter.reply_to_id) if letter.reply_to_id else None
    mine = letters.reading_as(db, user, letter)
    answering = [
        c
        for c in db.scalars(
            select(Character).where(
                Character.id.in_([r.character_id for r in mine if r.character_id])
            )
        )
        if c.status == "active"
    ]
    unsent = letter.state in letters.UNSENT
    return LetterOut.model_validate(
        {
            **summary_fields(db, user, letter, staff),
            "body": letter.body,
            "seal": signets.seal_of(db, letter),
            "reply_to": LetterReplyToOut(
                id=reply_to.id,
                subject=reply_to.subject,
                sender_name=reply_to.sender_name,
                readable=letters.may_read(db, user, reply_to),
            )
            if reply_to
            else None,
            "reply_as": choice_list(db, troupe, answering)
            if letter.state == letters.DELIVERED and letter.sender_id and troupe.archived_at is None
            else [],
            "can_edit": letter.state == letters.DRAFT and letter.written_by_id == user.id,
            "can_decide": letter.state == letters.WAITING and letters.deciding(db, user, troupe),
            "can_hold": staff and unsent and letter.held_at is None,
            "can_release": staff and unsent and letter.held_at is not None,
            "can_stop": staff and unsent,
            "can_deliver": staff and letter.state == letters.QUEUED and letter.held_at is None,
        }
    )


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
            r.character_id == character.id and r.delivered_at for r in letters.recipients(db, lt)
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
        send_now=body.send,
    )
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
    letters.edit(db, user, letter, characters_by_id(db, body.to), body.subject, body.body)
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
    letters.send(db, user, letter)
    db.commit()
    return letter_out(db, user, letter)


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
    it) if asked: waiting for approval, waiting to go out (and when they do),
    delivered, and refused, stopped or returned; the latest first, but for those
    waiting, oldest first."""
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

    def out(state: tuple[str, ...], oldest: bool = False) -> list[LetterSummaryOut]:
        chosen = [lt for lt in found if lt.state in state]
        if oldest:
            chosen.reverse()
        else:
            chosen = sorted(
                chosen,
                key=lambda lt: lt.delivered_at or lt.ended_at or lt.sent_at or lt.created_at,
                reverse=True,
            )[:SHOWN]
        return [summary_out(db, user, lt) for lt in chosen]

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
        waiting=out((letters.WAITING,), oldest=True),
        queued=out((letters.QUEUED,), oldest=True),
        delivered=out((letters.DELIVERED,)),
        ended=out((letters.REFUSED, letters.STOPPED, letters.RETURNED)),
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
            **rules,
            needs=conversations.no_server(db, troupe),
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
