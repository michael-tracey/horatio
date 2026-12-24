"""News stories on the map (#1639): where a story happened, a point on one of its troupe's
maps, with the day it counts from and whether it fades there; and the troupe's own switch
for them, off, and how long they take to fade, three months.

Revision ID: 0361
Revises: 0360
Create Date: 2026-12-24 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0361"
down_revision: str | None = "0360"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "news_places",
        sa.Column("post_id", sa.Uuid(), nullable=False),
        sa.Column("map_id", sa.Uuid(), nullable=False),
        sa.Column("x", sa.Float(), nullable=False),
        sa.Column("y", sa.Float(), nullable=False),
        sa.Column("address", sa.String(), server_default="", nullable=False),
        sa.Column("counts_from", sa.Date(), nullable=True),
        sa.Column("fades", sa.Boolean(), server_default="true", nullable=False),
        sa.Column("fade_days", sa.Integer(), nullable=True),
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
            "fade_days is null or (fades and fade_days between 1 and 3650)",
            name=op.f("ck_news_places_fade"),
        ),
        sa.ForeignKeyConstraint(
            ["map_id"], ["maps.id"], name=op.f("fk_news_places_map_id_maps"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["post_id"], ["posts.id"], name=op.f("fk_news_places_post_id_posts"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_news_places")),
        sa.UniqueConstraint("post_id", name=op.f("uq_news_places_post_id")),
    )
    op.create_index(op.f("ix_news_places_map_id"), "news_places", ["map_id"])
    op.add_column(
        "troupes", sa.Column("map_news", sa.Boolean(), server_default="false", nullable=False)
    )
    op.add_column(
        "troupes", sa.Column("map_news_days", sa.Integer(), server_default="90", nullable=False)
    )
    op.create_check_constraint(
        op.f("ck_troupes_map_news_days"), "troupes", "map_news_days between 1 and 3650"
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_troupes_map_news_days"), "troupes", type_="check")
    op.drop_column("troupes", "map_news_days")
    op.drop_column("troupes", "map_news")
    op.drop_index(op.f("ix_news_places_map_id"), table_name="news_places")
    op.drop_table("news_places")
