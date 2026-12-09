"""downtime production (#1374): a troupe option, off unless switched on, whose downtime
form has a Produce action; the staff's word on each, kept on its response; and items
with uses left, the recipe that made them, and whose blood they are
(horatio.production)

Revision ID: 0306
Revises: 0301
Create Date: 2026-12-08 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0306"
down_revision: str | None = "0301"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "troupes",
        sa.Column("downtime_production", sa.Boolean(), server_default="false", nullable=False),
    )

    op.drop_constraint("kind", "questions", type_="check")
    op.create_check_constraint(
        "kind", "questions", "kind in ('action', 'custom', 'quest', 'produce')"
    )
    op.drop_constraint("action_has_kind", "questions", type_="check")
    op.create_check_constraint(
        "action_has_kind",
        "questions",
        "(kind in ('action', 'quest', 'produce')) = (action_kind is not null)",
    )

    op.add_column("responses", sa.Column("production", postgresql.JSONB(astext_type=sa.Text())))

    op.add_column("equipment_items", sa.Column("uses_left", sa.Integer(), nullable=True))
    op.add_column(
        "equipment_items",
        sa.Column("uses_unit", sa.String(), server_default="", nullable=False),
    )
    op.add_column("equipment_items", sa.Column("recipe", sa.String(), nullable=True))
    op.add_column(
        "equipment_items",
        sa.Column(
            "blood_of_id",
            sa.Uuid(),
            sa.ForeignKey(
                "characters.id",
                name=op.f("fk_equipment_items_blood_of_id_characters"),
                ondelete="SET NULL",
            ),
            nullable=True,
        ),
    )
    op.add_column(
        "equipment_items",
        sa.Column("blood_of_name", sa.String(), server_default="", nullable=False),
    )
    op.create_check_constraint(
        "uses_left", "equipment_items", "uses_left is null or uses_left >= 0"
    )
    op.create_check_constraint(
        "uses_unit", "equipment_items", "uses_unit in ('', 'use', 'dose', 'point', 'item')"
    )


def downgrade() -> None:
    op.drop_constraint("uses_unit", "equipment_items", type_="check")
    op.drop_constraint("uses_left", "equipment_items", type_="check")
    op.drop_column("equipment_items", "blood_of_name")
    op.drop_column("equipment_items", "blood_of_id")
    op.drop_column("equipment_items", "recipe")
    op.drop_column("equipment_items", "uses_unit")
    op.drop_column("equipment_items", "uses_left")
    op.drop_column("responses", "production")

    # A Produce action becomes a plain action of the kind it spent.
    op.execute("update questions set kind = 'action' where kind = 'produce'")
    op.drop_constraint("action_has_kind", "questions", type_="check")
    op.create_check_constraint(
        "action_has_kind", "questions", "(kind in ('action', 'quest')) = (action_kind is not null)"
    )
    op.drop_constraint("kind", "questions", type_="check")
    op.create_check_constraint("kind", "questions", "kind in ('action', 'custom', 'quest')")

    op.drop_column("troupes", "downtime_production")
