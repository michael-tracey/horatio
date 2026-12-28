"""Conversations held in Horatio (#1510, horatio.conversation_messages): reading one's
messages (which marks it read), writing a draft as one of its characters, attaching
pictures, sending it, and staff hiding a message. The page asks again every few
seconds while it is open."""

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import File, Form, HTTPException, Query, UploadFile, status
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from horatio import conversation_messages, conversations, pictures
from horatio.api.conversations import locked_conversation, seen_conversation
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.buckets import StorageError, read
from horatio.conversation_storage import storage
from horatio.db import waiting
from horatio.models import Conversation, ConversationMessage, User

router = APIRouter(tags=["conversations"])


class MessageFileOut(BaseModel):
    name: str
    # The picture's address in Horatio, and its size.
    picture: str | None
    width: int | None = None
    height: int | None = None


class MessageOut(BaseModel):
    id: uuid.UUID
    at: datetime
    # The character it was written as; None, with `by_horatio`, for Horatio's own.
    character_id: uuid.UUID | None
    character_name: str
    by_horatio: bool
    # Written by the viewer.
    mine: bool
    # Markdown. Empty, with no files, when staff hid it and the viewer isn't staff.
    text: str
    files: list[MessageFileOut]
    hidden: bool


class DraftOut(BaseModel):
    character_id: uuid.UUID | None
    text: str
    files: list[MessageFileOut]


class WriteAsOut(BaseModel):
    id: uuid.UUID
    name: str


class ConversationMessagesOut(BaseModel):
    # The latest sent messages, oldest first, and whether there are earlier ones.
    messages: list[MessageOut]
    earlier: bool
    # The viewer's message not sent yet, which only they see.
    draft: DraftOut | None
    # The characters the viewer writes as; none for staff acting as staff.
    write_as: list[WriteAsOut]
    # Why the viewer can't write in it now, or None when they can.
    why_not: str | None
    can_hide: bool
    # Whether pictures can be attached here (somewhere to keep them is set up).
    pictures: bool
    text_limit: int
    most_pictures: int


class DraftIn(BaseModel):
    text: str = Field(default="", max_length=conversation_messages.TEXT_LIMIT)
    # The character it is written as; None for the writer's first.
    character_id: uuid.UUID | None = None


class HiddenIn(BaseModel):
    hidden: bool


def picture_url(conversation_id: uuid.UUID, name: str) -> str:
    return f"/api/conversations/{conversation_id}/pictures/{name}"


def files_out(conversation: Conversation, message: ConversationMessage) -> list[MessageFileOut]:
    return [
        MessageFileOut(
            name=str(f.get("name") or "picture"),
            picture=picture_url(conversation.id, str(f["picture"])) if f.get("picture") else None,
            width=f.get("width"),
            height=f.get("height"),
        )
        for f in message.files or []
    ]


def message_out(
    conversation: Conversation, message: ConversationMessage, user: User, staff: bool
) -> MessageOut:
    hidden = message.hidden_at is not None
    shown = staff or not hidden
    assert message.sent_at is not None
    return MessageOut(
        id=message.id,
        at=message.sent_at,
        character_id=message.character_id,
        character_name=message.character_name,
        by_horatio=message.author_id is None,
        mine=message.author_id == user.id,
        text=message.text if shown else "",
        files=files_out(conversation, message) if shown else [],
        hidden=hidden,
    )


def draft_out(conversation: Conversation, draft: ConversationMessage | None) -> DraftOut | None:
    if draft is None:
        return None
    return DraftOut(
        character_id=draft.character_id,
        text=draft.text,
        files=files_out(conversation, draft),
    )


def held_here(conversation: Conversation) -> Conversation:
    if not conversations.in_horatio(conversation):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "It is held on Discord.")
    return conversation


def readable(db: Session, user: User, conversation_id: uuid.UUID) -> Conversation:
    """The conversation held in Horatio, or 404 unless `user` may read its messages."""
    conversation = held_here(seen_conversation(db, user, conversation_id))
    if not conversation_messages.may_read(db, user, conversation):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such conversation.")
    return conversation


def writable(db: Session, user: User, conversation_id: uuid.UUID) -> Conversation:
    """The conversation held in Horatio, locked to write in it."""
    return held_here(locked_conversation(db, user, conversation_id))


def messages_out(
    db: Session, user: User, conversation: Conversation, shown: int
) -> ConversationMessagesOut:
    staff = conversation_messages.hiding(db, user, conversation)
    found, earlier = conversation_messages.sent(db, conversation, shown)
    mine = conversation_messages.writers(db, user, conversation)
    why_not = conversation_messages.why_not_write(conversation)
    if why_not is None and not mine:
        why_not = "You read it as the troupe's staff: only its characters' players write in it."
    return ConversationMessagesOut(
        messages=[message_out(conversation, m, user, staff) for m in found],
        earlier=earlier,
        draft=draft_out(conversation, conversation_messages.draft_of(db, user, conversation)),
        write_as=[WriteAsOut(id=c.id, name=c.name) for c in mine],
        why_not=why_not,
        can_hide=staff,
        pictures=storage() is not None,
        text_limit=conversation_messages.TEXT_LIMIT,
        most_pictures=conversation_messages.MOST_PICTURES,
    )


@router.get("/conversations/{conversation_id}/messages")
def read_messages(
    conversation_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
    shown: Annotated[
        int, Query(ge=1, le=conversation_messages.SHOWN_LIMIT)
    ] = conversation_messages.SHOWN,
) -> ConversationMessagesOut:
    """A conversation held in Horatio: its latest messages, and the viewer's draft, for
    the people in it and the troupe's staff. Reading it marks it read."""
    conversation = readable(db, user, conversation_id)
    if conversation_messages.read_now(db, user, conversation):
        db.commit()
    return messages_out(db, user, conversation, shown)


@router.put("/conversations/{conversation_id}/draft")
def save_draft(
    conversation_id: uuid.UUID, body: DraftIn, db: DbSession, user: CurrentUser
) -> DraftOut:
    """Write or change the viewer's message not sent yet, as one of their characters
    in it."""
    conversation = writable(db, user, conversation_id)
    draft = conversation_messages.save_draft(db, user, conversation, body.text, body.character_id)
    db.commit()
    found = draft_out(conversation, draft)
    assert found is not None
    return found


@router.delete("/conversations/{conversation_id}/draft", status_code=status.HTTP_204_NO_CONTENT)
def throw_away_draft(conversation_id: uuid.UUID, db: DbSession, user: CurrentUser) -> None:
    """Throw the viewer's message away, with its pictures, before it is sent."""
    conversation = writable(db, user, conversation_id)
    names = conversation_messages.throw_away(db, user, conversation)
    db.commit()
    conversation_messages.forget_pictures(db, conversation, names)


@router.post("/conversations/{conversation_id}/draft/pictures")
def attach_picture(
    conversation_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
    file: Annotated[UploadFile, File(description="JPEG, PNG, WebP or HEIC, up to 10 MB.")],
    character_id: Annotated[uuid.UUID | None, Form()] = None,
) -> DraftOut:
    """Attach a picture to the viewer's message not sent yet."""
    data = file.file.read(pictures.MAX_BYTES + 1)
    conversation, draft = conversation_messages.add_picture(
        db,
        user,
        lambda: writable(db, user, conversation_id),
        data,
        file.filename or "picture",
        character_id,
    )
    db.commit()
    found = draft_out(conversation, draft)
    assert found is not None
    return found


@router.delete("/conversations/{conversation_id}/draft/pictures/{name}")
def remove_picture(
    conversation_id: uuid.UUID, name: str, db: DbSession, user: CurrentUser
) -> DraftOut:
    """Take a picture off the viewer's message not sent yet."""
    conversation = writable(db, user, conversation_id)
    draft = conversation_messages.remove_picture(db, user, conversation, name)
    db.commit()
    found = draft_out(conversation, draft)
    assert found is not None
    conversation_messages.forget_pictures(db, conversation, [name])
    return found


@router.post("/conversations/{conversation_id}/draft/send")
def send_draft(
    conversation_id: uuid.UUID, body: DraftIn, db: DbSession, user: CurrentUser
) -> MessageOut:
    """Send the viewer's message, as it now reads: from then on it can't be changed or
    deleted. The others in it are told, once until they've read it."""
    conversation = writable(db, user, conversation_id)
    message = conversation_messages.send(db, user, conversation, body.text, body.character_id)
    db.commit()
    return message_out(conversation, message, user, staff=False)


@router.put("/conversations/{conversation_id}/messages/{message_id}/hidden")
def hide_message(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    body: HiddenIn,
    db: DbSession,
    user: CurrentUser,
) -> MessageOut:
    """Hide a message from the conversation's members, or show it again: the troupe's
    running staff. It shows to them as hidden."""
    conversation = readable(db, user, conversation_id)
    message = db.get(ConversationMessage, message_id, with_for_update=True)
    if message is None or message.conversation_id != conversation.id or message.sent_at is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such message.")
    conversation_messages.hide(db, user, conversation, message, body.hidden)
    db.commit()
    return message_out(conversation, message, user, staff=True)


@router.get(
    "/conversations/{conversation_id}/pictures/{name}",
    response_class=Response,
    responses={200: {"content": {"image/webp": {}}}},
)
def message_picture(
    conversation_id: uuid.UUID, name: str, db: DbSession, user: CurrentUser
) -> Response:
    """A picture in a conversation held in Horatio while it is open, for those who may
    read it (a draft's, for its writer only). Once it closes, its pictures are its
    history's."""

    def shown() -> Conversation:
        conversation = readable(db, user, conversation_id)
        if not conversation_messages.picture_shown(db, user, conversation, name):
            raise HTTPException(status.HTTP_404_NOT_FOUND, "No such picture.")
        return conversation

    store = storage()
    key = conversation_messages.picture_key(shown(), name)
    if store is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such picture.")
    try:
        with waiting(db):
            picture = read(store, key)
    except FileNotFoundError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such picture.") from None
    except StorageError as error:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, f"Horatio couldn't read the picture just now: {error}"
        ) from None
    # Asked again: it may have been hidden meanwhile.
    shown()
    return Response(
        picture,
        media_type="image/webp",
        headers={"Cache-Control": "private, max-age=604800, immutable"},
    )
