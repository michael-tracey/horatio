import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from horatio.models.base import Record


class StockNpc(Record):
    """What a Stock NPC has in place of a sheet (MET: VTM pp. 489–490; see
    horatio.rules.stock): its NPC rating and specializations, and staff's notes.
    Its name, kind and picture are on its character. It may stand for a group of
    identical Stock NPCs (issue #1056), each with its own health and resource."""

    __tablename__ = "stock_npcs"
    __table_args__ = (
        CheckConstraint("rating >= 1", name="rating"),
        CheckConstraint("count >= 1", name="count"),
        CheckConstraint("size in ('alpha', 'beta', 'delta', 'omega')", name="size"),
    )

    character_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), unique=True
    )
    rating: Mapped[int]
    # Each {"type": "skill" or "power", "name"}: a skill, or a discipline, path or
    # numina its kind allows, as "Thaumaturgy: Lure of Flames" or "True Faith".
    specializations: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, default=list, server_default="[]"
    )
    notes: Mapped[str] = mapped_column(default="", server_default="")
    # How many members it stands for: 1 for a single Stock NPC.
    count: Mapped[int] = mapped_column(default=1, server_default="1")
    # In a group, the member who carries each item, by the item's id: {"<id>": 2}. An
    # item not here is carried by the group as a whole.
    item_members: Mapped[dict[str, int]] = mapped_column(JSONB, default=dict, server_default="{}")
    # A giant monster's size (Issue 1 p. 113; horatio.rules.stock.SIZES), which sets
    # how many Physical attacks it can take a round; None for a human's (#1382).
    size: Mapped[str | None]


class NpcClaim(Record):
    """A claim link for a sheeted NPC (horatio.npc_gifts): whoever opens it, and
    claims, is given the NPC as their own character. The link holds the token, the
    table its hash. At most one per NPC; used, cancelled or replaced, the row is
    deleted, and the audit log keeps what happened."""

    __tablename__ = "npc_claims"
    __table_args__ = (CheckConstraint("carried_xp >= 0", name="carried_xp"),)

    character_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), unique=True
    )
    token_hash: Mapped[str] = mapped_column(unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    # Unspent XP the player had banked elsewhere, given as its own entry on claiming.
    carried_xp: Mapped[int] = mapped_column(default=0, server_default="0")
    carried_reason: Mapped[str] = mapped_column(default="", server_default="")


class InCharacterMessage(Record):
    """A message staff posted as an NPC in the troupe's In-Character channel on Discord
    (horatio.in_character): who sent it, as which NPC, what it says and where it is.
    Deleting it deletes the row, and the audit log keeps what happened. Only the
    troupe's storytellers and assistant storytellers ever see who sent it."""

    __tablename__ = "in_character_messages"

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    character_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), index=True
    )
    sent_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    # The Discord channel it went to, and its message there.
    channel: Mapped[str]
    message_id: Mapped[str]
    body: Mapped[str]
    edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    edited_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class NpcAssignment(Record):
    """An NPC staff assigned to a narrator, or a player, to view and play
    (horatio.npc_assignments, #1341). It stays the troupe's NPC. The row goes when a
    storyteller takes it back, or the moment the person stops being what it was made
    for: a narrator in the troupe (`as_role` "narrator"), or a member of it ("player").
    Getting that back restores nothing. The audit log keeps what happened."""

    __tablename__ = "npc_assignments"
    __table_args__ = (
        UniqueConstraint("character_id", "user_id"),
        CheckConstraint("as_role in ('narrator', 'player')", name="as_role"),
    )

    # The troupe the NPC belongs to (Character.owner_troupe_id).
    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    character_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("characters.id", ondelete="CASCADE"))
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    # What the person was in the troupe when it was assigned: "narrator" or "player".
    as_role: Mapped[str]
    assigned_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
