"""troupes.at_game_requests and game_requests: players ask the storytellers at a game,
and staff claim, hand on and answer each request in turn (#1371). Off unless switched on.

Revision ID: 0311
Revises: 0307
Create Date: 2026-12-09 00:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0311"
down_revision: str | None = "0307"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "troupes",
        sa.Column("at_game_requests", sa.Boolean(), server_default="false", nullable=False),
    )
    op.create_table(
        "game_requests",
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("game_id", sa.Uuid(), nullable=False),
        sa.Column("character_id", sa.Uuid(), nullable=False),
        sa.Column("asked_by_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("text", sa.String(), server_default="", nullable=False),
        sa.Column("trait_key", sa.String(), server_default="", nullable=False),
        sa.Column("trait_label", sa.String(), server_default="", nullable=False),
        sa.Column("tap_id", sa.Uuid(), nullable=True),
        sa.Column("use_returned", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("status", sa.String(), server_default="waiting", nullable=False),
        sa.Column("claimed_by_id", sa.Uuid(), nullable=True),
        sa.Column("claimed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("handed_by_id", sa.Uuid(), nullable=True),
        sa.Column("answer", sa.String(), server_default="", nullable=False),
        sa.Column("closed_by_id", sa.Uuid(), nullable=True),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=True),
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
            "kind in ('scene', 'rules', 'contacts', 'allies', 'other')",
            name=op.f("ck_game_requests_kind"),
        ),
        sa.CheckConstraint(
            "status in ('waiting', 'claimed', 'answered', 'closed', 'withdrawn')",
            name=op.f("ck_game_requests_status"),
        ),
        sa.CheckConstraint(
            "kind not in ('contacts', 'allies') or trait_key <> ''",
            name=op.f("ck_game_requests_trait"),
        ),
        sa.ForeignKeyConstraint(
            ["troupe_id"], ["troupes.id"], name=op.f("fk_game_requests_troupe_id_troupes")
        ),
        sa.ForeignKeyConstraint(
            ["game_id"],
            ["scheduled_games.id"],
            name=op.f("fk_game_requests_game_id_scheduled_games"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["character_id"],
            ["characters.id"],
            name=op.f("fk_game_requests_character_id_characters"),
        ),
        sa.ForeignKeyConstraint(
            ["asked_by_id"], ["users.id"], name=op.f("fk_game_requests_asked_by_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["claimed_by_id"], ["users.id"], name=op.f("fk_game_requests_claimed_by_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["handed_by_id"], ["users.id"], name=op.f("fk_game_requests_handed_by_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["closed_by_id"], ["users.id"], name=op.f("fk_game_requests_closed_by_id_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_game_requests")),
    )
    op.create_index(op.f("ix_game_requests_troupe_id"), "game_requests", ["troupe_id"])
    op.create_index(op.f("ix_game_requests_game_id"), "game_requests", ["game_id"])
    op.create_index(op.f("ix_game_requests_character_id"), "game_requests", ["character_id"])


def downgrade() -> None:
    op.drop_index(op.f("ix_game_requests_character_id"), table_name="game_requests")
    op.drop_index(op.f("ix_game_requests_game_id"), table_name="game_requests")
    op.drop_index(op.f("ix_game_requests_troupe_id"), table_name="game_requests")
    op.drop_table("game_requests")
    op.drop_column("troupes", "at_game_requests")
