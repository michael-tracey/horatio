"""Conversations held in Horatio (#1510): `conversations.place`, Discord or Horatio
(every conversation so far is on Discord); `conversation_messages`, the messages of one
held in Horatio until it closes, with each writer's draft; and `conversation_readers`,
when each person last read one and was last told of a new message in it.

Revision ID: 0342
Revises: 0341
Create Date: 2026-12-19 12:00:00.000000
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0342"
down_revision: str | None = "0341"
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
        "conversations",
        sa.Column("place", sa.String(), server_default="discord", nullable=False),
    )
    op.create_check_constraint(
        op.f("ck_conversations_place"), "conversations", "place in ('discord', 'horatio')"
    )

    op.create_table(
        "conversation_messages",
        sa.Column("conversation_id", sa.Uuid(), nullable=False),
        sa.Column("author_id", sa.Uuid(), nullable=True),
        sa.Column("character_id", sa.Uuid(), nullable=True),
        sa.Column("character_name", sa.String(), nullable=False),
        sa.Column("text", sa.String(), server_default="", nullable=False),
        sa.Column(
            "files", postgresql.JSONB(astext_type=sa.Text()), server_default="[]", nullable=False
        ),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("number", sa.BigInteger(), nullable=True),
        sa.Column("hidden_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("hidden_by_id", sa.Uuid(), nullable=True),
        *record_columns(),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["conversations.id"],
            name=op.f("fk_conversation_messages_conversation_id_conversations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["author_id"], ["users.id"], name=op.f("fk_conversation_messages_author_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["character_id"],
            ["characters.id"],
            name=op.f("fk_conversation_messages_character_id_characters"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["hidden_by_id"],
            ["users.id"],
            name=op.f("fk_conversation_messages_hidden_by_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_conversation_messages")),
    )
    op.create_index(
        op.f("ix_conversation_messages_conversation_id"),
        "conversation_messages",
        ["conversation_id"],
    )
    op.create_index(
        op.f("ix_conversation_messages_character_id"),
        "conversation_messages",
        ["character_id"],
    )
    # One draft for each writer in a conversation.
    op.create_index(
        "uq_conversation_messages_draft",
        "conversation_messages",
        ["conversation_id", "author_id"],
        unique=True,
        postgresql_where=sa.text("sent_at is null"),
    )

    op.create_table(
        "conversation_readers",
        sa.Column("conversation_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("told_at", sa.DateTime(timezone=True), nullable=True),
        *record_columns(),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["conversations.id"],
            name=op.f("fk_conversation_readers_conversation_id_conversations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_conversation_readers_user_id_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_conversation_readers")),
        sa.UniqueConstraint(
            "conversation_id", "user_id", name=op.f("uq_conversation_readers_conversation_id")
        ),
    )
    op.create_index(
        op.f("ix_conversation_readers_conversation_id"),
        "conversation_readers",
        ["conversation_id"],
    )


def downgrade() -> None:
    op.drop_table("conversation_readers")
    op.drop_table("conversation_messages")
    op.drop_constraint(op.f("ck_conversations_place"), "conversations", type_="check")
    op.drop_column("conversations", "place")
