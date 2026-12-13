"""NPCs assigned to narrators and players to view and play (horatio.npc_assignments,
#1341): the troupe's storytellers assign and take them back, its running staff see who
holds each, and the person sees the NPCs they play."""

import uuid
from datetime import datetime

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from horatio import npc_assignments, pictures, social_age
from horatio.api.downtimes import staff_troupe
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import Character, NpcAssignment, User
from horatio.permissions import TroupeAction
from horatio.rules.npc_kinds import kind_name

router = APIRouter(tags=["npcs"])


class AssignablePerson(BaseModel):
    user_id: uuid.UUID
    handle: str
    display_name: str


class AssignablePeople(BaseModel):
    """Who an NPC of the troupe can be assigned to: its narrators, then its players,
    whom choosing asks to confirm."""

    narrators: list[AssignablePerson]
    players: list[AssignablePerson]


class AssignmentOut(BaseModel):
    id: uuid.UUID
    character_id: uuid.UUID
    character_name: str
    user_id: uuid.UUID
    handle: str
    display_name: str
    # What it was assigned to them as: "narrator" or "player".
    as_role: str
    assigned_by: str
    assigned_at: datetime


class AssignIn(BaseModel):
    character_id: uuid.UUID
    user_id: uuid.UUID


class TakeBackIn(BaseModel):
    # The assignments to take back, one or several at once.
    ids: list[uuid.UUID] = Field(min_length=1, max_length=500)


class AssignedNpcOut(BaseModel):
    """An NPC assigned to the caller, for "NPCs you play" on their Characters page."""

    character_id: uuid.UUID
    name: str
    picture: str | None
    clan: str | None
    npc_kind_name: str | None
    npc_form: str | None
    # The troupe it comes from.
    troupe_id: uuid.UUID
    troupe_name: str


def person_out(user: User) -> AssignablePerson:
    return AssignablePerson(user_id=user.id, handle=user.handle, display_name=user.display_name)


def assignments_out(db: DbSession, found: list[NpcAssignment]) -> list[AssignmentOut]:
    people = {
        u.id: u
        for u in db.scalars(
            select(User).where(
                User.id.in_({r.user_id for r in found} | {r.assigned_by_id for r in found})
            )
        )
    }
    names = {
        c_id: name
        for c_id, name in db.execute(
            select(Character.id, Character.name).where(
                Character.id.in_({r.character_id for r in found})
            )
        )
    }
    return [
        AssignmentOut(
            id=r.id,
            character_id=r.character_id,
            character_name=names[r.character_id],
            user_id=r.user_id,
            handle=people[r.user_id].handle,
            display_name=people[r.user_id].display_name,
            as_role=r.as_role,
            assigned_by=people[r.assigned_by_id].display_name,
            assigned_at=r.created_at,
        )
        for r in found
    ]


@router.get("/troupes/{troupe_id}/npc-assignments/people")
def assignable_people(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> AssignablePeople:
    """Who the troupe's NPCs can be assigned to: narrators first, then players."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.ASSIGN_NPCS)
    found = npc_assignments.assignable(db, troupe)
    return AssignablePeople(
        narrators=[person_out(u) for u in found.narrators],
        players=[person_out(u) for u in found.players],
    )


@router.get("/troupes/{troupe_id}/npc-assignments")
def list_assignments(
    troupe_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
    character_id: uuid.UUID | None = None,
) -> list[AssignmentOut]:
    """The troupe's NPCs assigned to someone, or one NPC's, oldest first: for its
    running staff."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.VIEW_MEMBER_CHARACTERS)
    return assignments_out(
        db, npc_assignments.rows(db, troupe_id=troupe.id, character_id=character_id)
    )


@router.post("/troupes/{troupe_id}/npc-assignments", status_code=status.HTTP_201_CREATED)
def assign(troupe_id: uuid.UUID, body: AssignIn, db: DbSession, user: CurrentUser) -> AssignmentOut:
    """Assign one of the troupe's NPCs, of any kind and form, to one of its narrators or
    players. The page warns before a player; the server takes either."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.ASSIGN_NPCS)
    npc = db.get(Character, body.character_id)
    if npc is None or npc.kind != "npc" or npc.owner_troupe_id != troupe.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such NPC in this troupe.")
    person = db.get(User, body.user_id)
    if person is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such person.")
    row = npc_assignments.assign(db, user, npc, person)
    out = assignments_out(db, [row])[0]
    db.commit()
    return out


@router.post(
    "/troupes/{troupe_id}/npc-assignments/take-back", status_code=status.HTTP_204_NO_CONTENT
)
def take_back(troupe_id: uuid.UUID, body: TakeBackIn, db: DbSession, user: CurrentUser) -> None:
    """Take back assignments, one or several at once: each logged, and each person
    told they can no longer see or play the NPC."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.ASSIGN_NPCS)
    npc_assignments.take_back(db, user, troupe, body.ids)
    db.commit()


@router.get("/npc-assignments/mine")
def my_npcs(db: DbSession, user: CurrentUser) -> list[AssignedNpcOut]:
    """The NPCs assigned to the caller that they still hold, each with the troupe it
    comes from: never among their own characters."""
    found = npc_assignments.held_by(db, user)
    standing = social_age.standings(db, [npc.id for npc, _ in found])
    return [
        AssignedNpcOut(
            character_id=npc.id,
            name=npc.name,
            picture=pictures.picture_url(npc.id, npc.picture_id),
            clan=standing[npc.id].clan,
            npc_kind_name=kind_name(npc.npc_kind, npc.npc_custom_kind),
            npc_form=npc.npc_form,
            troupe_id=troupe.id,
            troupe_name=troupe.name,
        )
        for npc, troupe in found
    ]
