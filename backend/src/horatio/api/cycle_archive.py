"""A downtime cycle's archive (#1430, horatio.cycle_archive): for its print view, and as
Markdown to download. For the troupe's storytellers and assistant storytellers, who
read every response in the cycle; never its narrators or players. Reading it changes
nothing about the cycle."""

import uuid
from datetime import UTC, datetime
from typing import Annotated

from fastapi import Query, Response
from pydantic import BaseModel, ConfigDict
from sqlalchemy.orm import Session

from horatio import audit, keywords, responses
from horatio import cycle_archive as archives
from horatio.api.boon_export import zone_of
from horatio.api.downtimes import staff_cycle
from horatio.api.responses import placed
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import DowntimeCycle, Troupe, User
from horatio.permissions import TroupeAction
from horatio.rules.model import TroupeRules
from horatio.rules.store import read_troupe_rules

router = APIRouter(tags=["downtimes"])

# Unanswered actions are in the archive unless staff untick them.
IncludeUnanswered = Annotated[bool, Query()]


class ArchiveActionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    question: str
    label: str
    answer: str
    # None while it waits for a response.
    response: str | None


class ArchiveCharacterOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    name: str
    npc: bool
    submitted: bool
    late: bool
    actions: list[ArchiveActionOut]
    # Unanswered actions left out of the archive.
    left_out: int


class CycleArchiveOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    troupe: str
    cycle: str
    status: str
    opened_at: datetime | None
    closes_at: datetime
    grace_ends_at: datetime
    closed_at: datetime | None
    exported_at: datetime
    include_unanswered: bool
    participants: int
    actions: int
    written: int
    waiting: int
    left_out: int
    characters: list[ArchiveCharacterOut]


def labels(db: Session, cycle: DowntimeCycle) -> dict[uuid.UUID, str]:
    """Each response's keyword, as the Responses tab names it."""
    keyword_map = keywords.by_key(keywords.troupe_keywords(db, cycle.troupe_id))
    rules: dict[str, TroupeRules] = {}
    found: dict[uuid.UUID, str] = {}
    for item in responses.work_items(db, cycle):
        splat = item.character.splat
        rules.setdefault(splat, read_troupe_rules(db, splat, cycle.troupe_id))
        found[item.response.id] = placed(rules[splat], item, keyword_map).label
    return found


def archive_of(
    db: Session, user: User, cycle_id: uuid.UUID, include_unanswered: bool
) -> tuple[archives.Archive, DowntimeCycle, Troupe]:
    """The cycle's archive, for its running staff only."""
    cycle, troupe = staff_cycle(db, user, cycle_id, TroupeAction.ASSIGN_RESPONSES)
    found = archives.build(
        db,
        cycle,
        troupe,
        include_unanswered=include_unanswered,
        labels=labels(db, cycle),
        now=datetime.now(UTC),
    )
    return found, cycle, troupe


def logged(
    db: Session, user: User, troupe: Troupe, archive: archives.Archive, format_name: str
) -> None:
    """The export in the troupe's log: which cycle, in what form, and what it left out."""
    audit.record(
        db,
        user,
        "downtime.exported",
        troupe_id=troupe.id,
        name=archive.cycle,
        format=format_name,
        left_out=archive.left_out,
        leaving=(
            f", leaving out {archives.plural(archive.left_out, 'unanswered action')}"
            if archive.left_out
            else ""
        ),
    )


@router.get("/cycles/{cycle_id}/archive")
def read_archive(
    cycle_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
    include_unanswered: IncludeUnanswered = True,
) -> CycleArchiveOut:
    """The cycle as staff answered it, for its print view: each participating
    character's submitted actions and questions with their responses, those still
    waiting marked as such (`response` empty), or left out and counted when
    `include_unanswered` is false."""
    found, _, _ = archive_of(db, user, cycle_id, include_unanswered)
    return CycleArchiveOut.model_validate(found)


@router.get(
    "/cycles/{cycle_id}/archive/markdown",
    response_class=Response,
    responses={200: {"content": {"text/markdown": {"schema": {"type": "string"}}}}},
)
def download_archive(
    cycle_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
    include_unanswered: IncludeUnanswered = True,
) -> Response:
    """The cycle's archive as a Markdown file, its dates on the clock of the person
    downloading it. The download goes in the troupe's log."""
    found, _, troupe = archive_of(db, user, cycle_id, include_unanswered)
    logged(db, user, troupe, found, "Markdown")
    db.commit()
    name = archives.file_name(found.troupe, found.cycle, "md")
    return Response(
        archives.markdown(found, zone_of(user)),
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{name}"'},
    )
