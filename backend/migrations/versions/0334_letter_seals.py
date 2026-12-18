"""letters.seal: the seal pressed into a letter as it was sent (#1491), so a later change
to its sender's signet leaves it as it was. Letters already sent get the seal they show
today: under an alias, its initial; unsigned, a plain seal; otherwise the sender's
signet as it stands, or the default from the name it went under where the sender is
gone. Drafts get none.

Revision ID: 0334
Revises: 0333
Create Date: 2026-12-17 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0334"
down_revision: str | None = "0333"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# horatio.signets' defaults, as they were when this was written.
STYLE, WAX = "decorative", "red"


def initial_of(name: str) -> str | None:
    return next((ch.upper() for ch in name if ch.isalpha()), None)


def upgrade() -> None:
    op.add_column("letters", sa.Column("seal", postgresql.JSONB(), nullable=True))
    connection = op.get_bind()
    sent = connection.execute(
        sa.text(
            "select l.id, l.signature, l.alias, l.sender_name, c.name, c.signet"
            " from letters l left join characters c on c.id = l.sender_id"
            " where l.sent_at is not null"
        )
    )
    seals = sa.table("letters", sa.column("id", sa.Uuid()), sa.column("seal", postgresql.JSONB()))
    for letter_id, signature, alias, sender_name, name, signet in sent.all():
        if signature == "unsigned":
            seal = {"initial": None, "style": STYLE, "wax": WAX}
        elif signature == "alias":
            seal = {"initial": initial_of(alias or ""), "style": STYLE, "wax": WAX}
        elif name is None:
            seal = {"initial": initial_of(sender_name), "style": STYLE, "wax": WAX}
        else:
            chosen = signet or {}
            seal = {
                "initial": chosen.get("initial") or initial_of(name),
                "style": chosen.get("style") or STYLE,
                "wax": chosen.get("wax") or WAX,
            }
        connection.execute(seals.update().where(seals.c.id == letter_id).values(seal=seal))


def downgrade() -> None:
    op.drop_column("letters", "seal")
