"""Who held each location and feeding territory, and each domain claim's border, through
time (#1638). The first period of each is what is recorded now, with its start unknown;
one nobody holds has none.

Revision ID: 0360
Revises: 0358
Create Date: 2026-12-24 09:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0360"
down_revision: str | None = "0358"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

THINGS = {"location": "locations", "territory": "feeding_territories", "area": "map_areas"}


def upgrade() -> None:
    op.create_table(
        "place_periods",
        *(sa.Column(f"{thing}_id", sa.Uuid(), nullable=True) for thing in THINGS),
        sa.Column("starts_on", sa.Date(), nullable=True),
        sa.Column("ends_on", sa.Date(), nullable=True),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column(
            "people",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="[]",
            nullable=False,
        ),
        sa.Column("clan", sa.String(), server_default="", nullable=False),
        sa.Column("points", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("recorded_at", sa.DateTime(timezone=True), nullable=True),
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
            "num_nonnulls(location_id, territory_id, area_id) = 1",
            name=op.f("ck_place_periods_of_one"),
        ),
        sa.CheckConstraint(
            "kind in ('people', 'clan', 'rack', 'border')", name=op.f("ck_place_periods_kind")
        ),
        sa.CheckConstraint(
            "(kind = 'border') = (area_id is not null)", name=op.f("ck_place_periods_border_area")
        ),
        sa.CheckConstraint(
            "(kind = 'border') = (points is not null)", name=op.f("ck_place_periods_border_points")
        ),
        sa.CheckConstraint("(kind = 'clan') = (clan <> '')", name=op.f("ck_place_periods_clan")),
        sa.CheckConstraint(
            "starts_on is null or ends_on is null or ends_on > starts_on",
            name=op.f("ck_place_periods_ends_after_start"),
        ),
        *(
            sa.ForeignKeyConstraint(
                [f"{thing}_id"],
                [f"{table}.id"],
                name=op.f(f"fk_place_periods_{thing}_id_{table}"),
                ondelete="CASCADE",
            )
            for thing, table in THINGS.items()
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_place_periods")),
    )
    for thing in THINGS:
        op.create_index(op.f(f"ix_place_periods_{thing}_id"), "place_periods", [f"{thing}_id"])
        op.create_index(
            f"uq_place_periods_open_{thing}",
            "place_periods",
            [f"{thing}_id"],
            unique=True,
            postgresql_where=sa.text("ends_on is null"),
        )
    op.execute(
        """
        insert into place_periods (location_id, kind, people)
        select l.id, 'people',
            jsonb_build_array(
                jsonb_build_object('id', c.id, 'name', coalesce(c.name, l.controller_name))
            ) || case when j.id is not null or l.joint_name <> '' then jsonb_build_array(
                jsonb_build_object('id', j.id, 'name', coalesce(j.name, l.joint_name))
            ) else '[]'::jsonb end
        from locations l
        left join characters c on c.id = l.controller_id
        left join characters j on j.id = l.joint_id
        where l.control in ('character', 'named')
        """
    )
    op.execute(
        """
        insert into place_periods (territory_id, kind, clan)
        select id, holder_kind, holder_clan from feeding_territories
        where archived_at is null and holder_kind in ('clan', 'rack')
        """
    )
    op.execute(
        """
        insert into place_periods (territory_id, kind, people)
        select id, 'people', jsonb_build_array(jsonb_build_object('id', null, 'name', held_by))
        from feeding_territories
        where archived_at is null and holder_kind = 'named' and held_by <> ''
        """
    )
    # Those with characters chosen and no words; one deleted since is left out.
    op.execute(
        """
        insert into place_periods (territory_id, kind, people)
        select t.id, 'people',
            jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) order by c.id)
        from feeding_territories t
        cross join lateral jsonb_array_elements_text(t.holder_ids) as held(id)
        join characters c on c.id = held.id::uuid
        where t.archived_at is null
            and (t.holder_kind = 'character' or (t.holder_kind = 'named' and t.held_by = ''))
        group by t.id
        """
    )
    op.execute(
        """
        insert into place_periods (area_id, kind, points)
        select id, 'border', points from map_areas where kind = 'claim'
        """
    )


def downgrade() -> None:
    op.drop_table("place_periods")
