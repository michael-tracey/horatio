"""Ending a conversation (#1507): any member ends one with a summary, which its history
keeps (conversation_closings.summary, with who ended it); when one was last ended, for
the troupe's wait after a conversation ends (conversations.ended_at, the summary held
there until its history is saved); the End the conversation button's message in each
channel (conversation_prompts kind 'end'), posted in those made already too.

Revision ID: 0340
Revises: 0339
Create Date: 2026-12-19 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0340"
down_revision: str | None = "0339"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("conversations", sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("conversations", sa.Column("summary", sa.Text(), nullable=True))
    op.drop_constraint(op.f("ck_conversations_closing_reason"), "conversations", type_="check")
    op.create_check_constraint(
        op.f("ck_conversations_closing_reason"),
        "conversations",
        "closing_reason in"
        " ('departed', 'archived', 'alone', 'duplicate', 'idle', 'by_hand', 'ended')",
    )
    op.add_column("conversation_closings", sa.Column("ended_by_id", sa.Uuid(), nullable=True))
    op.add_column("conversation_closings", sa.Column("summary", sa.Text(), nullable=True))
    op.create_foreign_key(
        op.f("fk_conversation_closings_ended_by_id_users"),
        "conversation_closings",
        "users",
        ["ended_by_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.drop_constraint(op.f("ck_conversation_prompts_kind"), "conversation_prompts", type_="check")
    op.create_check_constraint(
        op.f("ck_conversation_prompts_kind"),
        "conversation_prompts",
        "kind in ('closing', 'back', 'ask', 'merged', 'idle', 'history', 'end')",
    )
    # The channels made already get the button too, posted by the delivery worker.
    op.execute(
        "insert into conversation_prompts (conversation_id, kind, character_name, channel_id)"
        " select id, 'end', '', channel_id from conversations"
        " where state = 'made' and closing_at is null and channel_id is not null"
    )
    op.execute(
        "update conversations set due_at = coalesce(due_at, now())"
        " where state = 'made' and closing_at is null and channel_id is not null"
    )


def downgrade() -> None:
    op.execute("delete from conversation_prompts where kind = 'end'")
    op.drop_constraint(op.f("ck_conversation_prompts_kind"), "conversation_prompts", type_="check")
    op.create_check_constraint(
        op.f("ck_conversation_prompts_kind"),
        "conversation_prompts",
        "kind in ('closing', 'back', 'ask', 'merged', 'idle', 'history')",
    )
    op.drop_constraint(
        op.f("fk_conversation_closings_ended_by_id_users"),
        "conversation_closings",
        type_="foreignkey",
    )
    op.drop_column("conversation_closings", "summary")
    op.drop_column("conversation_closings", "ended_by_id")
    op.execute("update conversations set closing_reason = 'by_hand' where closing_reason = 'ended'")
    op.drop_constraint(op.f("ck_conversations_closing_reason"), "conversations", type_="check")
    op.create_check_constraint(
        op.f("ck_conversations_closing_reason"),
        "conversations",
        "closing_reason in ('departed', 'archived', 'alone', 'duplicate', 'idle', 'by_hand')",
    )
    op.drop_column("conversations", "summary")
    op.drop_column("conversations", "ended_at")
