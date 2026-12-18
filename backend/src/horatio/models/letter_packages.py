import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey
from sqlalchemy.orm import Mapped, mapped_column

from horatio.models.base import Record


class LetterEnclosure(Record):
    """What a package encloses (#1497, horatio.letter_packages): an item its sender
    holds, or a letter it holds, sent with a letter (`letter_id`). It stays with its
    sender until the letter is delivered, then moves to the letter's recipient, once.

    Sent as a downtime action, it is made as staff decide the action's response
    (`response_id`): accepted, with the letter it goes in; refused, with none, and
    nothing moves.

    `state`: `waiting` with its letter, not yet delivered; `arrived` with the recipient;
    `stayed` with its sender, its letter refused, stopped, returned, lost or ended, or
    the action `refused`; `taken` by staff waylaying the courier, by a character
    (`to_character_id`) or by nobody named; or `gone`, no longer its sender's to send
    when the letter arrived (given away, discarded, burned)."""

    __tablename__ = "letter_enclosures"
    __table_args__ = (
        CheckConstraint("kind in ('item', 'letter')", name="kind"),
        CheckConstraint(
            "state in ('waiting', 'arrived', 'stayed', 'taken', 'gone', 'refused')", name="state"
        ),
        CheckConstraint("kind = 'item' or item_id is null", name="item"),
        CheckConstraint("kind = 'letter' or enclosed_letter_id is null", name="enclosed_letter"),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    # The letter it goes in; None for a downtime action refused.
    letter_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("letters.id", ondelete="CASCADE"), unique=True
    )
    # The downtime action's response it was decided from.
    response_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("responses.id", ondelete="SET NULL"), unique=True
    )
    kind: Mapped[str]
    from_character_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("characters.id", ondelete="SET NULL"), index=True
    )
    from_name: Mapped[str]
    item_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("equipment_items.id", ondelete="SET NULL"), index=True
    )
    enclosed_letter_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("letters.id", ondelete="SET NULL"), index=True
    )
    # The item's name, or the letter's subject as its sender read it, kept.
    name: Mapped[str]
    state: Mapped[str] = mapped_column(default="waiting", server_default="waiting")
    # When it stopped waiting, and the staff member who settled it (None for delivery).
    settled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    settled_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # Who has it now: the recipient it arrived with, or the character who took it.
    to_character_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("characters.id", ondelete="SET NULL")
    )
    to_name: Mapped[str | None]
