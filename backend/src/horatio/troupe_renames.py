"""Renaming a troupe (#1405).

Its lead storyteller renames it, and the custodian with custodian access on
(`TroupeAction.RENAME`); the caller checks who may. Two troupes may share a name, as two
cities may each run a "Court of Ashes": the dialog warns, nothing refuses.

The name it had is kept, with when, for good (`TroupeFormerName`): a search for the old
name still finds the troupe, on the Troupes page and in the directory, and its Overview
says "Formerly …" for `FORMERLY_DAYS`. Its staff and the custodian are told in the bell;
its players are not. Everything that shows the name asks the troupe, so it follows at
once; an abbreviation made from the name follows too, unless the lead keeps it by
setting it (horatio.troupe_abbreviations).
"""

import uuid
from collections import defaultdict
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, exists, func, select
from sqlalchemy.orm import Session

from horatio import audit, notifications
from horatio.models import Troupe, TroupeFormerName, TroupeStaff, User

# How long a troupe's Overview says what it was called before.
FORMERLY_DAYS = 90


def rename(db: Session, user: User, troupe: Troupe, name: str) -> None:
    """Give the troupe a new name, keeping the one it had. The same name again, as the
    profile's Name and description saves with every description, changes nothing."""
    name = name.strip()
    if not name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Give the troupe a name.")
    if name == troupe.name:
        return
    db.add(TroupeFormerName(troupe_id=troupe.id, name=troupe.name))
    former = troupe.name
    troupe.name = name
    audit.record(db, user, "troupe.renamed", troupe_id=troupe.id, name=name)
    staff = db.scalars(select(TroupeStaff.user_id).where(TroupeStaff.troupe_id == troupe.id))
    custodians = db.scalars(select(User.id).where(User.is_custodian))
    notifications.notify(
        db,
        [p for p in [troupe.lead_user_id, *staff, *custodians] if p != user.id],
        "troupe.renamed",
        f"{user.display_name} renamed {former} to {name}",
        # An archived troupe is closed to its staff.
        "/troupes" if troupe.archived_at else f"/troupes/{troupe.id}",
        troupe_id=troupe.id,
    )


def former_names(
    db: Session, troupe_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, list[tuple[str, datetime]]]:
    """Each troupe's former names, the latest first, with when it was renamed from each."""
    found: dict[uuid.UUID, list[tuple[str, datetime]]] = defaultdict(list)
    for row in db.execute(
        select(TroupeFormerName.troupe_id, TroupeFormerName.name, TroupeFormerName.renamed_at)
        .where(TroupeFormerName.troupe_id.in_(list(troupe_ids)))
        .order_by(TroupeFormerName.renamed_at.desc(), TroupeFormerName.id.desc())
    ):
        found[row.troupe_id].append((row.name, row.renamed_at))
    return found


def formerly(names: Sequence[tuple[str, datetime]]) -> str | None:
    """What the troupe's Overview says it was called before, from its former names, the
    latest first: the latest, for `FORMERLY_DAYS` after it was renamed from it."""
    if not names:
        return None
    name, renamed_at = names[0]
    return name if datetime.now(UTC) - renamed_at < timedelta(days=FORMERLY_DAYS) else None


def formerly_called(words: str) -> ColumnElement[bool]:
    """A troupe once called something holding `words`, in any case, as a condition on
    Troupe."""
    return exists().where(
        TroupeFormerName.troupe_id == Troupe.id,
        func.lower(TroupeFormerName.name).contains(words.lower(), autoescape=True),
    )
