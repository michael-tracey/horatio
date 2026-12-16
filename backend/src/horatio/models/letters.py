import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from horatio.models.base import Record


class Letter(Record):
    """A letter from one character to one or more others of a troupe, written in
    Horatio (#1473, horatio.letters). Every letter is its own: a reply is a new letter
    that names the one it answers (`reply_to_id`), never a thread.

    `state` is where it stands: a `draft` its writer is still working on, `waiting`
    for a storyteller's approval, `refused` by one, `queued` to be delivered as the
    troupe's delivery setting says, `delivered`, `stopped` by staff before delivery
    (returned to the sender with their note), or `returned` because none of its
    recipients could have it. Staff can hold one not yet delivered (`held_at`), with a
    note to its sender, and release it later. A letter sent by a player character's
    player `counts` against the troupe's allowance; one refused, stopped or returned
    gives its letter back."""

    __tablename__ = "letters"
    __table_args__ = (
        CheckConstraint(
            "state in ('draft', 'waiting', 'refused', 'queued', 'delivered', 'stopped',"
            " 'returned')",
            name="state",
        ),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    # Who it is from: the character, with its name kept, so the letter still reads
    # properly once the character is deleted.
    sender_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("characters.id", ondelete="SET NULL"), index=True
    )
    sender_name: Mapped[str]
    # Who wrote it: the character's player, the person an NPC is assigned to, or staff
    # writing on the character's behalf (`on_behalf`).
    written_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    on_behalf: Mapped[bool] = mapped_column(default=False, server_default="false")
    subject: Mapped[str] = mapped_column(default="", server_default="")
    body: Mapped[str] = mapped_column(default="", server_default="")
    state: Mapped[str]
    # The letter it answers, which a reply quotes and links back to.
    reply_to_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("letters.id", ondelete="SET NULL"), index=True
    )
    # When it was sent (what the allowance counts by), when it was ready to go out
    # (sent, or approved), and when it went out.
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    queued_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    counts: Mapped[bool] = mapped_column(default=False, server_default="false")
    # The storyteller who approved it, where the troupe asks for approval.
    decided_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Held by staff before delivery, and by whom.
    held_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    held_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # What staff said to its sender: why it was refused, held or stopped.
    note: Mapped[str | None]
    # Refused, stopped or returned: when, and by whom (None for Horatio).
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ended_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class LetterRecipient(Record):
    """A character a letter is to. Its name is kept, as the sender's is. Delivered,
    and once its player (or those its NPC is assigned to) opened it, read; or returned
    to the sender unread, the character having met Final Death or retired before the
    letter went out."""

    __tablename__ = "letter_recipients"
    __table_args__ = (
        UniqueConstraint("letter_id", "character_id"),
        CheckConstraint("returned_why in ('final_death', 'retired')", name="returned_why"),
    )

    letter_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("letters.id", ondelete="CASCADE"), index=True
    )
    character_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("characters.id", ondelete="SET NULL"), index=True
    )
    character_name: Mapped[str]
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    returned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    returned_why: Mapped[str | None]


class LetterGrant(Record):
    """Extra letters a storyteller gave one character for one period of the troupe's
    allowance (the cycle or week that began at `period_start`), with a reason, as
    allowance adjustments give downtime actions."""

    __tablename__ = "letter_grants"

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    character_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), index=True
    )
    period_start: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    count: Mapped[int]
    reason: Mapped[str]
    granted_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
