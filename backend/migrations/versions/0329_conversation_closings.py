"""conversation_closings and conversation_exports: closed conversations' histories,
kept outside the database (#1466), and the troupe's .zip of them its staff ask for;
when a conversation was last written in, and when Horatio next tries to close it; and
closing an idle conversation, or one by hand.

Revision ID: 0329
Revises: 0328
Create Date: 2026-12-15 12:00:00.000000
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op

revision: str = "0329"
down_revision: str | None = "0328"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def record_columns() -> list[sa.Column[Any]]:
    return [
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
    ]


def upgrade() -> None:
    op.add_column(
        "conversations", sa.Column("last_active_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column(
        "conversations", sa.Column("closing_try_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.drop_constraint(op.f("ck_conversations_closing_reason"), "conversations", type_="check")
    op.create_check_constraint(
        op.f("ck_conversations_closing_reason"),
        "conversations",
        "closing_reason in ('departed', 'archived', 'alone', 'duplicate', 'idle', 'by_hand')",
    )
    op.drop_constraint(op.f("ck_conversation_prompts_kind"), "conversation_prompts", type_="check")
    op.create_check_constraint(
        op.f("ck_conversation_prompts_kind"),
        "conversation_prompts",
        "kind in ('closing', 'back', 'ask', 'merged', 'idle', 'history')",
    )
    op.create_table(
        "conversation_closings",
        sa.Column("conversation_id", sa.Uuid(), nullable=False),
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("channel_name", sa.String(), nullable=False),
        sa.Column("reason", sa.String(), nullable=True),
        sa.Column("path", sa.String(), nullable=False),
        sa.Column("first_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("messages", sa.Integer(), nullable=False),
        sa.Column("threads", sa.Integer(), nullable=False),
        sa.Column("pictures", sa.Integer(), nullable=False),
        sa.Column("parts", sa.Integer(), nullable=False),
        sa.Column("size", sa.BigInteger(), nullable=False),
        *record_columns(),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["conversations.id"],
            name=op.f("fk_conversation_closings_conversation_id_conversations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["troupe_id"], ["troupes.id"], name=op.f("fk_conversation_closings_troupe_id_troupes")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_conversation_closings")),
    )
    op.create_index(
        op.f("ix_conversation_closings_conversation_id"),
        "conversation_closings",
        ["conversation_id"],
    )
    op.create_index(
        op.f("ix_conversation_closings_troupe_id"), "conversation_closings", ["troupe_id"]
    )
    op.create_table(
        "conversation_exports",
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("asked_by_id", sa.Uuid(), nullable=False),
        sa.Column("state", sa.String(), nullable=False),
        sa.Column("path", sa.String(), nullable=True),
        sa.Column("size", sa.BigInteger(), nullable=True),
        sa.Column("note", sa.String(), nullable=True),
        sa.Column("ready_at", sa.DateTime(timezone=True), nullable=True),
        *record_columns(),
        sa.CheckConstraint(
            "state in ('queued', 'ready', 'failed')", name=op.f("ck_conversation_exports_state")
        ),
        sa.ForeignKeyConstraint(
            ["troupe_id"], ["troupes.id"], name=op.f("fk_conversation_exports_troupe_id_troupes")
        ),
        sa.ForeignKeyConstraint(
            ["asked_by_id"], ["users.id"], name=op.f("fk_conversation_exports_asked_by_id_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_conversation_exports")),
    )
    op.create_index(
        op.f("ix_conversation_exports_troupe_id"), "conversation_exports", ["troupe_id"]
    )


def downgrade() -> None:
    op.drop_table("conversation_exports")
    op.drop_table("conversation_closings")
    op.execute("delete from conversation_prompts where kind in ('idle', 'history')")
    op.drop_constraint(op.f("ck_conversation_prompts_kind"), "conversation_prompts", type_="check")
    op.create_check_constraint(
        op.f("ck_conversation_prompts_kind"),
        "conversation_prompts",
        "kind in ('closing', 'back', 'ask', 'merged')",
    )
    op.execute(
        "update conversations set closing_reason = null, closing_at = null"
        " where closing_reason in ('idle', 'by_hand')"
    )
    op.drop_constraint(op.f("ck_conversations_closing_reason"), "conversations", type_="check")
    op.create_check_constraint(
        op.f("ck_conversations_closing_reason"),
        "conversations",
        "closing_reason in ('departed', 'archived', 'alone', 'duplicate')",
    )
    op.drop_column("conversations", "closing_try_at")
    op.drop_column("conversations", "last_active_at")
