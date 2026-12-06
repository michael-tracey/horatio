"""npc_assignments: an NPC a storyteller assigned to a narrator, or a player, to view and
play (#1341). It stays the troupe's NPC.

Revision ID: 0298
Revises: 0297
Create Date: 2026-12-06 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0298"
down_revision: str | None = "0297"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "npc_assignments",
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("character_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("as_role", sa.String(), nullable=False),
        sa.Column("assigned_by_id", sa.Uuid(), nullable=False),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "as_role in ('narrator', 'player')", name=op.f("ck_npc_assignments_as_role")
        ),
        sa.ForeignKeyConstraint(
            ["troupe_id"], ["troupes.id"], name=op.f("fk_npc_assignments_troupe_id_troupes")
        ),
        sa.ForeignKeyConstraint(
            ["character_id"],
            ["characters.id"],
            name=op.f("fk_npc_assignments_character_id_characters"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_npc_assignments_user_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["assigned_by_id"],
            ["users.id"],
            name=op.f("fk_npc_assignments_assigned_by_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_npc_assignments")),
        sa.UniqueConstraint(
            "character_id", "user_id", name=op.f("uq_npc_assignments_character_id")
        ),
    )
    op.create_index(op.f("ix_npc_assignments_troupe_id"), "npc_assignments", ["troupe_id"])
    op.create_index(op.f("ix_npc_assignments_user_id"), "npc_assignments", ["user_id"])


def downgrade() -> None:
    op.drop_index(op.f("ix_npc_assignments_user_id"), table_name="npc_assignments")
    op.drop_index(op.f("ix_npc_assignments_troupe_id"), table_name="npc_assignments")
    op.drop_table("npc_assignments")
