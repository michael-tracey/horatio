"""Who works a troupe's boon ledger (horatio.boon_harpy), for the modules that read or
change it: the troupe and its keeper, a boon in it, and the characters and names each
keeper may put on a boon's sides."""

import uuid

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import and_, or_, select

from horatio import boon_harpy, boons, quick_npcs
from horatio.api.downtimes import staff_troupe
from horatio.api.influence_log import CharacterChoice
from horatio.auth.deps import DbSession
from horatio.boon_harpy import Keeper
from horatio.models import Boon, Character, Troupe, TroupeMembership, User
from horatio.permissions import TroupeAction

Text = Field(default="", max_length=boons.LONGEST_TEXT)


class BoonPartyIn(BaseModel):
    """One side of a boon: a character in the troupe, or a name only. Only the troupe's
    running staff write a name longer than boons.LONGEST_NAME (`side`)."""

    character_id: uuid.UUID | None = None
    name: str = Field(default="", max_length=boons.LONGEST_TEXT)


def ledger_troupe(
    db: DbSession, user: User, troupe_id: uuid.UUID, *needs: str
) -> tuple[Troupe, Keeper]:
    """The troupe, and who `user` works its ledger as (horatio.boon_harpy.keeper): its
    running staff, a Harpy as far as the troupe's setting lets them, or a Lesser Harpy
    as far as the Harpy let them (#689), for `need`, while it keeps a ledger. Switched
    off, there is nothing to see. Given several needs, any one of them will do; given
    none, seeing the ledger ("view")."""
    troupe = db.get(Troupe, troupe_id)
    keeper = None
    if troupe is not None:
        for need in needs or ("view",):
            keeper = boon_harpy.keeper(db, user, troupe, need)
            if keeper is not None:
                break
    if troupe is None or keeper is None:
        # Refused as staff's pages refuse anyone else.
        staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_BOONS)
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such troupe.")
    if not boons.tracked(troupe):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This troupe doesn't keep a boon ledger.")
    return troupe, keeper


def troupe_boon(db: DbSession, troupe: Troupe, boon_id: uuid.UUID) -> Boon:
    boon = db.get(Boon, boon_id)
    if boon is None or boon.troupe_id != troupe.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such boon.")
    return boon


def side(
    db: DbSession, troupe: Troupe, given: BoonPartyIn, which: str, keeper: Keeper | None = None
) -> boons.Party:
    """The side as named. A Harpy (#688) names only the characters they may pick
    (`harpy_choices`); anyone else by name. A name only is at most boons.LONGEST_NAME
    characters, or boons.LONGEST_TEXT for the troupe's running staff (#990): anyone
    else, a Harpy, a talon or a player reporting a boon (no `keeper`), the shorter."""
    if (
        keeper is not None
        and not keeper.staff
        and given.character_id is not None
        and given.character_id not in {c.id for c in harpy_choices(db, troupe)}
    ):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Name the {which} by name: staff link it to a character.",
        )
    longest = boons.LONGEST_TEXT if keeper is not None and keeper.staff else boons.LONGEST_NAME
    return boons.party(db, troupe, given.character_id, given.name, which, longest)


def no_staff_note(keeper: Keeper, note: str | None) -> None:
    """A boon's staff note is its storytellers' and assistant storytellers' alone."""
    if not keeper.staff and note:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Only the troupe's staff write a boon's staff note."
        )


def choices(db: DbSession, troupe: Troupe) -> list[CharacterChoice]:
    """The troupe's characters, at home or visiting, and its NPCs: retired ones too,
    as a boon outlives its parties' play."""
    members = select(TroupeMembership.character_id).where(
        TroupeMembership.troupe_id == troupe.id, TroupeMembership.left_at.is_(None)
    )
    found = db.scalars(
        select(Character)
        .where(
            or_(Character.id.in_(members), Character.owner_troupe_id == troupe.id),
            quick_npcs.listed(),
        )
        .order_by(Character.name)
    )
    return [CharacterChoice(id=c.id, name=c.name, kind=c.kind, in_troupe=True) for c in found]


def harpy_choices(db: DbSession, troupe: Troupe) -> list[CharacterChoice]:
    """The characters a Harpy (#688) may pick: the troupe's player characters, at home
    or visiting, retired ones too, and the NPCs its ledger already names. Any other NPC
    stays unknown to them: they name it by name, for staff to link."""
    named = (
        select(Boon.debtor_id)
        .where(Boon.troupe_id == troupe.id)
        .union(select(Boon.creditor_id).where(Boon.troupe_id == troupe.id))
    )
    members = select(TroupeMembership.character_id).where(
        TroupeMembership.troupe_id == troupe.id, TroupeMembership.left_at.is_(None)
    )
    found = db.scalars(
        select(Character)
        .where(
            or_(
                and_(Character.id.in_(members), Character.kind == "pc"),
                and_(Character.owner_troupe_id == troupe.id, Character.id.in_(named)),
            )
        )
        .order_by(Character.name)
    )
    return [CharacterChoice(id=c.id, name=c.name, kind=c.kind, in_troupe=True) for c in found]


def choices_for(db: DbSession, troupe: Troupe, keeper: Keeper) -> list[CharacterChoice]:
    return choices(db, troupe) if keeper.staff else harpy_choices(db, troupe)
