"""A cycle's NPC influence tab: the troupe's NPCs' spends, entered many at once by
its storytellers and assistant storytellers (horatio.npc_influence, #1363)."""

import uuid

from pydantic import BaseModel, Field

from horatio import influence_log, npc_influence
from horatio.api.downtimes import staff_cycle
from horatio.api.influence_effects import InfluenceTargetIn, target_in
from horatio.api.influence_log import InfluenceEntryOut, entries_out
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.influence import InfluenceType
from horatio.npc_influence import DowntimeState
from horatio.permissions import TroupeAction

router = APIRouter(tags=["npc influence"])


class NpcTypeOut(BaseModel):
    type: InfluenceType
    rating: int
    # The NPC's own specialisations of the type.
    specializations: list[str]
    # Its actions of the type this cycle.
    actions: int
    # Actions of the type the log holds for it in this cycle, from any source.
    logged: int


class NpcInfluenceRowOut(BaseModel):
    character_id: uuid.UUID
    name: str
    types: list[NpcTypeOut]
    # The people it is assigned to: they spend its influence in its downtime, and it
    # takes no spends on this tab.
    assigned_to: list[str]
    # Where an assigned NPC's downtime stands in this cycle; None when not assigned.
    downtime: DowntimeState | None
    # Its spends entered on this tab for this cycle.
    entries: list[InfluenceEntryOut]
    # Its spends entered on this tab for the cycle before, for Copy last cycle.
    previous: list[InfluenceEntryOut]


class CycleRefOut(BaseModel):
    id: uuid.UUID
    name: str


class NpcInfluenceOut(BaseModel):
    # The troupe's cycle before this one, whose spends Copy last cycle offers.
    previous_cycle: CycleRefOut | None
    rows: list[NpcInfluenceRowOut]


class NpcSpendIn(BaseModel):
    character_id: uuid.UUID
    type: InfluenceType
    action_key: str = Field(min_length=1, max_length=100)
    specialization: str = Field(default="", max_length=200)
    purpose: str = Field(default="", max_length=1000)
    times: int = Field(default=1, ge=1, le=100)
    # What an Attack, Defend, Boost or Block is aimed at. Without one an Attack,
    # Boost or Block is saved needing details, and a Defend protects its own.
    target: InfluenceTargetIn | None = None


class NpcSpendsIn(BaseModel):
    spends: list[NpcSpendIn] = Field(min_length=1, max_length=500)


class NpcSpendsSavedOut(BaseModel):
    # Short ids of the entries made, and of those a repeat added to.
    made: list[str]
    added_to: list[str]
    # Spends past an NPC's actions, or above its rating: saved all the same.
    warnings: list[str]


@router.get("/cycles/{cycle_id}/npc-influence")
def read_npc_influence(cycle_id: uuid.UUID, db: DbSession, user: CurrentUser) -> NpcInfluenceOut:
    """The troupe's NPCs with influence, what each has and has spent in the cycle,
    and its spends entered here in this cycle and the one before."""
    cycle, troupe = staff_cycle(db, user, cycle_id, TroupeAction.MANAGE_INFLUENCE_LOG)
    rules = influence_log.troupe_rules(db, troupe.id)
    previous = npc_influence.previous_cycle(db, cycle)
    return NpcInfluenceOut(
        previous_cycle=CycleRefOut(id=previous.id, name=previous.name) if previous else None,
        rows=[
            NpcInfluenceRowOut(
                character_id=row.npc.id,
                name=row.npc.name,
                types=[
                    NpcTypeOut(
                        type=t,
                        rating=max(use.standing.rating, 0),
                        specializations=use.standing.held,
                        actions=use.actions,
                        logged=use.logged,
                    )
                    for t, use in row.types.items()
                ],
                assigned_to=row.assigned_to,
                downtime=row.downtime,
                entries=entries_out(db, rules, row.entries),
                previous=entries_out(db, rules, row.previous),
            )
            for row in npc_influence.rows(db, troupe, cycle)
        ],
    )


@router.post("/cycles/{cycle_id}/npc-influence")
def save_npc_influence(
    cycle_id: uuid.UUID, body: NpcSpendsIn, db: DbSession, user: CurrentUser
) -> NpcSpendsSavedOut:
    """Enter NPCs' spends in the influence log for the cycle: all of them, or none."""
    cycle, troupe = staff_cycle(db, user, cycle_id, TroupeAction.MANAGE_INFLUENCE_LOG)
    spends = [
        npc_influence.Spend(
            character_id=s.character_id,
            influence_type=s.type,
            action_key=s.action_key,
            specialization=s.specialization,
            purpose=s.purpose,
            times=s.times,
            target=target_in(db, troupe.id, s.target),
        )
        for s in body.spends
    ]
    saved = npc_influence.save(db, user, troupe, cycle, spends)
    db.commit()
    return NpcSpendsSavedOut(
        made=[influence_log.short_id(e) for e in saved.made],
        added_to=[influence_log.short_id(e) for e in saved.added_to],
        warnings=saved.warnings,
    )
