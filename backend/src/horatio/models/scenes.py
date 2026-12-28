import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from horatio.models.base import Record


class Scene(Record):
    """A named scene a troupe's running staff keep for a game: which of its
    characters are on one page of the Scene view, in order (issue #231). Any of
    them can open it and pin or unpin; its maker or the lead storyteller renames
    or removes it. Removing one never touches its characters or their play, but for
    the Quick NPCs that go with it (horatio.quick_npcs), which are retired."""

    __tablename__ = "scenes"
    __table_args__ = (CheckConstraint("char_length(name) between 1 and 80", name="name_length"),)

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    name: Mapped[str]
    # Staff's note on how its NPCs fight, at the top of its encounter sheet (#1692).
    tactics: Mapped[str] = mapped_column(default="", server_default="")
    created_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    # When someone last opened it or changed it.
    last_used_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class SceneCharacter(Record):
    """A character pinned to a scene, at its place on the page."""

    __tablename__ = "scene_characters"
    __table_args__ = (UniqueConstraint("scene_id", "character_id"),)

    scene_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("scenes.id", ondelete="CASCADE"), index=True
    )
    # A deleted character (an NPC its troupe deleted) leaves every scene.
    character_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), index=True
    )
    # From 0, left to right; a gap is harmless.
    position: Mapped[int]


class SceneFight(Record):
    """A fight under way in a scene (issue #1369; MET: VtM core pp. 276–282): the turn,
    and the round within it, 0 for the everyman round and 1 to 3 for the Celerity
    rounds after it. At most one a scene; ending the fight deletes it, and its cards
    with it. Rounds are counted, never timed."""

    __tablename__ = "scene_fights"
    __table_args__ = (
        CheckConstraint("turn >= 1", name="turn"),
        CheckConstraint("round between 0 and 3", name="round"),
    )

    scene_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("scenes.id", ondelete="CASCADE"), unique=True
    )
    turn: Mapped[int] = mapped_column(default=1, server_default="1")
    round: Mapped[int] = mapped_column(default=0, server_default="0")
    # Who started it, with a surprise action before the initiative order (core p. 278).
    started_by_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("characters.id", ondelete="SET NULL")
    )


class SceneFightCard(Record):
    """One character's part in the round now: whether it acted or holds both actions,
    the +5 initiative a hold gives the next round it has actions in, how often it has
    been attacked this round, and the Celerity rounds staff gave it in place of its
    sheet's. A character with no row has done nothing yet this round."""

    __tablename__ = "scene_fight_cards"
    __table_args__ = (
        UniqueConstraint("fight_id", "character_id"),
        CheckConstraint("celerity_rounds between 0 and 3", name="celerity_rounds"),
        CheckConstraint("physical >= 0 and mental >= 0 and social >= 0", name="attacked"),
    )

    fight_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("scene_fights.id", ondelete="CASCADE"), index=True
    )
    character_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), index=True
    )
    acted: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Gave up both actions this round (core p. 278).
    holding: Mapped[bool] = mapped_column(default=False, server_default="false")
    # +5 initiative, from a hold, for the next round it has actions in; not cumulative.
    bonus: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Staff's count of the Celerity rounds it acts in; None for the sheet's.
    celerity_rounds: Mapped[int | None]
    # Attacks at it this round, by kind (core p. 282).
    physical: Mapped[int] = mapped_column(default=0, server_default="0")
    mental: Mapped[int] = mapped_column(default=0, server_default="0")
    social: Mapped[int] = mapped_column(default=0, server_default="0")
