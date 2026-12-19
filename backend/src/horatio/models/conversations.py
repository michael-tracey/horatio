import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from horatio.models.base import Record


class Conversation(Record):
    """A private conversation between characters of one troupe, that a player asked
    for (#1465, horatio.conversations): a channel on the troupe's Discord, or held in
    Horatio itself (`place`, #1510, horatio.conversation_messages). It is its exact set
    of characters: `members_key` is their ids, sorted and joined, and unique, written
    in the same transaction as the request, before Discord is asked for anything, so
    two requests at the same moment can't both make one. Asking again for a set that
    has one takes you to it, and one that was closed is reopened.

    `state` is where it stands: `waiting` for the troupe's storytellers to approve it,
    `asking` for its busy characters' players to join it (#1508,
    horatio.conversation_requests), `queued` for the delivery worker to make, `made` on
    Discord (or open in Horatio), or `closed`. A made one can be on hold (`held_at`,
    #1508): nobody writes in it until whoever held it takes it off hold. A
    conversation marked to close (`closing_at`, with `closing_reason`) stays made until
    Horatio closes it (#1466), which saves its history and deletes the channel; until
    then the mark can be lifted. One that no longer stands for a set of characters (left
    with one, or the same set as another, `merged_into_id`) has no key. One a member
    ended (#1507, horatio.conversation_ending) keeps their summary here until its
    history is saved, which takes it; `ended_at` stays, for the troupe's wait after a
    conversation ends."""

    __tablename__ = "conversations"
    __table_args__ = (
        CheckConstraint("state in ('waiting', 'asking', 'queued', 'made', 'closed')", name="state"),
        CheckConstraint("place in ('discord', 'horatio')", name="place"),
        CheckConstraint(
            "closing_reason in"
            " ('departed', 'archived', 'alone', 'duplicate', 'idle', 'by_hand', 'ended')",
            name="closing_reason",
        ),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    members_key: Mapped[str | None] = mapped_column(unique=True)
    state: Mapped[str]
    # Where it is held (#1510): a channel on the troupe's Discord, or in Horatio, whose
    # messages are rows of `conversation_messages` until it closes. Set when it is asked
    # for (or reopened), from the troupe's setting then: changing the setting moves no
    # conversation already open. A conversation in Horatio is made at once, never queued.
    place: Mapped[str] = mapped_column(default="discord", server_default="discord")
    # The name its asker chose, as a channel's name, which a conversation of three or
    # more characters needs. None: it is named for its two characters.
    chosen_name: Mapped[str | None]
    # Who asked for it last, as which of their characters (None when staff asked on
    # behalf of the characters), and when.
    asked_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    asked_as_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("characters.id", ondelete="SET NULL")
    )
    asked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # The storyteller who approved it, where the troupe asks for approval.
    decided_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Where it is on Discord: the server, the category and the channel, and the
    # channel's name as Horatio last set it.
    guild_id: Mapped[str | None]
    category_id: Mapped[str | None]
    channel_id: Mapped[str | None]
    channel_name: Mapped[str | None]
    made_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # What Horatio last set on the channel, so it changes only that: the name it
    # gave ("slug"), its topic, and the people ("people", Discord ids) and roles it
    # let in. An overwrite added by hand stays.
    given: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")
    # The people Horatio can't let in yet, by user id: not on the server ("absent"),
    # known only by a typed username a storyteller is to confirm ("confirm"), or with
    # no Discord account Horatio knows ("no_discord"); with since when.
    waiting: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")
    # What holds it up, in words its players and staff read.
    note: Mapped[str | None]
    # What the daily check found wrong with its channel, by kind, for staff.
    problems: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")
    # When the delivery worker next makes it, or brings it into step. None: nothing to do.
    due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    # Marked to close (#1466 closes it): when, why, and who chose to.
    closing_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    closing_reason: Mapped[str | None]
    closing_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # The conversation it is the same set of characters as, which its members are
    # pointed to.
    merged_into_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("conversations.id"))
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # When anyone last wrote in its channel or one of its threads, as the daily check
    # last found (#1466): what the idle rule goes by, and the staff's list is sorted by.
    last_active_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # When Horatio next tries to save its history and close it, once due: set while it
    # is saving, so no other worker starts too, and after a failure, to try again.
    closing_try_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # When a member last ended it (#1507), and their summary of what happened, until
    # its history is saved with it (`ConversationClosing.summary`).
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    summary: Mapped[str | None] = mapped_column(Text)
    # On hold (#1508, horatio.conversation_holding): when, who held it and as which of
    # their characters, whose limit of conversations on hold it counts against. Only
    # they take it off hold; any member can still end it.
    held_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    held_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    held_as_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("characters.id", ondelete="SET NULL")
    )
    # On Discord: when Horatio next saves its channel's history so far, held (set while
    # it is to, or tries again), and the newest message it has saved of this channel,
    # so closing saves only the rest.
    held_try_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    saved_through: Mapped[str | None]


class ConversationMember(Record):
    """A character in a conversation. One that left it (taken out, or gone from the
    story) keeps its row, with when and why, so a conversation still open lists it as
    "left"; added again, it is the same row. The character's name is kept, so the
    conversation still reads properly once a character is deleted."""

    __tablename__ = "conversation_members"
    __table_args__ = (
        UniqueConstraint("conversation_id", "character_id"),
        CheckConstraint("left_why in ('taken_out', 'final_death', 'retired')", name="left_why"),
    )

    conversation_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("conversations.id", ondelete="CASCADE"), index=True
    )
    character_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("characters.id", ondelete="SET NULL"), index=True
    )
    character_name: Mapped[str]
    added_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    left_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    left_why: Mapped[str | None]


class ConversationPrompt(Record):
    """What Horatio says in a conversation's channel once a character in it dies or
    retires (#1465), posted by the delivery worker (`message_id` once it is). Of one
    with two characters, that it is to close (`closing`), or, the character back, that
    it stays open (`back`). Of one with three or more, that the character has left,
    asking with two buttons, Archive this channel and Keep it going, which the
    conversation's page in Horatio offers too (`ask`); or, the characters left having
    another conversation, pointing to it (`merged`). Of one nobody has written in for a
    while, that it closes in a week unless someone does (`idle`, #1466); in a
    reopened one's new channel, where its earlier history is (`history`); and in every
    new channel, the End the conversation button (`end`, #1507); and that it went on hold,
    or came off it, and by whom (`held`, `unheld`, #1508). `choice` is
    what someone chose,
    and Undo takes an archive back while the channel is still there. A choice made in
    Horatio leaves the message `stale`, for the worker to edit to match."""

    __tablename__ = "conversation_prompts"
    __table_args__ = (
        CheckConstraint(
            "kind in ('closing', 'back', 'ask', 'merged', 'idle', 'history', 'end', 'held',"
            " 'unheld')",
            name="kind",
        ),
        CheckConstraint("choice in ('archive', 'keep')", name="choice"),
    )

    conversation_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("conversations.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str]
    # Who left or came back, and why they left: "final_death" or "retired".
    character_name: Mapped[str]
    why: Mapped[str | None]
    channel_id: Mapped[str | None]
    message_id: Mapped[str | None]
    choice: Mapped[str | None]
    chosen_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    chosen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    stale: Mapped[bool] = mapped_column(default=False, server_default="false")


class ConversationClosing(Record):
    """One closing of a conversation (#1466, horatio.conversation_history): its
    channel's history, saved before the channel was deleted. The history itself is
    kept outside the database (horatio.conversation_storage), under `path`: its
    messages in parts of 1,000, a manifest, and its pictures. Here are only where it is,
    its dates, its counts and its size, and, when a member ended it (#1507), who and
    their summary. A conversation closed, reopened and closed again has two, read in
    order."""

    __tablename__ = "conversation_closings"

    conversation_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("conversations.id", ondelete="CASCADE"), index=True
    )
    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    # The channel's name when it closed, and why it closed.
    channel_name: Mapped[str]
    reason: Mapped[str | None]
    # Where its files are: conversations/<troupe>/<conversation>/<closing>/.
    path: Mapped[str]
    # Its first and last messages' times (None with none), and when it closed.
    first_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    closed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    messages: Mapped[int]
    threads: Mapped[int]
    pictures: Mapped[int]
    parts: Mapped[int]
    # Every file of it together, in bytes.
    size: Mapped[int] = mapped_column(BigInteger)
    # Ended by a member (#1507): who, and their summary of what happened.
    ended_by_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    summary: Mapped[str | None] = mapped_column(Text)


class ConversationExport(Record):
    """Every closed conversation of a troupe, as a .zip its staff asked for (#1466),
    too large to make while they wait: the delivery worker makes it, keeps it where
    the histories are (`path`), and tells them through the bell. Deleted a week
    after it is ready."""

    __tablename__ = "conversation_exports"
    __table_args__ = (CheckConstraint("state in ('queued', 'ready', 'failed')", name="state"),)

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    asked_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    state: Mapped[str]
    path: Mapped[str | None]
    size: Mapped[int | None] = mapped_column(BigInteger)
    # Why it failed, in words.
    note: Mapped[str | None]
    ready_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ConversationMessage(Record):
    """A message in a conversation held in Horatio (#1510, horatio.conversation_messages),
    written as one of its characters by that character's player, or said by Horatio
    itself (no author: an idle warning, a character leaving). Short Markdown, and
    pictures kept where histories are (horatio.conversation_storage). Not sent yet
    (`sent_at` None), it is its writer's draft, which only they see and can still
    change or throw away: one each in a conversation. Once sent it is never changed or
    deleted, but staff can hide it. When the conversation closes, its messages are
    written into its history, as a Discord channel's are, and deleted from here."""

    __tablename__ = "conversation_messages"
    __table_args__ = (
        Index(
            "uq_conversation_messages_draft",
            "conversation_id",
            "author_id",
            unique=True,
            postgresql_where=text("sent_at is null"),
        ),
    )

    conversation_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("conversations.id", ondelete="CASCADE"), index=True
    )
    # Who wrote it, as which character (its name kept); no author: Horatio said it.
    author_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    character_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("characters.id", ondelete="SET NULL"), index=True
    )
    character_name: Mapped[str]
    text: Mapped[str] = mapped_column(default="", server_default="")
    # Its pictures: {"name", "picture" (its file), "width", "height"}.
    files: Mapped[list[Any]] = mapped_column(JSONB, default=list, server_default="[]")
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Its id in the history, made as a Discord message's is, from when it was sent,
    # so one history reader reads both places alike.
    number: Mapped[int | None] = mapped_column(BigInteger)
    hidden_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    hidden_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class ConversationReader(Record):
    """Someone let into a conversation held in Horatio (#1510): when they last read it,
    and when Horatio last told them of a new message in it. They are told once, and
    not again until they have read it."""

    __tablename__ = "conversation_readers"
    __table_args__ = (UniqueConstraint("conversation_id", "user_id"),)

    conversation_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("conversations.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    told_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ConversationRequest(Record):
    """A request for a conversation that waits for its busy characters (#1508,
    horatio.conversation_requests): one in as many open conversations as it may be, or
    waiting after one ended. Each busy character's player joins it, keeps it waiting or
    turns it away (`ConversationRequestAnswer`); it opens once each has joined. Kept
    after it ends, as each character's requests log: who asked whom, when, and what
    happened, with the word its asker left once it was turned away (never a letter)."""

    __tablename__ = "conversation_requests"
    __table_args__ = (
        CheckConstraint(
            "state in ('waiting', 'joined', 'turned_away', 'lapsed', 'withdrawn')", name="state"
        ),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    # The conversation it is for, while there is one: one never opened is deleted
    # once its request ends.
    conversation_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("conversations.id", ondelete="SET NULL"), index=True
    )
    # The conversation's name and characters when it was asked for.
    title: Mapped[str]
    names: Mapped[str]
    asked_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    asked_as_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("characters.id", ondelete="SET NULL"), index=True
    )
    asked_as_name: Mapped[str]
    # When it began to wait (once approved, where the troupe approves), and when it
    # lapses unless each has joined.
    asked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    lapses_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    # Waiting; joined by each; turned away by one; lapsed; or withdrawn by its asker
    # (or its conversation closed meanwhile).
    state: Mapped[str] = mapped_column(default="waiting", server_default="waiting")
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Word its asker left once it was turned away: a short message of the request's own.
    word: Mapped[str | None] = mapped_column(Text)
    word_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ConversationRequestAnswer(Record):
    """One busy character a request waits for, and what its player did with it: joined,
    turned it away, or nothing yet (`waiting`), and whether they chose to keep it
    waiting (`kept_at`). Joining may have put one of its conversations on hold
    (`held_id`). Its name is kept, for the log."""

    __tablename__ = "conversation_request_answers"
    __table_args__ = (
        UniqueConstraint("request_id", "character_id"),
        CheckConstraint("answer in ('waiting', 'joined', 'turned_away')", name="answer"),
    )

    request_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("conversation_requests.id", ondelete="CASCADE"), index=True
    )
    character_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("characters.id", ondelete="SET NULL"), index=True
    )
    character_name: Mapped[str]
    answer: Mapped[str] = mapped_column(default="waiting", server_default="waiting")
    answered_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    answered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    kept_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    held_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("conversations.id", ondelete="SET NULL")
    )
