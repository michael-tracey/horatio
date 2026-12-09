"""A scheduled game's venue (#1379): one of the troupe's locations, or a place named
in free text; an Elysium location's prohibitions; and what its Elysium qualities did
for each character there: Soothing's Beast trait taken off, and what staff gave at
the end of the game (Courteous, a dot of Fame, kept as a background change).

Revision ID: 0305
Revises: 0304
Create Date: 2026-12-08 22:40:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0305"
down_revision: str | None = "0304"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("scheduled_games", sa.Column("location_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_scheduled_games_location_id_locations"),
        "scheduled_games",
        "locations",
        ["location_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.add_column(
        "scheduled_games",
        sa.Column("venue_name", sa.String(), server_default="", nullable=False),
    )
    op.add_column(
        "locations", sa.Column("prohibitions", sa.String(), server_default="", nullable=False)
    )
    op.add_column("game_attendances", sa.Column("soothing_event_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_game_attendances_soothing_event_id_play_events"),
        "game_attendances",
        "play_events",
        ["soothing_event_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.add_column(
        "game_attendances",
        sa.Column(
            "venue_given",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="{}",
            nullable=False,
        ),
    )
    op.drop_constraint("source", "background_changes", type_="check")
    op.create_check_constraint(
        "source",
        "background_changes",
        "source in ('crafts', 'performance', 'overtaxed', 'lowered', 'elysium')",
    )


def downgrade() -> None:
    op.execute("delete from background_changes where source = 'elysium'")
    op.drop_constraint("source", "background_changes", type_="check")
    op.create_check_constraint(
        "source",
        "background_changes",
        "source in ('crafts', 'performance', 'overtaxed', 'lowered')",
    )
    op.drop_column("game_attendances", "venue_given")
    op.drop_constraint(
        op.f("fk_game_attendances_soothing_event_id_play_events"),
        "game_attendances",
        type_="foreignkey",
    )
    op.drop_column("game_attendances", "soothing_event_id")
    op.drop_column("locations", "prohibitions")
    op.drop_column("scheduled_games", "venue_name")
    op.drop_constraint(
        op.f("fk_scheduled_games_location_id_locations"), "scheduled_games", type_="foreignkey"
    )
    op.drop_column("scheduled_games", "location_id")
