import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey
from sqlalchemy.orm import Mapped, mapped_column

from horatio.models.base import Record


class GameRequest(Record):
    """A player asking the storytellers at a game (horatio.game_requests, #1371): for a
    scene, a rules question, a Contacts or Allies use, or something else. Staff claim
    it, the lead can hand it on, and it is closed with an answer or without one."""

    __tablename__ = "game_requests"
    __table_args__ = (
        CheckConstraint("kind in ('scene', 'rules', 'contacts', 'allies', 'other')", name="kind"),
        CheckConstraint(
            "status in ('waiting', 'claimed', 'answered', 'closed', 'withdrawn')", name="status"
        ),
        CheckConstraint("kind not in ('contacts', 'allies') or trait_key <> ''", name="trait"),
    )

    # The troupe running the game, which may not be the character's home.
    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    # The scheduled game the character was checked in to as it asked.
    game_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("scheduled_games.id", ondelete="CASCADE"), index=True
    )
    character_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("characters.id"), index=True)
    asked_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    kind: Mapped[str]
    # The player's line.
    text: Mapped[str] = mapped_column(default="", server_default="")
    # A Contacts or Allies ask: the Play View counter it spent a use of, and its name
    # as the sheet has it ("Contacts: Finance").
    trait_key: Mapped[str] = mapped_column(default="", server_default="")
    trait_label: Mapped[str] = mapped_column(default="", server_default="")
    # The Play View tap that spent the use, undone if the request is withdrawn before
    # anyone claims it; and whether it was.
    tap_id: Mapped[uuid.UUID | None]
    use_returned: Mapped[bool] = mapped_column(default=False, server_default="false")
    # waiting, claimed, answered, closed (with no answer) or withdrawn by its player.
    # One still waiting or claimed when its game ends reads as unanswered.
    status: Mapped[str] = mapped_column(default="waiting", server_default="waiting")
    claimed_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The lead who handed it to the member of staff claiming it, if it was handed on.
    handed_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    answer: Mapped[str] = mapped_column(default="", server_default="")
    closed_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
