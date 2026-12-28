"""Closed conversations' histories (#1466, horatio.conversation_reading): read a part
at a time on a conversation's page, searched, printed or downloaded as Markdown, by
its members (those who left it too) and the troupe's staff; the troupe's .zip of every
one, for its staff; and closing, keeping open and reopening one by hand. Horatio hands
on each part and picture only after checking who asks: the bucket stays private."""

import unicodedata
import uuid
from collections.abc import Generator, Iterator
from datetime import datetime
from typing import Annotated, Any, Literal
from urllib.parse import quote

from fastapi import HTTPException, Query, status
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session
from starlette.background import BackgroundTask

from horatio import (
    conversation_closing,
    conversation_exports,
    conversation_reading,
    conversations,
    discord_servers,
)
from horatio.api.conversations import ConversationOut, conversation_out, staff_of
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.buckets import Storage, StorageError, read
from horatio.config import get_settings
from horatio.conversation_storage import NOT_SET_UP, storage
from horatio.db import waiting
from horatio.models import Conversation, ConversationClosing, ConversationExport, Troupe, User

router = APIRouter(tags=["conversations"])


class HistoryOut(BaseModel):
    """One closing of a conversation: its channel's history, kept when it closed."""

    id: uuid.UUID
    channel_name: str
    closed_at: datetime
    # Why it closed: departed, archived, alone, duplicate, idle or by_hand.
    reason: str | None
    first_at: datetime | None
    last_at: datetime | None
    messages: int
    threads: int
    pictures: int
    parts: int
    # Ended by a member (#1507): their summary of what happened, and who.
    summary: str | None = None
    ended_by: str | None = None


class ConversationHistoryOut(BaseModel):
    histories: list[HistoryOut]
    # For the troupe's running staff: closing it now, keeping it open when it is
    # marked to close, and reopening it once closed.
    can_close: bool
    can_keep_open: bool
    can_reopen: bool


class HistoryAuthorOut(BaseModel):
    # The Discord name, and the character it wrote as where Horatio knows it.
    name: str
    character: str | None
    bot: bool


class HistoryFileOut(BaseModel):
    name: str
    # A picture's address in Horatio, and its size; None for any other file.
    picture: str | None = None
    width: int | None = None
    height: int | None = None


class HistoryReactionOut(BaseModel):
    emoji: str
    count: int


class HistoryMessageOut(BaseModel):
    id: str
    at: datetime
    edited: datetime | None
    author: HistoryAuthorOut
    text: str
    pinned: bool
    reactions: list[HistoryReactionOut]
    files: list[HistoryFileOut]
    # The thread it is in, and its name; None in the channel itself.
    thread: str | None
    thread_name: str | None
    # Discord's message type: 0 and 19 (a reply) are what people write.
    type: int
    # Written in Horatio (#1510): its words are Markdown.
    markdown: bool = False
    # Hidden by the troupe's staff; to anyone else, with no words or files.
    hidden: bool = False


class HistoryPartOut(BaseModel):
    history_id: uuid.UUID
    part: int
    parts: int
    messages: list[HistoryMessageOut]


class HistoryHitOut(BaseModel):
    history_id: uuid.UUID
    part: int
    message: HistoryMessageOut


class ServerFullnessOut(BaseModel):
    guild_id: str
    name: str
    # Its channels, categories included, at the last daily check, and Discord's limit.
    channels: int
    limit: int
    at: datetime


class ClosedOut(BaseModel):
    id: uuid.UUID
    title: str
    closed_at: datetime | None
    reason: str | None
    histories: int
    messages: int


class ExportOut(BaseModel):
    id: uuid.UUID
    state: Literal["queued", "ready", "failed"]
    asked_at: datetime
    ready_at: datetime | None
    size: int | None
    note: str | None


class TroupeHistoriesOut(BaseModel):
    """For the troupe's running staff: how full each server is, the conversations
    closed, and the .zip of their histories. The conversations still open, the
    quietest first, are in its conversations' list (horatio.api.conversations)."""

    servers: list[ServerFullnessOut]
    closed: list[ClosedOut]
    # Every history together, in bytes; a large .zip is made by Horatio, not while
    # you wait.
    size: int
    large: bool
    exports: list[ExportOut]
    # Why histories can't be kept or read here, or None.
    unavailable: str | None


# --- one conversation's history ------------------------------------------------------------


def readable(db: Session, user: User, conversation_id: uuid.UUID) -> Conversation:
    """The conversation, or 404 when it isn't there or `user` may not read it."""
    conversation = db.get(Conversation, conversation_id)
    if conversation is None or not conversation_reading.may_read(db, user, conversation):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such conversation.")
    return conversation


def staff_reads(db: Session, user: User, conversation: Conversation) -> bool:
    """The troupe's running staff, who see what they hid (#1510)."""
    return conversations.running(db, user, db.get_one(Troupe, conversation.troupe_id))


def kept(db: Session, conversation: Conversation, history_id: uuid.UUID) -> ConversationClosing:
    closing = db.get(ConversationClosing, history_id)
    if closing is None or closing.conversation_id != conversation.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such history.")
    return closing


def store_or_fail() -> Storage:
    found = storage()
    if found is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, NOT_SET_UP)
    return found


def unreadable(error: Exception) -> HTTPException:
    return HTTPException(
        status.HTTP_502_BAD_GATEWAY, f"Horatio couldn't read the history just now: {error}"
    )


def history_out(db: Session, closing: ConversationClosing) -> HistoryOut:
    ender = db.get(User, closing.ended_by_id) if closing.ended_by_id else None
    return HistoryOut(
        id=closing.id,
        channel_name=closing.channel_name,
        closed_at=closing.closed_at,
        reason=closing.reason,
        first_at=closing.first_at,
        last_at=closing.last_at,
        messages=closing.messages,
        threads=closing.threads,
        pictures=closing.pictures,
        parts=closing.parts,
        summary=closing.summary,
        ended_by=(ender.display_name if ender else "A member") if closing.summary else None,
    )


def picture_url(conversation_id: uuid.UUID, history_id: uuid.UUID, name: str) -> str:
    return f"/api/conversations/{conversation_id}/history/{history_id}/pictures/{name}"


def message_out(
    conversation_id: uuid.UUID,
    history_id: uuid.UUID,
    message: dict[str, Any],
    threads: dict[str, str],
    staff: bool = False,
) -> HistoryMessageOut:
    author = message.get("author") or {}
    thread = message.get("thread")
    message = conversation_reading.shown(message, staff)
    return HistoryMessageOut(
        id=str(message["id"]),
        at=datetime.fromisoformat(message["at"]),
        edited=datetime.fromisoformat(message["edited"]) if message.get("edited") else None,
        author=HistoryAuthorOut(
            name=str(author.get("name") or "Someone"),
            character=author.get("character"),
            bot=bool(author.get("bot")),
        ),
        text=str(message.get("text") or ""),
        pinned=bool(message.get("pinned")),
        reactions=[
            HistoryReactionOut(emoji=str(r.get("emoji")), count=int(r.get("count") or 0))
            for r in message.get("reactions") or []
        ],
        files=[
            HistoryFileOut(
                name=str(f.get("name") or "file"),
                picture=picture_url(conversation_id, history_id, f["picture"])
                if f.get("picture")
                else None,
                width=f.get("width"),
                height=f.get("height"),
            )
            for f in message.get("files") or []
        ],
        thread=str(thread) if thread else None,
        thread_name=threads.get(str(thread), "thread") if thread else None,
        type=int(message.get("type") or 0),
        markdown=bool(message.get("markdown")),
        hidden=bool(message.get("hidden")),
    )


@router.get("/conversations/{conversation_id}/history")
def conversation_history(
    conversation_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> ConversationHistoryOut:
    """A conversation's histories, one for each time it closed, in order; and what the
    troupe's staff can do to it by hand."""
    conversation = readable(db, user, conversation_id)
    troupe = db.get_one(Troupe, conversation.troupe_id)
    staff = conversations.running(db, user, troupe)
    return ConversationHistoryOut(
        histories=[
            history_out(db, c) for c in conversation_reading.closings_of(db, conversation.id)
        ],
        can_close=staff
        and conversation.state != conversations.CLOSED
        and not conversations.ended(conversation)
        and (
            conversation.closing_at is None
            or conversation.closing_reason != conversation_closing.BY_HAND
        ),
        can_keep_open=staff
        and conversation.state == conversations.MADE
        and conversation.closing_at is not None
        and not conversations.ended(conversation)
        and conversation.members_key is not None,
        can_reopen=staff
        and conversation.state == conversations.CLOSED
        and conversation.members_key is not None
        and len(conversations.members(db, conversation)) >= 2,
    )


@router.get("/conversations/{conversation_id}/history/{history_id}/parts/{part}")
def history_part(
    conversation_id: uuid.UUID,
    history_id: uuid.UUID,
    part: int,
    db: DbSession,
    user: CurrentUser,
) -> HistoryPartOut:
    """One part of a history: up to 1,000 messages, in reading order, each thread's
    after the message it started from."""
    conversation = readable(db, user, conversation_id)
    closing = kept(db, conversation, history_id)
    if not 1 <= part <= closing.parts:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such part.")
    store = store_or_fail()
    try:
        with waiting(db):
            manifest = conversation_reading.manifest(store, closing)
            found = conversation_reading.part(store, closing, part)
    except (StorageError, FileNotFoundError, ValueError) as error:
        raise unreadable(error) from None
    threads = conversation_reading.thread_names(manifest)
    # Asked again: they may not read it any more.
    conversation = readable(db, user, conversation_id)
    closing = kept(db, conversation, history_id)
    staff = staff_reads(db, user, conversation)
    return HistoryPartOut(
        history_id=closing.id,
        part=part,
        parts=closing.parts,
        messages=[message_out(conversation.id, closing.id, m, threads, staff) for m in found],
    )


@router.get(
    "/conversations/{conversation_id}/history/{history_id}/pictures/{name}",
    response_class=Response,
    responses={200: {"content": {"image/webp": {}}}},
)
def history_picture(
    conversation_id: uuid.UUID,
    history_id: uuid.UUID,
    name: str,
    db: DbSession,
    user: CurrentUser,
) -> Response:
    """One of a history's pictures, for those who may read it."""
    conversation = readable(db, user, conversation_id)
    closing = kept(db, conversation, history_id)
    key = conversation_reading.picture_key(closing, name)
    if key is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such picture.")
    store = store_or_fail()
    try:
        with waiting(db):
            picture = read(store, key)
    except FileNotFoundError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such picture.") from None
    except StorageError as error:
        raise unreadable(error) from None
    # Asked again: they may not read it any more.
    kept(db, readable(db, user, conversation_id), history_id)
    return Response(
        picture,
        media_type="image/webp",
        # Never changes; private, as only those who may read it can.
        headers={"Cache-Control": "private, max-age=604800, immutable"},
    )


Words = Annotated[str, Query(min_length=conversation_reading.SEARCH_LEAST, max_length=200)]


@router.get("/conversations/{conversation_id}/history/search")
def search_history(
    conversation_id: uuid.UUID, q: Words, db: DbSession, user: CurrentUser
) -> list[HistoryHitOut]:
    """The messages in a conversation's histories with every word searched for, in
    their words, their author's name or their files' names, oldest first: at most 50."""
    conversation = readable(db, user, conversation_id)
    store = store_or_fail()
    closings = conversation_reading.closings_of(db, conversation.id)
    staff = staff_reads(db, user, conversation)
    try:
        with waiting(db):
            found = conversation_reading.search(store, closings, q, staff)
            hits = [(c.id, n, m) for c, n, m in found]
            threads = {
                c.id: conversation_reading.thread_names(conversation_reading.manifest(store, c))
                for c in {c for c, _, _ in found}
            }
    except (StorageError, FileNotFoundError, ValueError) as error:
        raise unreadable(error) from None
    # Asked again: they may not read it any more, or not what its staff hid.
    conversation = readable(db, user, conversation_id)
    if staff and not staff_reads(db, user, conversation):
        staff = False
        hits = [h for h in hits if not h[2].get("hidden")]
    return [
        HistoryHitOut(
            history_id=history_id,
            part=n,
            message=message_out(conversation.id, history_id, m, threads[history_id], staff),
        )
        for history_id, n, m in hits
    ]


@router.get(
    "/conversations/{conversation_id}/history/markdown",
    response_class=StreamingResponse,
    responses={200: {"content": {"text/markdown": {"schema": {"type": "string"}}}}},
)
def history_markdown(
    conversation_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> StreamingResponse:
    """A conversation's histories as Markdown to download, its pictures linked to
    Horatio (where only those who may read it can open them)."""
    conversation = readable(db, user, conversation_id)
    troupe = db.get_one(Troupe, conversation.troupe_id)
    closings = conversation_reading.closings_of(db, conversation.id)
    if not closings:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "It has no history yet.")
    store = store_or_fail()
    site = get_settings().public_url.rstrip("/")
    staff = staff_reads(db, user, conversation)

    def chunks() -> Iterator[bytes]:
        for chunk in conversation_reading.markdown(
            store,
            troupe.name,
            closings,
            lambda c, name: f"{site}{picture_url(conversation.id, c.id, name)}",
            staff,
        ):
            yield chunk.encode()

    return StreamingResponse(
        chunks(),
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": attachment(f"{closings[-1].channel_name}.md")},
    )


def attachment(name: str) -> str:
    """A download's header for a file named `name`: a name held in Horatio (#1510) can
    have accents, which go as UTF-8 beside a plain one."""
    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().replace('"', "")
    if plain == name:
        return f'attachment; filename="{name}"'
    return f"attachment; filename=\"{plain}\"; filename*=UTF-8''{quote(name, safe='')}"


# --- by hand ----------------------------------------------------------------------------------


def staffed(db: Session, user: User, conversation_id: uuid.UUID) -> Conversation:
    conversation = db.get(
        Conversation, conversation_id, with_for_update=True, populate_existing=True
    )
    if conversation is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such conversation.")
    troupe = db.get_one(Troupe, conversation.troupe_id)
    if not conversations.running(db, user, troupe):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such conversation.")
    return conversation


@router.post("/conversations/{conversation_id}/close")
def close_conversation(
    conversation_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> ConversationOut:
    """Close a conversation now, the troupe's running staff: Horatio saves its history
    and deletes its channel shortly."""
    conversation = staffed(db, user, conversation_id)
    conversation_closing.close_by_hand(db, user, conversation)
    db.commit()
    return conversation_out(db, user, conversation)


@router.post("/conversations/{conversation_id}/keep-open")
def keep_conversation_open(
    conversation_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> ConversationOut:
    """Lift a mark to close, whatever it was for: the troupe's running staff."""
    conversation = staffed(db, user, conversation_id)
    conversation_closing.keep_by_hand(db, user, conversation)
    db.commit()
    return conversation_out(db, user, conversation)


@router.post("/conversations/{conversation_id}/reopen")
def reopen_conversation(
    conversation_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> ConversationOut:
    """Reopen a closed conversation in a new channel, which starts with a link to its
    history: the troupe's running staff."""
    conversation = staffed(db, user, conversation_id)
    conversation_closing.reopen_by_hand(db, user, conversation)
    db.commit()
    return conversation_out(db, user, conversation)


# --- the troupe's ----------------------------------------------------------------------------


def export_out(export: ConversationExport) -> ExportOut:
    return ExportOut(
        id=export.id,
        state=export.state,  # type: ignore[arg-type]  # one of the three
        asked_at=export.created_at,
        ready_at=export.ready_at,
        size=export.size,
        note=export.note,
    )


@router.get("/troupes/{troupe_id}/conversations/histories")
def troupe_histories(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> TroupeHistoriesOut:
    """For the troupe's running staff: how full each of its servers was at the last
    daily check, its conversations closed, and the .zip of their histories."""
    troupe = staff_of(db, user, troupe_id)
    parts = conversations.settings_for(db, troupe.id)
    row = conversations.connector(db, troupe.id)
    names = {s.guild_id: s.name for s in discord_servers.servers(row.settings if row else {})}
    servers = [
        ServerFullnessOut(
            guild_id=guild,
            name=names[guild],
            channels=int(f.get("channels") or 0),
            limit=int(f.get("limit") or 500),
            at=datetime.fromisoformat(f["at"]),
        )
        for guild, f in (parts.get("fullness") or {}).items()
        if guild in names and f.get("at")
    ]
    closed = conversation_exports.closed_in(db, troupe.id)
    histories = conversation_exports.histories(db, troupe.id)
    by_conversation: dict[uuid.UUID, list[ConversationClosing]] = {}
    for h in histories:
        by_conversation.setdefault(h.conversation_id, []).append(h)
    size = conversation_exports.size_of(histories)
    return TroupeHistoriesOut(
        servers=sorted(servers, key=lambda s: list(names).index(s.guild_id)),
        closed=[
            ClosedOut(
                id=c.id,
                title=conversations.title_of(db, c),
                closed_at=c.closed_at,
                reason=c.closing_reason,
                histories=len(by_conversation.get(c.id, [])),
                messages=sum(h.messages for h in by_conversation.get(c.id, [])),
            )
            for c in closed
        ],
        size=size,
        large=size > conversation_exports.LARGE,
        exports=[export_out(e) for e in conversation_exports.of_troupe(db, troupe.id, user)],
        unavailable=NOT_SET_UP if storage() is None else None,
    )


@router.get(
    "/troupes/{troupe_id}/conversations/histories/zip",
    response_class=FileResponse,
    responses={200: {"content": {"application/zip": {}}}},
)
def troupe_histories_zip(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> FileResponse:
    """Every closed conversation's history as a .zip, made while you wait, for the
    troupe's running staff: each as Markdown, with its pictures. A large one is made
    by Horatio instead (`POST …/histories/exports`)."""
    out = conversation_exports.make_now(db, user, lambda: staff_of(db, user, troupe_id))
    troupe = staff_of(db, user, troupe_id)
    db.commit()
    return FileResponse(
        out,
        media_type="application/zip",
        filename=conversation_exports.zip_name(troupe, conversations.now()),
        background=BackgroundTask(out.unlink, missing_ok=True),
    )


@router.post(
    "/troupes/{troupe_id}/conversations/histories/exports",
    status_code=status.HTTP_202_ACCEPTED,
)
def ask_for_troupe_histories(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> ExportOut:
    """Ask Horatio to make the .zip of every closed conversation's history, too large
    to make while you wait: it tells you through the bell when it's ready."""
    troupe = staff_of(db, user, troupe_id)
    made = conversation_exports.ask(db, user, troupe)
    db.commit()
    return export_out(made)


@router.get(
    "/troupes/{troupe_id}/conversations/histories/exports/{export_id}",
    response_class=StreamingResponse,
    responses={200: {"content": {"application/zip": {}}}},
)
def troupe_histories_export(
    troupe_id: uuid.UUID, export_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> StreamingResponse:
    """A .zip Horatio made, for the one who asked for it, while they're still the
    troupe's staff."""
    troupe = staff_of(db, user, troupe_id)
    export = db.get(ConversationExport, export_id)
    if (
        export is None
        or export.troupe_id != troupe.id
        or export.asked_by_id != user.id
        or export.state != conversation_exports.READY
        or not export.path
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such download.")
    store = store_or_fail()
    name = conversation_exports.zip_name(troupe, export.ready_at or export.created_at)
    path = export.path
    # Only opened here, then read as it is sent, after the turn is given back
    # (horatio.db.answered).
    try:
        with waiting(db):
            pieces = store.stream(path)
    except FileNotFoundError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such download.") from None
    except StorageError as error:
        raise unreadable(error) from None
    try:
        # Asked again: they may have left the staff meanwhile.
        staff_of(db, user, troupe_id)
    except HTTPException:
        # Read first, as only a generator that has begun closes its file.
        next(pieces, None)
        if isinstance(pieces, Generator):
            pieces.close()
        raise
    return StreamingResponse(
        pieces,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{name}"'},
    )
