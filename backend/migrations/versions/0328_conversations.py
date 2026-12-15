"""conversations, conversation_members and conversation_prompts: private Discord
channels between characters that players ask for (#1465), who is in each, and what
Horatio says in one once a character in it has died or retired.

Revision ID: 0328
Revises: 0327
Create Date: 2026-12-14 12:00:00.000000
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0328"
down_revision: str | None = "0327"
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


def jsonb(name: str) -> sa.Column[Any]:
    return sa.Column(
        name, postgresql.JSONB(astext_type=sa.Text()), server_default="{}", nullable=False
    )


def upgrade() -> None:
    op.create_table(
        "conversations",
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("members_key", sa.String(), nullable=True),
        sa.Column("state", sa.String(), nullable=False),
        sa.Column("chosen_name", sa.String(), nullable=True),
        sa.Column("asked_by_id", sa.Uuid(), nullable=False),
        sa.Column("asked_as_id", sa.Uuid(), nullable=True),
        sa.Column("asked_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("decided_by_id", sa.Uuid(), nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("guild_id", sa.String(), nullable=True),
        sa.Column("category_id", sa.String(), nullable=True),
        sa.Column("channel_id", sa.String(), nullable=True),
        sa.Column("channel_name", sa.String(), nullable=True),
        sa.Column("made_at", sa.DateTime(timezone=True), nullable=True),
        jsonb("given"),
        jsonb("waiting"),
        sa.Column("note", sa.String(), nullable=True),
        jsonb("problems"),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("closing_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("closing_reason", sa.String(), nullable=True),
        sa.Column("closing_by_id", sa.Uuid(), nullable=True),
        sa.Column("merged_into_id", sa.Uuid(), nullable=True),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=True),
        *record_columns(),
        sa.CheckConstraint(
            "state in ('waiting', 'queued', 'made', 'closed')", name=op.f("ck_conversations_state")
        ),
        sa.CheckConstraint(
            "closing_reason in ('departed', 'archived', 'alone', 'duplicate')",
            name=op.f("ck_conversations_closing_reason"),
        ),
        sa.ForeignKeyConstraint(
            ["troupe_id"], ["troupes.id"], name=op.f("fk_conversations_troupe_id_troupes")
        ),
        sa.ForeignKeyConstraint(
            ["asked_by_id"], ["users.id"], name=op.f("fk_conversations_asked_by_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["asked_as_id"],
            ["characters.id"],
            name=op.f("fk_conversations_asked_as_id_characters"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["decided_by_id"], ["users.id"], name=op.f("fk_conversations_decided_by_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["closing_by_id"], ["users.id"], name=op.f("fk_conversations_closing_by_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["merged_into_id"],
            ["conversations.id"],
            name=op.f("fk_conversations_merged_into_id_conversations"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_conversations")),
        sa.UniqueConstraint("members_key", name=op.f("uq_conversations_members_key")),
    )
    op.create_index(op.f("ix_conversations_troupe_id"), "conversations", ["troupe_id"])
    op.create_index(op.f("ix_conversations_due_at"), "conversations", ["due_at"])
    op.create_table(
        "conversation_members",
        sa.Column("conversation_id", sa.Uuid(), nullable=False),
        sa.Column("character_id", sa.Uuid(), nullable=True),
        sa.Column("character_name", sa.String(), nullable=False),
        sa.Column("added_by_id", sa.Uuid(), nullable=True),
        sa.Column("left_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("left_why", sa.String(), nullable=True),
        *record_columns(),
        sa.CheckConstraint(
            "left_why in ('taken_out', 'final_death', 'retired')",
            name=op.f("ck_conversation_members_left_why"),
        ),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["conversations.id"],
            name=op.f("fk_conversation_members_conversation_id_conversations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["character_id"],
            ["characters.id"],
            name=op.f("fk_conversation_members_character_id_characters"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["added_by_id"], ["users.id"], name=op.f("fk_conversation_members_added_by_id_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_conversation_members")),
        sa.UniqueConstraint(
            "conversation_id",
            "character_id",
            name=op.f("uq_conversation_members_conversation_id"),
        ),
    )
    op.create_index(
        op.f("ix_conversation_members_conversation_id"),
        "conversation_members",
        ["conversation_id"],
    )
    op.create_index(
        op.f("ix_conversation_members_character_id"), "conversation_members", ["character_id"]
    )
    op.create_table(
        "conversation_prompts",
        sa.Column("conversation_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("character_name", sa.String(), nullable=False),
        sa.Column("why", sa.String(), nullable=True),
        sa.Column("channel_id", sa.String(), nullable=True),
        sa.Column("message_id", sa.String(), nullable=True),
        sa.Column("choice", sa.String(), nullable=True),
        sa.Column("chosen_by_id", sa.Uuid(), nullable=True),
        sa.Column("chosen_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("stale", sa.Boolean(), server_default="false", nullable=False),
        *record_columns(),
        sa.CheckConstraint(
            "kind in ('closing', 'back', 'ask', 'merged')",
            name=op.f("ck_conversation_prompts_kind"),
        ),
        sa.CheckConstraint(
            "choice in ('archive', 'keep')", name=op.f("ck_conversation_prompts_choice")
        ),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["conversations.id"],
            name=op.f("fk_conversation_prompts_conversation_id_conversations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["chosen_by_id"], ["users.id"], name=op.f("fk_conversation_prompts_chosen_by_id_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_conversation_prompts")),
    )
    op.create_index(
        op.f("ix_conversation_prompts_conversation_id"),
        "conversation_prompts",
        ["conversation_id"],
    )


def downgrade() -> None:
    op.drop_table("conversation_prompts")
    op.drop_table("conversation_members")
    op.drop_table("conversations")
