"""character_conditions: lasting conditions staff put on a character, with when each
ends: after games or months, on a day, or when staff end it (#1372).

Revision ID: 0302
Revises: 0301
Create Date: 2026-12-08 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0302"
down_revision: str | None = "0301"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "character_conditions",
        sa.Column("character_id", sa.Uuid(), nullable=False),
        sa.Column("troupe_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("effect", sa.String(), server_default="", nullable=False),
        sa.Column("source", sa.String(), server_default="", nullable=False),
        sa.Column("source_by", sa.String(), server_default="", nullable=False),
        sa.Column("page", sa.String(), server_default="", nullable=False),
        sa.Column("preset", sa.String(), nullable=True),
        sa.Column("flaw", sa.String(), nullable=True),
        sa.Column("hidden", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("began_on", sa.Date(), nullable=False),
        sa.Column("ends", sa.String(), nullable=False),
        sa.Column("games", sa.Integer(), nullable=True),
        sa.Column("months", sa.Integer(), nullable=True),
        sa.Column("ends_on", sa.Date(), nullable=True),
        sa.Column("added_by", sa.Uuid(), nullable=True),
        sa.Column("response_id", sa.Uuid(), nullable=True),
        sa.Column("scene_id", sa.Uuid(), nullable=True),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ended_how", sa.String(), nullable=True),
        sa.Column("ended_by", sa.Uuid(), nullable=True),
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
            "ends in ('clock', 'date', 'staff')", name=op.f("ck_character_conditions_ends")
        ),
        sa.CheckConstraint(
            "ended_how in ('clock', 'date', 'staff')",
            name=op.f("ck_character_conditions_ended_how"),
        ),
        sa.ForeignKeyConstraint(
            ["character_id"],
            ["characters.id"],
            name=op.f("fk_character_conditions_character_id_characters"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["troupe_id"], ["troupes.id"], name=op.f("fk_character_conditions_troupe_id_troupes")
        ),
        sa.ForeignKeyConstraint(
            ["added_by"], ["users.id"], name=op.f("fk_character_conditions_added_by_users")
        ),
        sa.ForeignKeyConstraint(
            ["ended_by"], ["users.id"], name=op.f("fk_character_conditions_ended_by_users")
        ),
        sa.ForeignKeyConstraint(
            ["response_id"],
            ["responses.id"],
            name=op.f("fk_character_conditions_response_id_responses"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["scene_id"],
            ["scenes.id"],
            name=op.f("fk_character_conditions_scene_id_scenes"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_character_conditions")),
    )
    op.create_index(
        op.f("ix_character_conditions_character_id"), "character_conditions", ["character_id"]
    )
    op.create_index(
        op.f("ix_character_conditions_troupe_id"), "character_conditions", ["troupe_id"]
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_character_conditions_troupe_id"), table_name="character_conditions")
    op.drop_index(op.f("ix_character_conditions_character_id"), table_name="character_conditions")
    op.drop_table("character_conditions")
