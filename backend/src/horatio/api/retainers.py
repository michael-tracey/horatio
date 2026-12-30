"""A character's Retainers: the list under the background, with who may edit and link."""

import uuid
from datetime import date
from typing import Any

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import (
    identities,
    identity_investigations,
    npc_gifts,
    reference,
    responses,
    retainer_upkeep,
    retainers,
    sheets,
)
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import (
    Character,
    IdentityInvestigation,
    IdentityTest,
    Retainer,
    Troupe,
    User,
)
from horatio.permissions import sheet_character, visible_character
from horatio.rules import animal_benefits

router = APIRouter(prefix="/characters/{character_id}", tags=["retainers"])


class RetainerPower(BaseModel):
    level: int
    name: str
    note: str


class AnimalBenefitOut(BaseModel):
    """One benefit an animal Retainer can pick (Vol. II Issue 1 pp. 113–115, #1383)."""

    name: str
    points: int
    page: int
    summary: str


class RetainerBenefitOut(AnimalBenefitOut):
    # False once its dots fall below what its benefits cost, until the player
    # chooses which go: it does not count meanwhile.
    in_effect: bool = True


class RetainerBonus(BaseModel):
    """A pool an animal benefit raises (#1383): `pool` is its pool for most
    actions, with the specialty's +5 where it has one in `skill`, and the bonus."""

    benefit: str
    label: str
    bonus: int
    pool: int
    wild: bool = False


class FollowersOut(BaseModel):
    """Species Alpha's followers (Vol. II Issue 1 p. 115): `here` of `most`, the
    next one lost back on `next_on`, one a month."""

    most: int
    here: int
    next_on: date | None = None


class RetainerOut(BaseModel):
    # None for a Retainer bought on the sheet with nothing kept for it yet.
    id: uuid.UUID | None
    # The name, and the dots: for one bought on the sheet, its detail ("" for one
    # held without a name) and rating there.
    name: str
    dots: int
    bought: bool
    description: str
    # The merit that gave it; empty for the background's own.
    from_merit: str
    lost: str | None  # released | killed
    lost_on: date | None
    # The NPC it is linked to, for those who can see that NPC.
    npc_id: uuid.UUID | None
    npc_name: str | None
    # The linked NPC is archived (horatio.npc_archive).
    npc_archived: bool = False
    # What it is as an NPC (core p. 105): a ghoul or not, its specialties (skills,
    # each +5 to its pool) and a ghoul's discipline specialty, with the powers
    # that reaches, one for each dot.
    ghoul: bool = False
    # An animal (issue #854: Beast's Vigor's animal ghoul Retainers).
    animal: bool = False
    # An animal's benefits, in the order picked (#1383): what they cost in all, and
    # by how much that is over its dots (0 while they fit). The pools they raise, and
    # the followers Species Alpha gives, count only those in effect.
    benefits: list[RetainerBenefitOut] = []
    benefit_points: int = 0
    benefits_over: int = 0
    bonuses: list[RetainerBonus] = []
    followers: FollowersOut | None = None
    specialties: list[str] = []
    discipline: str = ""
    powers: list[RetainerPower] = []
    # Its test pool for most actions (dots x 2), its health levels (one a dot)
    # and potent Blood (a ghoul's 5), and what its taps on the Play View are kept under.
    pool: int = 0
    health: int = 0
    blood: int = 0
    tracker: str = ""
    # For one lost (p. 104): its dots are back not before `back_from` (two weeks a
    # dot), and not until `back_games` games (one a dot) have gone by; `back_on`
    # is the day they are, once the home troupe's schedule has those games.
    # `away` while they are out of reach.
    back_from: date | None = None
    back_games: int = 0
    back_on: date | None = None
    away: bool = False
    # Given by its merit's rules (horatio.rules.grants): its dots, `kind` ("Ghouled
    # animal") and being a ghoul are the merit's, with a note of how it is built,
    # the page, and what its discipline specialty can be beside a ghoul's.
    given: bool = False
    kind: str = ""
    note: str = ""
    page: str | None = None
    given_disciplines: list[str] = []
    # The troupe's house rules (horatio.retainer_upkeep): its upkeep ("1 Blood a
    # game"), None when it pays none; the day it went neglected, its upkeep unpaid;
    # XP its growth banked here while no NPC was linked; and the XP its NPC has to
    # spend, for those who can see that NPC, while growth is played.
    upkeep: str | None = None
    neglected_on: date | None = None
    banked_xp: int = 0
    npc_xp: int | None = None


class RetainersOut(BaseModel):
    # The Retainers background's dots, across every Retainer bought.
    rating: int
    retainers: list[RetainerOut]
    can_edit: bool
    can_link: bool
    # What specialties can be: any skill, and for a ghoul one discipline in-clan
    # for the character it serves.
    skills: list[str] = []
    disciplines: list[str] = []
    # What an animal Retainer can pick, in the book's order (#1383).
    animal_benefits: list[AnimalBenefitOut] = []


class RetainerIn(BaseModel):
    # Present for a Retainer already listed.
    id: uuid.UUID | None = None
    # One bought on the sheet is named as it was bought there, and its dots are the sheet's.
    name: str = Field(min_length=1, max_length=200)
    dots: int
    description: str = Field(default="", max_length=500)
    from_merit: str = Field(default="", max_length=100)
    lost: str | None = Field(default=None, pattern="^(released|killed)$")
    lost_on: date | None = None
    npc_id: uuid.UUID | None = None
    ghoul: bool = False
    animal: bool = False
    specialties: list[str] = Field(default=[], max_length=10)
    discipline: str = Field(default="", max_length=100)
    # An animal's benefits, by name, in the order picked (#1383).
    benefits: list[str] = Field(default=[], max_length=20)


class RetainersIn(BaseModel):
    retainers: list[RetainerIn] = Field(max_length=retainers.MAX_LISTED)


def listed(
    db: Session,
    character: Character,
    viewer: User | None,
    rules: retainer_upkeep.Rules | None = None,
) -> list[RetainerOut]:
    """The character's Retainers, with whether each is away today, on its home
    troupe's clock."""
    out: list[RetainerOut] = []
    rules = rules or retainer_upkeep.Rules()
    entries = retainers.read(db, character)
    today = retainers.today(db, character)
    banked = retainer_upkeep.banked(db, [e.row.id for e in entries if e.row])
    for e in entries:
        r = e.row
        npc = retainers.viewable_npc(db, viewer, r) if r else None
        upkeep = rules.upkeep
        out.append(
            RetainerOut(
                id=r.id if r else None,
                name=e.name,
                dots=e.dots,
                bought=e.bought,
                description=r.description if r else "",
                from_merit=e.from_merit,
                lost=r.lost if r else None,
                lost_on=r.lost_on if r else None,
                npc_id=npc.id if npc else None,
                npc_name=npc.name if npc else None,
                npc_archived=npc is not None and npc.archived_at is not None,
                ghoul=e.ghoul,
                animal=e.animal,
                **benefits_of(e, today),
                specialties=list(r.specialties) if r else [],
                discipline=r.discipline if r else "",
                powers=powers(r.discipline, e.dots) if r and r.discipline else [],
                pool=e.dots * 2,
                health=retainers.health(e),
                blood=retainers.GHOUL_BLOOD if e.ghoul else 0,
                tracker=retainers.tracker(e),
                back_from=e.back.earliest if e.back else None,
                back_games=e.back.games if e.back else 0,
                back_on=e.back.on if e.back else None,
                away=e.back.away(today) if e.back else False,
                given=e.given is not None,
                kind=e.given.kind if e.given else "",
                note=e.given.note if e.given else "",
                page=e.given.page if e.given else None,
                given_disciplines=list(e.given.disciplines) if e.given else [],
                upkeep=upkeep.each() if upkeep and retainer_upkeep.pays(e, upkeep, today) else None,
                neglected_on=r.neglected_on if r else None,
                banked_xp=banked.get(r.id, 0) if r else 0,
                npc_xp=npc_gifts.balance_as_npc(db, npc) if npc and rules.growth else None,
            )
        )
    return out


def benefits_of(e: retainers.Listed, today: date) -> dict[str, Any]:
    """An animal Retainer's benefits, the pools they raise and its followers (#1383)."""
    if not e.animal or e.row is None or not e.row.animal_benefits:
        return {}
    known = animal_benefits.benefits()
    picked = [known[n] for n in e.row.animal_benefits if n in known]
    counting = set(retainers.benefits_in_effect(e))
    pool = e.dots * 2
    specialties = set(e.row.specialties)
    cost = sum(b.points for b in picked)
    followers = retainers.followers(e, today)
    return {
        "benefits": [
            RetainerBenefitOut(
                name=b.name,
                points=b.points,
                page=b.page,
                summary=b.summary,
                in_effect=b.name in counting,
            )
            for b in picked
        ],
        "benefit_points": cost,
        "benefits_over": max(0, cost - e.dots),
        "bonuses": [
            RetainerBonus(
                benefit=b.name,
                label=p.label,
                bonus=p.bonus,
                pool=pool + (retainers.SPECIALTY_BONUS if p.skill in specialties else 0) + p.bonus,
                wild=p.wild,
            )
            for b in picked
            if b.name in counting
            for p in b.pools
        ],
        "followers": FollowersOut(**vars(followers)) if followers else None,
    }


def powers(discipline: str, dots: int) -> list[RetainerPower]:
    """The powers a ghoul's discipline specialty reaches: one a dot (p. 105)."""
    return [
        RetainerPower(level=p["level"], name=p["name"], note=p["note"])
        for p in reference.catalogue().powers.get(discipline, [])
        if p["level"] <= dots
    ]


def retainers_out(db: Session, character: Character, user: User) -> RetainersOut:
    return RetainersOut(
        rating=retainers.rating(db, character),
        retainers=listed(
            db,
            character,
            user,
            retainer_upkeep.rules_of(retainer_upkeep.troupe_of(db, character)),
        ),
        can_edit=retainers.can_edit(db, user, character),
        can_link=retainers.can_link(db, user, character),
        skills=retainers.skills(db, character),
        disciplines=retainers.domitor_disciplines(db, character),
        animal_benefits=[
            AnimalBenefitOut(name=b.name, points=b.points, page=b.page, summary=b.summary)
            for b in animal_benefits.benefits().values()
        ],
    )


@router.get("/retainers")
def read_retainers(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> RetainersOut:
    """The list, for whoever sees the sheet: the staff of the troupe the character is
    being built for too, to read (#1677)."""
    return retainers_out(db, sheet_character(db, user, character_id), user)


@router.put("/retainers")
def save_retainers(
    character_id: uuid.UUID, body: RetainersIn, db: DbSession, user: CurrentUser
) -> RetainersOut:
    """Replace the list. The player edits descriptions and losses, and the names
    and dots of those not bought on the sheet; staff do the same and alone link
    an NPC."""
    character = editable(db, user, character_id)
    retainers.replace(
        db,
        user,
        character,
        [retainers.Draft(**r.model_dump()) for r in body.retainers],
        link=retainers.can_link(db, user, character),
    )
    db.commit()
    return retainers_out(db, character, user)


@router.patch("/retainers")
def save_retainer(
    character_id: uuid.UUID, body: RetainerIn, db: DbSession, user: CurrentUser
) -> RetainersOut:
    """Save one Retainer, leaving the others as they are: each is edited on the
    sheet under its own row. Who may do what is as for the whole list."""
    character = editable(db, user, character_id)
    retainers.save(
        db,
        user,
        character,
        retainers.Draft(**body.model_dump()),
        link=retainers.can_link(db, user, character),
    )
    db.commit()
    return retainers_out(db, character, user)


@router.delete("/retainers/{retainer_id}")
def remove_retainer(
    character_id: uuid.UUID, retainer_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> RetainersOut:
    """Remove one Retainer from a merit, or listed before each was bought on its own."""
    character = editable(db, user, character_id)
    retainers.remove(db, user, character, retainer_id)
    db.commit()
    return retainers_out(db, character, user)


def editable(db: Session, user: User, character_id: uuid.UUID) -> Character:
    """The character, locked to change its Retainers, for its player or staff."""
    character = visible_character(db, user, character_id)
    if not retainers.can_edit(db, user, character):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Only the character's player or its staff can change this."
        )
    return sheets.lock_character(db, character.id)


class FollowerIn(BaseModel):
    # One lost, or (False) the last one lost back before its month is out.
    lost: bool


@router.post("/retainers/{retainer_id}/followers")
def change_followers(
    character_id: uuid.UUID,
    retainer_id: uuid.UUID,
    body: FollowerIn,
    db: DbSession,
    user: CurrentUser,
) -> RetainersOut:
    """Species Alpha's followers (Vol. II Issue 1 p. 115): one lost, killed or bought
    as a Retainer of its own, or one back. The player and staff can."""
    character = editable(db, user, character_id)
    retainers.follower(db, user, character, retainer_id, lost=body.lost)
    db.commit()
    return retainers_out(db, character, user)


@router.delete("/retainers/{retainer_id}/neglected")
def clear_neglect(
    character_id: uuid.UUID, retainer_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> RetainersOut:
    """Clear a Retainer's neglect, once the troupe has dealt with it. Its staff do."""
    character = visible_character(db, user, character_id)
    if not retainers.can_link(db, user, character):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Only the character's staff can clear a neglect."
        )
    row = db.get(Retainer, retainer_id)
    if row is None or row.character_id != character.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such Retainer.")
    retainer_upkeep.clear_neglect(db, user, character, row)
    db.commit()
    return retainers_out(db, character, user)


class IdentityTestedOut(BaseModel):
    # holds | broken
    result: str
    actions: int
    cycle_name: str | None


class IdentityInvestigatorOut(BaseModel):
    """Someone investigating an identity, and how far they have got (#1376)."""

    character_id: uuid.UUID
    character_name: str
    # Actions counted toward it that no test has used up yet.
    spent: int
    tests: list[IdentityTestedOut]


class IdentityOut(BaseModel):
    # Its name on the sheet ("" for one held without), its dots, and what that
    # rating means (p. 99).
    name: str
    dots: int
    line: str
    # The sect or group that has Accepted it (p. 310); empty for none.
    accepted_by: str
    # For the storytellers and assistant storytellers of a troupe where it is being
    # investigated only (#1376): who is, and how far each has got; and whether a
    # test broke its cover. Never for its player.
    investigations: list[IdentityInvestigatorOut] = []
    broken_by: str | None = None
    broken_in: str | None = None


class IdentitiesOut(BaseModel):
    identities: list[IdentityOut]
    page: str
    can_edit: bool


class IdentityIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    accepted_by: str = Field(default="", max_length=100)


class IdentitiesIn(BaseModel):
    identities: list[IdentityIn] = Field(max_length=30)


def identities_out(db: Session, character: Character) -> list[IdentityOut]:
    return [IdentityOut(**vars(i)) for i in identities.read(db, character)]


def investigating_troupes(db: Session, user: User, character: Character) -> set[uuid.UUID]:
    """The troupes where `user` runs downtimes and the character's identities are being
    investigated: never any for the character's own player."""
    if character.player_id == user.id:
        return set()
    found = set(
        db.scalars(
            select(IdentityInvestigation.troupe_id).where(
                IdentityInvestigation.target_id == character.id
            )
        )
    ) | set(
        db.scalars(select(IdentityTest.troupe_id).where(IdentityTest.target_id == character.id))
    )
    return {t for t in found if responses.is_running(db, user, db.get_one(Troupe, t))}


def identities_for_staff(db: Session, user: User, character: Character) -> list[IdentityOut]:
    """The identities, with who is investigating each for running staff (#1376)."""
    found = identities_out(db, character)
    troupes = investigating_troupes(db, user, character)
    if not troupes:
        return found
    progress = identity_investigations.on_identities(db, character, troupes)
    tests = [t for held in progress.values() for p in held for t in p.tests]
    names = identity_investigations.cycle_names(db, [t.cycle_id for t in tests])
    for identity in found:
        held = progress.get(identity.name, [])
        identity.investigations = [
            IdentityInvestigatorOut(
                character_id=p.investigator.id,
                character_name=p.investigator.name,
                spent=p.spent,
                tests=[
                    IdentityTestedOut(
                        result=t.result,
                        actions=t.actions,
                        cycle_name=names.get(t.cycle_id) if t.cycle_id else None,
                    )
                    for t in p.tests
                ],
            )
            for p in held
        ]
        broke = next(
            (
                (p.investigator.name, t)
                for p in held
                for t in p.tests
                if t.result == identity_investigations.BROKEN
            ),
            None,
        )
        if broke is not None:
            identity.broken_by = broke[0]
            identity.broken_in = names.get(broke[1].cycle_id) if broke[1].cycle_id else None
    return found


@router.get("/identities")
def read_identities(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> IdentitiesOut:
    character = visible_character(db, user, character_id)
    return IdentitiesOut(
        identities=identities_for_staff(db, user, character),
        page=identities.PAGE,
        can_edit=retainers.can_edit(db, user, character),
    )


@router.put("/identities")
def save_identities(
    character_id: uuid.UUID, body: IdentitiesIn, db: DbSession, user: CurrentUser
) -> IdentitiesOut:
    """Say which sect or group has Accepted each identity. The player and the
    staff of its home troupe can."""
    character = visible_character(db, user, character_id)
    if not retainers.can_edit(db, user, character):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Only the character's player or its staff can change this."
        )
    character = sheets.lock_character(db, character.id)
    identities.accept(db, user, character, {i.name: i.accepted_by for i in body.identities})
    db.commit()
    return read_identities(character_id, db, user)
