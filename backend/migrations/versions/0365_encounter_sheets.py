"""A scene's tactics, for its encounter sheet, and staff's own words on NPCs' stat blocks
(#1692): each line changed, for good or for one scene, with Horatio's line it replaced.

Revision ID: 0365
Revises: 0363
Create Date: 2026-12-28 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0365"
down_revision: str | None = "0363"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("scenes", sa.Column("tactics", sa.String(), server_default="", nullable=False))
    op.create_table(
        "stat_block_lines",
        sa.Column("character_id", sa.Uuid(), nullable=False),
        sa.Column("scene_id", sa.Uuid(), nullable=True),
        sa.Column("line", sa.String(), nullable=False),
        sa.Column("label", sa.String(), server_default="", nullable=False),
        sa.Column("text", sa.String(), server_default="", nullable=False),
        sa.Column("explained", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("replaced", sa.String(), server_default="", nullable=False),
        sa.Column("changed_by_id", sa.Uuid(), nullable=False),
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
        sa.ForeignKeyConstraint(
            ["character_id"],
            ["characters.id"],
            name=op.f("fk_stat_block_lines_character_id_characters"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["scene_id"],
            ["scenes.id"],
            name=op.f("fk_stat_block_lines_scene_id_scenes"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["changed_by_id"], ["users.id"], name=op.f("fk_stat_block_lines_changed_by_id_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_stat_block_lines")),
        sa.UniqueConstraint(
            "character_id",
            "scene_id",
            "line",
            name=op.f("uq_stat_block_lines_character_id"),
            postgresql_nulls_not_distinct=True,
        ),
    )
    op.create_index(op.f("ix_stat_block_lines_scene_id"), "stat_block_lines", ["scene_id"])


def downgrade() -> None:
    op.drop_table("stat_block_lines")
    op.drop_column("scenes", "tactics")
