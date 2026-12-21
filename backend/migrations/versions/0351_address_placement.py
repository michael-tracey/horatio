"""Players' pins from their addresses (#1523): what looking a location's address up
last said (locations.address_lookup), so its form can say so while Horatio places its
pins on the troupe's real-world maps in the background.

Revision ID: 0351
Revises: 0349
Create Date: 2026-12-21 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0351"
down_revision: str | None = "0349"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

STATES = "'', 'waiting', 'found', 'not_found', 'outside', 'failed', 'busy'"


def upgrade() -> None:
    op.add_column(
        "locations",
        sa.Column("address_lookup", sa.String(), server_default="", nullable=False),
    )
    op.create_check_constraint(
        op.f("ck_locations_address_lookup"), "locations", f"address_lookup in ({STATES})"
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_locations_address_lookup"), "locations", type_="check")
    op.drop_column("locations", "address_lookup")
