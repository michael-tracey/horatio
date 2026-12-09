"""scene_fights and scene_fight_cards: a fight under way in a scene, its turn and round,
and each character's part in the round now (#1369).

Revision ID: 0304
Revises: 0303
Create Date: 2026-12-08 12:00:00.000000
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op

revision: str = "0304"
down_revision: str | None = "0303"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def stamps() -> list[sa.Column[Any]]:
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
    op.create_table(
        "scene_fights",
        sa.Column("scene_id", sa.Uuid(), nullable=False),
        sa.Column("turn", sa.Integer(), server_default="1", nullable=False),
        sa.Column("round", sa.Integer(), server_default="0", nullable=False),
        sa.Column("started_by_id", sa.Uuid(), nullable=True),
        *stamps(),
        sa.CheckConstraint("turn >= 1", name=op.f("ck_scene_fights_turn")),
        sa.CheckConstraint("round between 0 and 3", name=op.f("ck_scene_fights_round")),
        sa.ForeignKeyConstraint(
            ["scene_id"],
            ["scenes.id"],
            name=op.f("fk_scene_fights_scene_id_scenes"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["started_by_id"],
            ["characters.id"],
            name=op.f("fk_scene_fights_started_by_id_characters"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_scene_fights")),
        sa.UniqueConstraint("scene_id", name=op.f("uq_scene_fights_scene_id")),
    )
    op.create_table(
        "scene_fight_cards",
        sa.Column("fight_id", sa.Uuid(), nullable=False),
        sa.Column("character_id", sa.Uuid(), nullable=False),
        sa.Column("acted", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("holding", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("bonus", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("celerity_rounds", sa.Integer(), nullable=True),
        sa.Column("physical", sa.Integer(), server_default="0", nullable=False),
        sa.Column("mental", sa.Integer(), server_default="0", nullable=False),
        sa.Column("social", sa.Integer(), server_default="0", nullable=False),
        *stamps(),
        sa.CheckConstraint(
            "celerity_rounds between 0 and 3", name=op.f("ck_scene_fight_cards_celerity_rounds")
        ),
        sa.CheckConstraint(
            "physical >= 0 and mental >= 0 and social >= 0",
            name=op.f("ck_scene_fight_cards_attacked"),
        ),
        sa.ForeignKeyConstraint(
            ["fight_id"],
            ["scene_fights.id"],
            name=op.f("fk_scene_fight_cards_fight_id_scene_fights"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["character_id"],
            ["characters.id"],
            name=op.f("fk_scene_fight_cards_character_id_characters"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_scene_fight_cards")),
        sa.UniqueConstraint("fight_id", "character_id", name=op.f("uq_scene_fight_cards_fight_id")),
    )
    op.create_index(op.f("ix_scene_fight_cards_fight_id"), "scene_fight_cards", ["fight_id"])
    op.create_index(
        op.f("ix_scene_fight_cards_character_id"), "scene_fight_cards", ["character_id"]
    )


def downgrade() -> None:
    op.drop_table("scene_fight_cards")
    op.drop_table("scene_fights")
