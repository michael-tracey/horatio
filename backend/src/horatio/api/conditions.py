"""A character's lasting conditions (horatio.lasting_conditions): those on it now and
those that have ended, as the viewer may see them, and staff putting one on it or
ending one."""

import uuid
from datetime import date, datetime
from typing import Literal

from fastapi import HTTPException, status
from pydantic import BaseModel, Field

from horatio import lasting_conditions
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.lasting_conditions import Asked
from horatio.models import Character, CharacterCondition, User
from horatio.permissions import playable_character

router = APIRouter(prefix="/characters/{character_id}/conditions", tags=["conditions"])

Ends = Literal["clock", "date", "staff"]


class LastingConditionOut(BaseModel):
    id: uuid.UUID
    name: str
    # What it does, in staff's words.
    effect: str
    # Where it came from (a power, or words of staff's own), and who put it there.
    source: str
    source_by: str
    page: str
    # A flaw it gives for as long as it lasts, with the flaw's page.
    flaw: str | None
    flaw_page: str | None = None
    # Seen by running staff only.
    hidden: bool
    began_on: date
    ends: Ends
    games: int | None
    months: int | None
    ends_on: date | None
    # How long it lasts, as set: "2 games or 1 month, whichever is longer".
    lasts: str
    # Where it stands now: "Ends after 1 more game, and not before 8 January 2027".
    standing: str
    games_left: int | None = None
    not_before: date | None = None
    # Ended (by staff, its clock or its day), or due to end at the worker's next round.
    over: bool
    ended_at: datetime | None
    ended_how: Ends | None
    # For staff: who set it, and where from.
    added_by: str | None = None
    from_response: bool = False
    from_scene: bool = False


class ConditionPresetOut(BaseModel):
    key: str
    name: str
    source: str
    effect: str
    page: str
    ends: Ends
    games: int | None
    months: int | None
    hidden: bool
    flaw: str | None


class ConditionsOut(BaseModel):
    # Newest first: those on it now, then those ended.
    conditions: list[LastingConditionOut]
    # The viewer is running staff who can put one on it and end one, and sees the
    # hidden ones; with the book's presets and the flaws it could have for a while.
    can_manage: bool
    presets: list[ConditionPresetOut] = []
    flaws: list[str] = []


class ConditionIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    effect: str = Field(default="", max_length=2000)
    source: str = Field(default="", max_length=200)
    source_by: str = Field(default="", max_length=200)
    page: str = Field(default="", max_length=60)
    preset: str | None = Field(default=None, max_length=60)
    flaw: str | None = Field(default=None, max_length=200)
    hidden: bool = False
    ends: Ends = "staff"
    games: int | None = Field(default=None, ge=0, le=lasting_conditions.MOST_GAMES)
    months: int | None = Field(default=None, ge=0, le=lasting_conditions.MOST_MONTHS)
    ends_on: date | None = None
    # Set from a downtime response or a scene card, if so.
    response_id: uuid.UUID | None = None
    scene_id: uuid.UUID | None = None


def flaw_pages(db: DbSession, character: Character) -> dict[str, str | None]:
    return {
        t.name: t.page_reference
        for t in lasting_conditions.rules_for(db, character).rule_set.traits.values()
        if t.category == "flaws"
    }


def condition_out(
    db: DbSession,
    row: CharacterCondition,
    character: Character,
    *,
    staff: bool,
    pages: dict[str, str | None],
) -> LastingConditionOut:
    found = lasting_conditions.standing(db, row, character)
    added_by = db.get(User, row.added_by) if staff and row.added_by else None
    return LastingConditionOut(
        id=row.id,
        name=row.name,
        effect=row.effect,
        source=row.source,
        source_by=row.source_by,
        page=row.page,
        flaw=row.flaw,
        flaw_page=pages.get(row.flaw) if row.flaw else None,
        hidden=row.hidden,
        began_on=row.began_on,
        ends=row.ends,  # type: ignore[arg-type]
        games=row.games,
        months=row.months,
        ends_on=row.ends_on,
        lasts=lasting_conditions.lasts_text(row),
        standing=found.text,
        games_left=found.games_left,
        not_before=found.not_before,
        over=found.over,
        ended_at=row.ended_at,
        ended_how=row.ended_how,  # type: ignore[arg-type]
        added_by=added_by.display_name if added_by else None,
        from_response=staff and row.response_id is not None,
        from_scene=staff and row.scene_id is not None,
    )


def preset_out(p: lasting_conditions.Preset) -> ConditionPresetOut:
    return ConditionPresetOut(
        key=p.key,
        name=p.name,
        source=p.source,
        effect=p.effect,
        page=p.page,
        ends=p.ends,  # type: ignore[arg-type]
        games=p.games,
        months=p.months,
        hidden=p.hidden,
        flaw=p.flaw,
    )


def conditions_out(db: DbSession, user: User, character: Character) -> ConditionsOut:
    """As the viewer may see them: running staff all of them, anyone else those shown."""
    staff = lasting_conditions.staff_troupe(db, user, character) is not None
    pages = flaw_pages(db, character)
    rows = lasting_conditions.of_character(db, character, hidden=staff)
    out = [condition_out(db, r, character, staff=staff, pages=pages) for r in rows]
    out.sort(key=lambda c: c.over)
    return ConditionsOut(
        conditions=out,
        can_manage=staff,
        presets=[preset_out(p) for p in lasting_conditions.presets()] if staff else [],
        flaws=lasting_conditions.flaws(db, character) if staff else [],
    )


@router.get("")
def read_conditions(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> ConditionsOut:
    character = playable_character(db, user, character_id)
    return conditions_out(db, user, character)


@router.post("")
def add_condition(
    character_id: uuid.UUID, body: ConditionIn, db: DbSession, user: CurrentUser
) -> ConditionsOut:
    character = playable_character(db, user, character_id)
    troupe = lasting_conditions.staff_troupe(db, user, character)
    if troupe is None:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Only running staff put conditions on a character."
        )
    lasting_conditions.add(
        db,
        user,
        character,
        troupe,
        Asked(
            name=body.name,
            effect=body.effect,
            source=body.source,
            source_by=body.source_by,
            page=body.page,
            preset=body.preset,
            flaw=body.flaw,
            hidden=body.hidden,
            ends=body.ends,
            games=body.games,
            months=body.months,
            ends_on=body.ends_on,
            response_id=body.response_id,
            scene_id=body.scene_id,
        ),
    )
    db.commit()
    return conditions_out(db, user, character)


@router.post("/{condition_id}/end")
def end_condition(
    character_id: uuid.UUID, condition_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> ConditionsOut:
    character = playable_character(db, user, character_id)
    if lasting_conditions.staff_troupe(db, user, character) is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only running staff end a condition.")
    row = db.get(CharacterCondition, condition_id)
    if row is None or row.character_id != character.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such condition.")
    if row.ended_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, f"{row.name} has already ended.")
    lasting_conditions.end(db, user, row, character)
    db.commit()
    return conditions_out(db, user, character)
