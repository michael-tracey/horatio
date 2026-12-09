"""quest_throws: each party member's test in a run of a quest's scenario, with its
consequence and what applying it did; quest_scenarios.overruled: why staff's result
differs from the half rule (#1378).

Revision ID: 0318
Revises: 0304
Create Date: 2026-12-09 14:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0318"
down_revision: str | None = "0304"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "quest_scenarios",
        sa.Column("overruled", sa.String(), server_default="", nullable=False),
    )
    op.create_table(
        "quest_throws",
        sa.Column("quest_id", sa.Uuid(), nullable=False),
        sa.Column("scenario_id", sa.Uuid(), nullable=False),
        sa.Column("attempt", sa.Integer(), nullable=False),
        sa.Column("character_id", sa.Uuid(), nullable=False),
        sa.Column("character_name", sa.String(), nullable=False),
        sa.Column("outcome", sa.String(), nullable=False),
        sa.Column("consequence", sa.String(), nullable=True),
        sa.Column("consequence_name", sa.String(), server_default="", nullable=False),
        sa.Column("detail", sa.String(), server_default="", nullable=False),
        sa.Column(
            "applied",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="{}",
            nullable=False,
        ),
        sa.Column("released_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("recorded_by", sa.Uuid(), nullable=False),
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
            "outcome in ('win', 'tie', 'loss')", name=op.f("ck_quest_throws_outcome")
        ),
        sa.ForeignKeyConstraint(
            ["quest_id"],
            ["quests.id"],
            name=op.f("fk_quest_throws_quest_id_quests"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["scenario_id"],
            ["quest_scenarios.id"],
            name=op.f("fk_quest_throws_scenario_id_quest_scenarios"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["character_id"],
            ["characters.id"],
            name=op.f("fk_quest_throws_character_id_characters"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["recorded_by"], ["users.id"], name=op.f("fk_quest_throws_recorded_by_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_quest_throws")),
        sa.UniqueConstraint(
            "scenario_id", "attempt", "character_id", name=op.f("uq_quest_throws_scenario_id")
        ),
    )
    op.create_index(op.f("ix_quest_throws_quest_id"), "quest_throws", ["quest_id"])
    op.create_index(op.f("ix_quest_throws_scenario_id"), "quest_throws", ["scenario_id"])
    op.create_index(op.f("ix_quest_throws_character_id"), "quest_throws", ["character_id"])


def downgrade() -> None:
    op.drop_table("quest_throws")
    op.drop_column("quest_scenarios", "overruled")
