"""Notifications as Discord messages from Horatio's bot (#1484): what waits to go to
each person, and why Discord last refused one to them.

Revision ID: 0333
Revises: 0332
Create Date: 2026-12-17 04:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0333"
down_revision: str | None = "0332"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "discord_notices",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("topic", sa.String(), nullable=False),
        sa.Column("troupe", sa.String(), nullable=True),
        sa.Column("summary", sa.String(), nullable=False),
        sa.Column("link", sa.String(), nullable=False),
        sa.Column("content", sa.Text(), nullable=True),
        sa.Column(
            "due_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("attempts", sa.Integer(), server_default="0", nullable=False),
        sa.Column("held_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_discord_notices_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_discord_notices")),
    )
    op.create_index(op.f("ix_discord_notices_user_id"), "discord_notices", ["user_id"])
    op.create_index(op.f("ix_discord_notices_due_at"), "discord_notices", ["due_at"])
    op.add_column("users", sa.Column("discord_refused", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "discord_refused")
    op.drop_index(op.f("ix_discord_notices_due_at"), table_name="discord_notices")
    op.drop_index(op.f("ix_discord_notices_user_id"), table_name="discord_notices")
    op.drop_table("discord_notices")
