"""The troupe's Boons settings (horatio.boons, horatio.boon_harpy), for its storytellers:
whether it keeps a ledger, whether that judges the ban on boons, how far its Harpy
reaches into it, and what its players see. Settings of one part of the ledger are with
that part (horatio.api.boon_reviews, boon_standings, boon_talons)."""

import uuid
from typing import Literal

from pydantic import BaseModel

from horatio import boon_harpy, boons
from horatio.api.downtimes import staff_troupe
from horatio.api.routing import APIRouter
from horatio.api.troupes import TroupeOut, troupe_out
from horatio.auth.deps import CurrentUser, DbSession
from horatio.permissions import TroupeAction

router = APIRouter(tags=["boons"])


class BoonLedgerIn(BaseModel):
    on: bool


@router.put("/troupes/{troupe_id}/boon-ledger")
def set_boon_ledger(
    troupe_id: uuid.UUID, body: BoonLedgerIn, db: DbSession, user: CurrentUser
) -> TroupeOut:
    """Whether the troupe keeps a boon ledger. Off hides it everywhere; what was
    registered is kept, and comes back when it is switched on again."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_HOUSE_RULES)
    boons.set_setting(db, user, troupe, body.on)
    db.commit()
    return troupe_out(db, user, troupe)


HarpyAccess = Literal["none", "submissions", "full"]


class BoonHarpyIn(BaseModel):
    # The Harpy's access to the ledger: none, the review queue, or the full ledger.
    access: HarpyAccess
    # Whether the Harpy with the full ledger also reads its standings and statistics
    # (#749); left out, unchanged.
    standings: bool | None = None
    # Whether the Harpy with the full ledger may export it (#987); left out, unchanged.
    export: bool | None = None


@router.put("/troupes/{troupe_id}/boon-harpy")
def set_boon_harpy(
    troupe_id: uuid.UUID, body: BoonHarpyIn, db: DbSession, user: CurrentUser
) -> TroupeOut:
    """How far the troupe's Harpy reaches into its boon ledger (#688): not at all, the
    review queue and word of each boon players report, or the full ledger; and whether,
    with the full ledger, the Harpy also reads its standings and statistics (#749), and
    may export it (#987)."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_HOUSE_RULES)
    boon_harpy.set_access(db, user, troupe, body.access)
    if body.standings is not None:
        boon_harpy.set_standings(db, user, troupe, body.standings)
    if body.export is not None:
        boon_harpy.set_export(db, user, troupe, body.export)
    db.commit()
    return troupe_out(db, user, troupe)


@router.put("/troupes/{troupe_id}/boon-ban")
def set_boon_ban(
    troupe_id: uuid.UUID, body: BoonLedgerIn, db: DbSession, user: CurrentUser
) -> TroupeOut:
    """Whether the ledger judges the ban on no boons registered with the Harpy (p. 403):
    for a ledger that holds every boon. Off, staff mark that ban by hand."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_HOUSE_RULES)
    boons.set_judge_ban(db, user, troupe, body.on)
    db.commit()
    return troupe_out(db, user, troupe)


PlayersSee = Literal["intake", "owes", "owed"]


class BoonPlayersIn(BaseModel):
    # What players see in the Play View's Boons tab: the form only, also what their
    # characters owe, or also what they're owed.
    see: PlayersSee
    # A boon's creditor's player may mark it settled (only with "owed").
    settle: bool


@router.put("/troupes/{troupe_id}/boon-players")
def set_boon_players(
    troupe_id: uuid.UUID, body: BoonPlayersIn, db: DbSession, user: CurrentUser
) -> TroupeOut:
    """What the troupe's players see of its boon ledger in the Play View, and whether a
    boon's creditor's player may mark it settled there."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_HOUSE_RULES)
    boons.set_players(db, user, troupe, body.see, body.settle)
    db.commit()
    return troupe_out(db, user, troupe)
