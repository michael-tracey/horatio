"""Domain editors (#1542): characters staff let edit a domain on the map, its feeding
territories or its border too, each grant ending when the character leaves play.

Revision ID: 0354
Revises: 0352
Create Date: 2026-12-21 20:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0354"
down_revision: str | None = "0352"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "domain_editors",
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
        sa.Column("domain_id", sa.Uuid(), nullable=False),
        sa.Column("character_id", sa.Uuid(), nullable=False),
        sa.Column("level", sa.String(), nullable=False),
        sa.Column("granted_by", sa.Uuid(), nullable=True),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ended_why", sa.String(), server_default="", nullable=False),
        sa.CheckConstraint("level in ('feeding', 'borders')", name=op.f("ck_domain_editors_level")),
        sa.ForeignKeyConstraint(
            ["domain_id"],
            ["map_areas.id"],
            name=op.f("fk_domain_editors_domain_id_map_areas"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["character_id"],
            ["characters.id"],
            name=op.f("fk_domain_editors_character_id_characters"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["granted_by"], ["users.id"], name=op.f("fk_domain_editors_granted_by_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_domain_editors")),
        sa.UniqueConstraint("domain_id", "character_id", name="uq_domain_editors"),
    )
    op.create_index(op.f("ix_domain_editors_domain_id"), "domain_editors", ["domain_id"])
    op.create_index(op.f("ix_domain_editors_character_id"), "domain_editors", ["character_id"])


def downgrade() -> None:
    op.drop_index(op.f("ix_domain_editors_character_id"), table_name="domain_editors")
    op.drop_index(op.f("ix_domain_editors_domain_id"), table_name="domain_editors")
    op.drop_table("domain_editors")
