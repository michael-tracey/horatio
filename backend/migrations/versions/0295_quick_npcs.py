"""characters.quick_npc and quick_scene_id: Quick NPCs, Stock NPCs staff make straight
from a scene and keep out of the troupe's lists of NPCs until they Keep one (#1299).

Revision ID: 0295
Revises: 0294
Create Date: 2026-12-05 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0295"
down_revision: str | None = "0294"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "characters",
        sa.Column("quick_npc", sa.Boolean(), server_default="false", nullable=False),
    )
    op.add_column("characters", sa.Column("quick_scene_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_characters_quick_scene_id_scenes"),
        "characters",
        "scenes",
        ["quick_scene_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(
        op.f("ix_characters_quick_scene_id"), "characters", ["quick_scene_id"], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_characters_quick_scene_id"), table_name="characters")
    op.drop_constraint(
        op.f("fk_characters_quick_scene_id_scenes"), "characters", type_="foreignkey"
    )
    op.drop_column("characters", "quick_scene_id")
    op.drop_column("characters", "quick_npc")
