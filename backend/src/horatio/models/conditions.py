import uuid
from datetime import date, datetime

from sqlalchemy import CheckConstraint, Date, DateTime, ForeignKey
from sqlalchemy.orm import Mapped, mapped_column

from horatio.models.base import Record


class CharacterCondition(Record):
    """Something left on a character that outlasts the game (horatio.lasting_conditions):
    a power's effect, a derangement, an implanted command, or a flaw for a while. Set by
    running staff, with when it ends: after a number of games or months, whichever is
    longer (`clock`), on a day (`date`), or when staff end it (`staff`). A hidden one is
    seen by running staff only. Once over it stays, ended, as the character's history."""

    __tablename__ = "character_conditions"
    __table_args__ = (
        CheckConstraint("ends in ('clock', 'date', 'staff')", name="ends"),
        CheckConstraint("ended_how in ('clock', 'date', 'staff')", name="ended_how"),
    )

    character_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), index=True
    )
    # The troupe whose staff set it, whose log has it, and whose games and day count.
    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    name: Mapped[str]
    # What it does, in staff's words.
    effect: Mapped[str] = mapped_column(default="", server_default="")
    # Where it came from: a power, or words of staff's own; and who put it there.
    source: Mapped[str] = mapped_column(default="", server_default="")
    source_by: Mapped[str] = mapped_column(default="", server_default="")
    # The book's page, from a preset or typed.
    page: Mapped[str] = mapped_column(default="", server_default="")
    # The preset it was made from, if any (horatio.lasting_conditions.presets).
    preset: Mapped[str | None]
    # A flaw from the catalogue it gives for as long as it lasts: shown with the
    # character's flaws, costing and refunding no XP.
    flaw: Mapped[str | None]
    hidden: Mapped[bool] = mapped_column(default=False, server_default="false")
    # The day it began, on its troupe's clock.
    began_on: Mapped[date] = mapped_column(Date)
    ends: Mapped[str]
    games: Mapped[int | None]
    months: Mapped[int | None]
    ends_on: Mapped[date | None] = mapped_column(Date)
    added_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # Where staff set it from, if not the character's page.
    response_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("responses.id", ondelete="SET NULL")
    )
    scene_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("scenes.id", ondelete="SET NULL"))
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ended_how: Mapped[str | None]
    ended_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
