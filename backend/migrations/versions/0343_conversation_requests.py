"""Asking a busy character, holding a conversation, and leaving word (#1508): a request
that waits for its busy characters (conversations.state 'asking', and
`conversation_requests` with each busy character's answer in
`conversation_request_answers`, kept as the requests log, with the word its asker
left); a conversation on hold (conversations.held_at, held_by_id, held_as_id; on
Discord held_try_at while its history so far is to be saved, and saved_through, the
newest message saved); and what Horatio says in a channel as it goes on hold or comes
off it (conversation_prompts kinds 'held' and 'unheld').

Revision ID: 0343
Revises: 0342
Create Date: 2026-12-19 12:00:00.000000
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op

revision: str = "0343"
down_revision: str | None = "0342"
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
    op.drop_constraint(op.f("ck_conversations_state"), "conversations", type_="check")
    op.create_check_constraint(
        op.f("ck_conversations_state"),
        "conversations",
        "state in ('waiting', 'asking', 'queued', 'made', 'closed')",
    )
    op.add_column("conversations", sa.Column("held_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("conversations", sa.Column("held_by_id", sa.Uuid(), nullable=True))
    op.add_column("conversations", sa.Column("held_as_id", sa.Uuid(), nullable=True))
    op.add_column(
        "conversations", sa.Column("held_try_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column("conversations", sa.Column("saved_through", sa.String(), nullable=True))
    op.create_foreign_key(
        op.f("fk_conversations_held_by_id_users"), "conversations", "users", ["held_by_id"], ["id"]
    )
    op.create_foreign_key(
        op.f("fk_conversations_held_as_id_characters"),
        "conversations",
        "characters",
        ["held_as_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.drop_constraint(op.f("ck_conversation_prompts_kind"), "conversation_prompts", type_="check")
    op.create_check_constraint(
        op.f("ck_conversation_prompts_kind"),
        "conversation_prompts",
        "kind in ('closing', 'back', 'ask', 'merged', 'idle', 'history', 'end', 'held', 'unheld')",
    )

    op.create_table(
        "conversation_requests",
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("conversation_id", sa.Uuid(), nullable=True),
        sa.Column("title", sa.String(), nullable=False),
        sa.Column("names", sa.String(), nullable=False),
        sa.Column("asked_by_id", sa.Uuid(), nullable=False),
        sa.Column("asked_as_id", sa.Uuid(), nullable=True),
        sa.Column("asked_as_name", sa.String(), nullable=False),
        sa.Column("asked_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("lapses_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("state", sa.String(), server_default="waiting", nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("word", sa.Text(), nullable=True),
        sa.Column("word_at", sa.DateTime(timezone=True), nullable=True),
        *record_columns(),
        sa.CheckConstraint(
            "state in ('waiting', 'joined', 'turned_away', 'lapsed', 'withdrawn')",
            name=op.f("ck_conversation_requests_state"),
        ),
        sa.ForeignKeyConstraint(
            ["troupe_id"], ["troupes.id"], name=op.f("fk_conversation_requests_troupe_id_troupes")
        ),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["conversations.id"],
            name=op.f("fk_conversation_requests_conversation_id_conversations"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["asked_by_id"], ["users.id"], name=op.f("fk_conversation_requests_asked_by_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["asked_as_id"],
            ["characters.id"],
            name=op.f("fk_conversation_requests_asked_as_id_characters"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_conversation_requests")),
    )
    for column in ("troupe_id", "conversation_id", "asked_as_id", "lapses_at"):
        op.create_index(
            op.f(f"ix_conversation_requests_{column}"), "conversation_requests", [column]
        )

    op.create_table(
        "conversation_request_answers",
        sa.Column("request_id", sa.Uuid(), nullable=False),
        sa.Column("character_id", sa.Uuid(), nullable=True),
        sa.Column("character_name", sa.String(), nullable=False),
        sa.Column("answer", sa.String(), server_default="waiting", nullable=False),
        sa.Column("answered_by_id", sa.Uuid(), nullable=True),
        sa.Column("answered_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("kept_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("held_id", sa.Uuid(), nullable=True),
        *record_columns(),
        sa.CheckConstraint(
            "answer in ('waiting', 'joined', 'turned_away')",
            name=op.f("ck_conversation_request_answers_answer"),
        ),
        sa.ForeignKeyConstraint(
            ["request_id"],
            ["conversation_requests.id"],
            name=op.f("fk_conversation_request_answers_request_id_conversation_requests"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["character_id"],
            ["characters.id"],
            name=op.f("fk_conversation_request_answers_character_id_characters"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["answered_by_id"],
            ["users.id"],
            name=op.f("fk_conversation_request_answers_answered_by_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["held_id"],
            ["conversations.id"],
            name=op.f("fk_conversation_request_answers_held_id_conversations"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_conversation_request_answers")),
        sa.UniqueConstraint(
            "request_id",
            "character_id",
            name=op.f("uq_conversation_request_answers_request_id"),
        ),
    )
    for column in ("request_id", "character_id"):
        op.create_index(
            op.f(f"ix_conversation_request_answers_{column}"),
            "conversation_request_answers",
            [column],
        )


def downgrade() -> None:
    op.drop_table("conversation_request_answers")
    op.drop_table("conversation_requests")
    op.execute("delete from conversation_prompts where kind in ('held', 'unheld')")
    op.drop_constraint(op.f("ck_conversation_prompts_kind"), "conversation_prompts", type_="check")
    op.create_check_constraint(
        op.f("ck_conversation_prompts_kind"),
        "conversation_prompts",
        "kind in ('closing', 'back', 'ask', 'merged', 'idle', 'history', 'end')",
    )
    op.drop_constraint(
        op.f("fk_conversations_held_as_id_characters"), "conversations", type_="foreignkey"
    )
    op.drop_constraint(
        op.f("fk_conversations_held_by_id_users"), "conversations", type_="foreignkey"
    )
    for column in ("saved_through", "held_try_at", "held_as_id", "held_by_id", "held_at"):
        op.drop_column("conversations", column)
    # A request still asking was never opened: it goes, as a turned-away one would.
    op.execute("delete from conversations where state = 'asking' and made_at is null")
    op.execute("update conversations set state = 'closed' where state = 'asking'")
    op.drop_constraint(op.f("ck_conversations_state"), "conversations", type_="check")
    op.create_check_constraint(
        op.f("ck_conversations_state"),
        "conversations",
        "state in ('waiting', 'queued', 'made', 'closed')",
    )
