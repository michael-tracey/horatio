import uuid

from sqlalchemy import ForeignKey, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from horatio.models.base import Record


class StatBlockLine(Record):
    """A line of an NPC's stat block in staff's own words (horatio.stat_blocks, #1692),
    for good or for one scene's encounter sheet only. The page works each line out from
    the NPC, so `line` is its key there ("combat", "power:Potence/Might")."""

    __tablename__ = "stat_block_lines"
    __table_args__ = (
        UniqueConstraint("character_id", "scene_id", "line", postgresql_nulls_not_distinct=True),
    )

    character_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("characters.id", ondelete="CASCADE"))
    # The scene it is for; None for good, wherever the NPC's block is shown.
    scene_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("scenes.id", ondelete="CASCADE"), index=True
    )
    line: Mapped[str]
    label: Mapped[str] = mapped_column(default="", server_default="")
    # What it says; "" leaves the line off. On a power, staff's own note beside it.
    text: Mapped[str] = mapped_column(default="", server_default="")
    # On a power: also say what it does, from Horatio's summary.
    explained: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Horatio's line when it was changed, to say when Horatio's has changed since.
    replaced: Mapped[str] = mapped_column(default="", server_default="")
    changed_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
