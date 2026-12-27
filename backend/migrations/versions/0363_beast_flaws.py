"""The Beast traits a character's flaws give as a game's night begins (#1620), kept with the
game. A game over, or already begun, had none counted and stays as it was played; one not
begun yet counts them as it begins.

Revision ID: 0363
Revises: 0362
Create Date: 2026-12-26 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0363"
down_revision: str | None = "0362"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "play_games",
        sa.Column("beast_flaws", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )
    op.execute(
        """
        update play_games g
        set beast_flaws = '[]'::jsonb
        where g.ended_at is not null
            or g.upkeep is not null
            or exists (select 1 from play_events e where e.game_id = g.id)
        """
    )


def downgrade() -> None:
    op.drop_column("play_games", "beast_flaws")
