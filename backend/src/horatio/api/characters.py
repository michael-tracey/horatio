import uuid
from collections.abc import Iterable
from dataclasses import asdict
from datetime import date, datetime
from typing import Literal

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import (
    clan_merits,
    clan_names,
    creation_xp,
    deletion,
    domitors,
    downtimes,
    leaving,
    next_steps,
    npc_archive,
    npc_copies,
    pictures,
    play_tabs,
    pronouns,
    remembrances,
    renames,
    retiring,
    social_age,
)
from horatio.api.routing import APIRouter
from horatio.api.sheets import changed_sheet, keep_change, locked_sheet
from horatio.auth.deps import CurrentUser, DbSession
from horatio.creation import grant_starting_traits
from horatio.models import Approval, Character, RuleSet, Troupe, User
from horatio.permissions import (
    SheetAccess,
    TroupeAction,
    acting_as_custodian,
    assigned_only,
    builds_sheet,
    can_change_leaving,
    can_delete_character,
    can_edit_character,
    can_view_character,
    may,
    playable_character,
    sheet_access,
    sheet_character,
    sheet_only,
    troupe_role,
    visible_character,
)
from horatio.rules.npc_kinds import kind_name
from horatio.rules.splats import SPLATS
from horatio.sheets import (
    ensure_house_traits_fit,
    lock_character,
    restart_character,
    rules_for,
    rules_sects,
    start_character,
    sync_fixed_ratings,
)

router = APIRouter(prefix="/characters", tags=["characters"])


class CharacterOut(BaseModel):
    id: uuid.UUID
    player_id: uuid.UUID
    splat: str
    name: str
    # Its pronouns, such as "she/her"; None for none given.
    pronouns: str | None
    status: str
    home_troupe_id: uuid.UUID | None
    # Until a home troupe accepts it, the troupe whose rules it is built by.
    building_troupe_id: uuid.UUID | None
    # The troupe it has asked to make its home, while the storytellers decide.
    asking_troupe_id: uuid.UUID | None
    creation_complete: bool
    kind: str  # pc | npc
    # The troupe an NPC belongs to.
    owner_troupe_id: uuid.UUID | None
    # The first day its player can rename it again; None if they can now.
    next_rename_on: date | None
    # Where its picture is (add "/48.webp" and so on; see horatio.pictures), or None.
    picture: str | None
    # For the placeholder shown without a picture: initials on the clan's colour.
    clan: str | None
    # What an NPC is (horatio.rules.npc_kinds), its kind's name (a custom kind's
    # own), and its form: sheeted or stock. All None for a PC.
    npc_kind: str | None
    npc_kind_name: str | None
    npc_form: str | None
    # Why a retired character left (horatio.leaving): final_death, off_field or
    # inactive; None while it is active, or if it was retired without one.
    left_reason: str | None
    # Its troupes' Who's Who lists it under "No longer with us".
    left_listed: bool
    # What its sheet calls the clan stored as "Assamite" (horatio.clan_names): as the
    # troupe whose rules it plays by does, or Banu Haqim outside any troupe.
    assamite_name: Literal["Banu Haqim", "Assamite"] = "Banu Haqim"
    # Whether it has a Play View: false for a PC whose troupe has every tab switched off
    # for its players; an NPC always has one (horatio.play_tabs).
    play_view: bool = True
    # For an NPC of a sect its troupe does not take, that sect: its catalogue asks for
    # the sect's traits beside the troupe's (horatio.sheets.rules_sects). None for a PC.
    rules_sect: str | None = None
    # The caller sees it only as an NPC assigned to them to view and play (#1341), not
    # as its player or staff: its sheet and Play View, nothing else.
    assigned_to_you: bool = False
    # As what the caller may change a player's character's sheet (#1677): its player,
    # staff of the troupe it is being built for ("build"), or the custodian with
    # custodian access on. None if they only read it, for an NPC, and in a list.
    sheet_access: SheetAccess | None = None
    # The caller sees it only as such staff: its sheet, and nothing else of it.
    sheet_only: bool = False
    # When its troupe's staff archived an NPC, and who (horatio.npc_archive); None while
    # it isn't.
    archived_at: datetime | None = None
    archived_by: str | None = None


class CharacterListOut(CharacterOut):
    """A character in its player's list, with where it stands and what waits for them."""

    home_troupe_name: str | None
    asking_troupe_name: str | None
    # With no home troupe yet, the troupe whose house rules it is built to (issue #569);
    # None for the book's rules, or once it has a home troupe.
    building_troupe_name: str | None = None
    # When the downtime it has yet to submit is due; None for none.
    downtime_due: datetime | None
    # When each cycle's results last reached the player, newest first; the page judges
    # which are new to them.
    delivered: list[datetime]


class NextStepOut(BaseModel):
    """One thing next for a character (horatio.next_steps)."""

    # What kind of step it is, such as "downtime_due" or "approval_discipline".
    kind: str
    # Its player's to do; waiting on staff; or coming up.
    who: next_steps.Who
    label: str
    # The page of the app where it is done.
    link: str
    # Since when it has waited on staff; for new results, when the newest came (the page
    # judges whether its player has opened them).
    since: datetime | None
    # When it is due, starts or ends.
    at: datetime | None
    # For a troupe's next game: the troupe and the game, to say whether you are coming
    # (PUT /troupes/{troupe_id}/games/{game_id}/rsvp), and your answer, None for none
    # yet. None for every other step.
    troupe_id: uuid.UUID | None
    game_id: uuid.UUID | None
    my_answer: next_steps.Answer | None


class CharacterNextOut(BaseModel):
    """What is next for one character: its player's steps, then staff's, then what is
    coming up. No steps when there is nothing."""

    character_id: uuid.UUID
    steps: list[NextStepOut]


def next_out(character_id: uuid.UUID, steps: list[next_steps.Step]) -> CharacterNextOut:
    return CharacterNextOut(
        character_id=character_id,
        steps=[
            NextStepOut(
                kind=s.kind,
                who=s.who,
                label=s.label,
                link=s.link,
                since=s.since,
                at=s.at,
                troupe_id=s.troupe_id,
                game_id=s.game_id,
                my_answer=s.my_answer,
            )
            for s in steps
        ],
    )


class PlacedDots(BaseModel):
    name: str
    detail: str = ""
    rating: int


class DomitorIn(BaseModel):
    """A ghoul's domitor: a vampire PC or NPC in Horatio, or one that is not, by name
    and clan ("Brujah: True Brujah" for a bloodline)."""

    character_id: uuid.UUID | None = None
    name: str = Field(default="", max_length=200)
    clan: str | None = None
    # For a Caitiff not in Horatio: the three in-clan disciplines it chose (MET: VTM
    # p. 246), which staff check at approval. A linked domitor's are its own.
    in_clan: list[str] = []
    # When the ghoul already has discipline dots: keep them, or move all of them to
    # the new domitor's in-clan disciplines, as `moved` says (MET: VTM p. 297).
    disciplines: Literal["keep", "move"] = "keep"
    moved: list[PlacedDots] = []


class DomitorOut(BaseModel):
    # The linked domitor, if it is in Horatio.
    character_id: uuid.UUID | None
    name: str
    # The domitor's clan and bloodline, which are the ghoul's.
    clan: str | None
    # The domitor's in-clan disciplines, which are the ghoul's: its clan's, or the
    # three a Caitiff chose.
    in_clan: list[str]
    # The linked one is an archived NPC, for those who see it (horatio.npc_archive).
    archived: bool = False


class DomitorChoiceOut(BaseModel):
    """A vampire a ghoul could be bound to."""

    character_id: uuid.UUID
    name: str
    kind: str  # pc | npc
    clan: str
    # The in-clan disciplines the ghoul would take from it: its clan's, or the three a
    # Caitiff chose.
    in_clan: list[str]


class NewCharacter(BaseModel):
    splat: str
    name: str = Field(min_length=1, max_length=200)
    # Build by this troupe's rules; None for the plain rule set.
    building_troupe_id: uuid.UUID | None = None
    # A ghoul's domitor, if known yet.
    domitor: DomitorIn | None = None


class BuildingTroupe(BaseModel):
    troupe_id: uuid.UUID | None


class StartingXpOut(BaseModel):
    """A character's starting XP, changed with the troupe it is built for."""

    was: int
    now: int
    # Where it comes from now, such as "Lords of the Night's XP floor"; None for the
    # rule set's starting XP.
    source: str | None
    # The XP left to spend, after the merits and flaws taken so far.
    left: int


class BuildingTroupeOut(CharacterOut):
    # What changing the troupe did to its starting XP; None for nothing.
    starting_xp: StartingXpOut | None = None


class CharacterChanges(BaseModel):
    name: str = Field(min_length=1, max_length=200)


class Leaving(BaseModel):
    """Why a character left, and whether its troupes' Who's Who lists it."""

    reason: leaving.Reason
    # For its log.
    note: str = Field(default="", max_length=2000)
    listed: bool


class Retiring(Leaving):
    # Open remembrances in the home troupe's next downtime (horatio.remembrances): its
    # running staff open them; its player asks them to.
    remembrances: bool = False


class LeavingThrallOut(BaseModel):
    # The thrall, and the troupe that keeps the bond.
    name: str
    troupe: str


class LeavingSharersOut(BaseModel):
    # The shared background, its kind (such as "Haven"), its troupe, and the other
    # characters (or names) still with dots in it.
    name: str
    background: str
    troupe: str
    others: list[str]


class LeavingWarningsOut(BaseModel):
    """What retiring the character, or saying it met Final Death, could tell others
    (horatio.retiring), as the reader may know of it."""

    # Bonds it is the regnant of, still felt: at Final Death they fade unfelt.
    thralls: list[LeavingThrallOut]
    # Shared backgrounds it still has dots in, with others.
    shared: list[LeavingSharersOut]
    # The reader is its troupe's running staff, who keep listings and logs.
    staff: bool


class DeletionLinkOut(BaseModel):
    """One kind of link to the character, and what deleting it does to them
    (horatio.deletion): removed with it, kept with its name, kept without it, or ended
    (and the person told)."""

    outcome: deletion.Outcome
    label: str
    count: int
    # Up to a few of them by name; empty where they have none to give.
    names: list[str]


class DeletionPreviewOut(BaseModel):
    links: list[DeletionLinkOut]
    # Whether the reader may delete it; an NPC's assistant storytellers may only
    # archive it.
    can_delete: bool
    # Whether they may archive it instead: an NPC's running staff, while it isn't.
    can_archive: bool


class PronounsIn(BaseModel):
    # Free text, such as "she/her" or "any"; empty or None for none.
    pronouns: str | None = Field(default=None, max_length=200)


def character_out(db: Session, character: Character) -> CharacterOut:
    return characters_out(db, [character])[0]


def characters_out(db: Session, characters: Iterable[Character]) -> list[CharacterOut]:
    found = list(characters)
    standing = social_age.standings(db, [c.id for c in found])
    pending = select(Approval.character_id, Approval.troupe_id).where(
        Approval.character_id.in_([c.id for c in found]),
        Approval.kind == "home_troupe_change",
        Approval.status == "pending",
    )
    asking = {character_id: troupe_id for character_id, troupe_id in db.execute(pending)}
    called = clan_names.for_characters(db, found)
    without = play_tabs.without_play_view(db, found)
    sects = rules_sects(db, found)
    next_renames = renames.next_renames(db, found)
    archivers = [c.archived_by for c in found if c.archived_by is not None]
    archived_by = (
        dict(db.execute(select(User.id, User.display_name).where(User.id.in_(archivers))).all())
        if archivers
        else {}
    )
    return [
        CharacterOut(
            id=character.id,
            player_id=character.player_id,
            splat=character.splat,
            name=character.name,
            pronouns=character.pronouns,
            status=character.status,
            home_troupe_id=character.home_troupe_id,
            building_troupe_id=character.building_troupe_id,
            asking_troupe_id=asking.get(character.id),
            creation_complete=character.creation_completed_at is not None,
            kind=character.kind,
            owner_troupe_id=character.owner_troupe_id,
            picture=pictures.picture_url(character.id, character.picture_id),
            clan=standing[character.id].clan,
            next_rename_on=next_renames.get(character.id),
            npc_kind=character.npc_kind,
            npc_kind_name=kind_name(character.npc_kind, character.npc_custom_kind),
            npc_form=character.npc_form,
            left_reason=character.left_reason,
            left_listed=character.left_listed,
            assamite_name=called[character.id],  # type: ignore[arg-type]  # checked by the database
            play_view=character.id not in without,
            rules_sect=sects.get(character.id),
            archived_at=character.archived_at,
            archived_by=archived_by.get(character.archived_by) if character.archived_by else None,
        )
        for character in found
    ]


def editable_character(db: DbSession, user: CurrentUser, character_id: uuid.UUID) -> Character:
    character = visible_character(db, user, character_id)
    if not can_edit_character(db, user, character):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the character's player can change it.")
    if character.status == "retired":
        raise HTTPException(status.HTTP_409_CONFLICT, "This character is retired.")
    return character


@router.get("")
def my_characters(db: DbSession, user: CurrentUser) -> list[CharacterListOut]:
    """The player's characters, each with its troupes' names and its downtime, in a few
    queries for the whole list."""
    found = characters_out(
        db,
        db.scalars(
            select(Character)
            .where(Character.player_id == user.id, Character.kind == "pc")
            .order_by(Character.name)
        ),
    )
    troupe_ids = {
        t for c in found for t in (c.home_troupe_id, c.asking_troupe_id, c.building_troupe_id) if t
    }
    names = {
        troupe_id: name
        for troupe_id, name in db.execute(
            select(Troupe.id, Troupe.name).where(Troupe.id.in_(troupe_ids))
        )
    }
    waiting = downtimes.waiting(db, [c.id for c in found])
    listed: list[CharacterListOut] = []
    for c in found:
        due = waiting.get(c.id, downtimes.Waiting())
        listed.append(
            CharacterListOut(
                **c.model_dump(),
                home_troupe_name=names.get(c.home_troupe_id) if c.home_troupe_id else None,
                asking_troupe_name=names.get(c.asking_troupe_id) if c.asking_troupe_id else None,
                building_troupe_name=(
                    names.get(c.building_troupe_id)
                    if c.building_troupe_id and not c.home_troupe_id
                    else None
                ),
                downtime_due=due.due,
                delivered=list(due.delivered),
            )
        )
    return listed


@router.post("", status_code=status.HTTP_201_CREATED)
def create_character(body: NewCharacter, db: DbSession, user: CurrentUser) -> CharacterOut:
    """Players build characters on their own, outside any troupe: of any splat with
    no building troupe, else of a splat it takes."""
    if db.scalar(select(RuleSet.id).where(RuleSet.splat == body.splat)) is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"No rules for {body.splat!r}.")
    if body.domitor is not None and not SPLATS[body.splat].has_domitor:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Only a ghoul has a domitor.")
    character = Character(
        player_id=user.id,
        splat=body.splat,
        name=body.name,
        building_troupe_id=running_troupe_id(db, body.building_troupe_id, body.splat),
    )
    db.add(character)
    db.flush()
    start_character(db, user, character)
    grant_starting_traits(db, rules_for(db, character), character)
    if body.domitor is not None:
        bind(db, user, character, body.domitor)
    db.commit()
    db.refresh(character)
    return character_out(db, character)


# Before /{character_id}, which would take "next" for an id.
@router.get("/next")
def my_next_steps(db: DbSession, user: CurrentUser) -> list[CharacterNextOut]:
    """What is next for each of the player's characters, for the Characters page, in a
    few queries for all of them. Those with nothing next are left out."""
    found = list(
        db.scalars(
            select(Character).where(
                Character.player_id == user.id,
                Character.kind == "pc",
                Character.status == "active",
            )
        )
    )
    steps = next_steps.next_steps(db, found)
    return [next_out(c.id, steps[c.id]) for c in found if c.id in steps]


@router.get("/{character_id}")
def read_character(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> CharacterOut:
    """The character, for whoever sees it, the staff of the troupe it is being built for,
    who see and change its sheet alone (#1677), and the person an NPC is assigned to
    (#1341)."""
    character = db.get(Character, character_id)
    building = character is not None and builds_sheet(db, user, character)
    if character is None or not building:
        character = playable_character(db, user, character_id)
    found = character_out(db, character)
    found.assigned_to_you = not building and assigned_only(db, user, character)
    found.sheet_access = sheet_access(db, user, character)
    found.sheet_only = sheet_only(db, user, character)
    if found.sheet_only:
        found.play_view = False
        found.next_rename_on = None
    return found


@router.get("/{character_id}/next")
def character_next_steps(
    character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> CharacterNextOut:
    """What is next for the character, for the card at the top of its page: its
    player's alone to see."""
    character = visible_character(db, user, character_id)
    if character.player_id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the character's player sees this.")
    return next_out(character.id, next_steps.next_steps(db, [character]).get(character.id, []))


@router.patch("/{character_id}")
def change_character(
    character_id: uuid.UUID, body: CharacterChanges, db: DbSession, user: CurrentUser
) -> CharacterOut:
    """Rename the character: its player, at most once every three months while it is
    in a troupe, or the custodian at any time (see horatio/renames.py)."""
    character = visible_character(db, user, character_id)
    own = character.kind == "pc" and character.player_id == user.id
    if own or not acting_as_custodian(user, character=character):
        character = editable_character(db, user, character_id)
    renames.rename(db, user, lock_character(db, character.id), body.name)
    db.commit()
    return character_out(db, character)


@router.put("/{character_id}/pronouns")
def set_pronouns(
    character_id: uuid.UUID, body: PronounsIn, db: DbSession, user: CurrentUser
) -> CharacterOut:
    """Set the character's pronouns: its player, or for an NPC its troupe's staff."""
    character = editable_character(db, user, character_id)
    pronouns.set_character(db, user, character, body.pronouns)
    db.commit()
    return character_out(db, character)


def running_troupe_id(db: DbSession, troupe_id: uuid.UUID | None, splat: str) -> uuid.UUID | None:
    """The troupe to build by, if it is running and takes characters of `splat`."""
    if troupe_id is None:
        return None
    troupe = db.get(Troupe, troupe_id)
    if troupe is None or troupe.archived_at is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such troupe.")
    if splat not in troupe.allowed_splats:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"{troupe.name} does not take {SPLATS[splat].label.lower() or splat} characters.",
        )
    return troupe.id


@router.put("/{character_id}/building-troupe")
def set_building_troupe(
    character_id: uuid.UUID, body: BuildingTroupe, db: DbSession, user: CurrentUser
) -> BuildingTroupeOut:
    """Build by a troupe's rules (or, with none, the plain rule set) until a home
    troupe accepts the character; then that troupe's rules apply. While it is in
    creation, its starting XP becomes the new troupe's (horatio.sheets.restart_character)."""
    character = editable_character(db, user, character_id)
    if character.home_troupe_id is not None:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "The character has a home troupe; its rules apply."
        )
    building = running_troupe_id(db, body.troupe_id, character.splat)
    ensure_house_traits_fit(db, character, building)
    restarted = (
        restart_character(db, user, character, db.get(Troupe, building) if building else None)
        if building != character.building_troupe_id
        else None
    )
    character.building_troupe_id = building
    sync_fixed_ratings(db, character)
    clan_merits.resync(db, [character])
    db.commit()
    return BuildingTroupeOut(
        **character_out(db, character).model_dump(),
        starting_xp=StartingXpOut(**asdict(restarted)) if restarted else None,
    )


def bind(db: DbSession, user: User, ghoul: Character, body: DomitorIn) -> None:
    domitor = None
    if body.character_id is not None:
        try:
            domitor = visible_character(db, user, body.character_id)
        except HTTPException as error:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "No such domitor.") from error
        # Someone changing the sheet for its player links only what the player could.
        if (
            ghoul.kind == "pc"
            and ghoul.home_troupe_id is None
            and not can_view_character(db, db.get_one(User, ghoul.player_id), domitor)
        ):
            raise HTTPException(status.HTTP_404_NOT_FOUND, "No such domitor.")
    domitors.set_domitor(
        db,
        user,
        ghoul,
        domitor=domitor,
        name=body.name,
        clan=body.clan,
        in_clan=body.in_clan,
        disciplines=body.disciplines,
        moved=[domitors.Placed(p.name, p.rating, p.detail) for p in body.moved],
    )
    # The domitor's clan and bloodline are the ghoul's, and so are their merits.
    clan_merits.refuse_overspent(clan_merits.sync(db, ghoul))
    # They cost the ghoul XP, as any merit taken in creation does (p. 296).
    creation_xp.refuse(creation_xp.settle(db, ghoul, user.id))


def domitor_out(db: DbSession, ghoul: Character, user: User) -> DomitorOut | None:
    found = domitors.domitor_info(db, ghoul)
    if found is None:
        return None
    linked = found.character.id if found.character is not None else None
    if (
        found.character is not None
        and found.character.kind == "npc"
        and not can_view_character(db, user, found.character)
    ):
        # An NPC made of the domitor took its place (horatio.domitors.pass_to): the
        # ghoul's player isn't told, so their link goes on leading where it did.
        linked = npc_copies.original_id(db, found.character) or linked
    return DomitorOut(
        character_id=linked,
        name=found.name,
        clan=found.clan,
        in_clan=found.in_clan,
        archived=npc_archive.marked(db, user, found.character),
    )


@router.get("/{character_id}/domitor")
def read_domitor(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> DomitorOut | None:
    """A ghoul's domitor; None while it has none, and for a vampire."""
    return domitor_out(db, sheet_character(db, user, character_id), user)


def binding_ghoul(db: DbSession, user: User, character_id: uuid.UUID) -> Character:
    """The ghoul, locked, if `user` may bind it to a domitor: whoever changes its sheet
    (`changed_sheet`), until a home troupe accepts it; after that, the home troupe's
    running staff."""
    ghoul = locked_sheet(db, user, character_id)
    if ghoul.home_troupe_id is None:
        if ghoul.status == "retired":
            raise HTTPException(status.HTTP_409_CONFLICT, "This character is retired.")
        return changed_sheet(db, user, character_id)
    home = db.get_one(Troupe, ghoul.home_troupe_id)
    if not may(user, troupe_role(db, user, home), TroupeAction.APPROVE_CHANGES, home):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Once a home troupe accepts a ghoul, its staff change its domitor.",
        )
    return ghoul


@router.get("/{character_id}/domitor/choices")
def domitor_choices(
    character_id: uuid.UUID, db: DbSession, user: CurrentUser, q: str = ""
) -> list[DomitorChoiceOut]:
    """The vampires, PCs and NPCs, that `user` can see and bind the ghoul to, whose names
    hold `q`: the first 20 by name. Before a home troupe accepts it, only those its
    player can see too, whoever is changing its sheet."""
    ghoul = binding_ghoul(db, user, character_id)
    if not domitors.has_domitor(ghoul):
        raise HTTPException(status.HTTP_409_CONFLICT, "Only a ghoul has a domitor.")
    return [
        DomitorChoiceOut(
            character_id=c.character.id,
            name=c.character.name,
            kind=c.character.kind,
            clan=c.clan,
            in_clan=c.in_clan,
        )
        for c in domitors.candidates(db, user, ghoul, q)
    ]


@router.put("/{character_id}/domitor")
def change_domitor(
    character_id: uuid.UUID, body: DomitorIn, db: DbSession, user: CurrentUser
) -> DomitorOut | None:
    """Bind a ghoul to its domitor (MET: VTM pp. 296–297): its player, until a home
    troupe accepts it; after that, the home troupe's running staff, once the old bond
    has faded."""
    ghoul = binding_ghoul(db, user, character_id)
    bind(db, user, ghoul, body)
    keep_change(db, user, ghoul)
    return domitor_out(db, ghoul, user)


@router.delete("/{character_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_character(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> None:
    """Delete a character for good. It must be in no troupe: leaving each one first
    is what tells those troupes' storytellers."""
    character = visible_character(db, user, character_id)
    if not can_delete_character(db, user, character):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Only the troupe's lead and storytellers can delete an NPC. Archive it instead."
            if character.kind == "npc"
            else "Only the character's player can delete it.",
        )
    deletion.delete_character(db, user, lock_character(db, character.id))
    db.commit()
    root = pictures.upload_dir()
    if root is not None:
        pictures.remove(pictures.character_dir(root, character_id))


@router.get("/{character_id}/deletion/preview")
def deletion_preview(
    character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> DeletionPreviewOut:
    """What deleting the character would do (#1457): each kind of link to it, with how
    many, a few by name, and what happens to them. For whoever may delete it, or archive
    it instead."""
    character = visible_character(db, user, character_id)
    can_delete = can_delete_character(db, user, character)
    can_edit = can_edit_character(db, user, character)
    if not (can_delete or can_edit):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only those who can delete it see this.")
    return DeletionPreviewOut(
        links=[DeletionLinkOut(**asdict(f)) for f in deletion.preview(db, character)],
        can_delete=can_delete,
        can_archive=character.kind == "npc" and can_edit and character.archived_at is None,
    )


def archivable_npc(db: DbSession, user: CurrentUser, character_id: uuid.UUID) -> Character:
    """The NPC, if `user` may archive or unarchive it: its troupe's running staff, and
    the custodian with custodian access on. Retired or not."""
    character = visible_character(db, user, character_id)
    if character.kind != "npc":
        raise HTTPException(status.HTTP_409_CONFLICT, "Only an NPC can be archived.")
    if not can_edit_character(db, user, character):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Only the troupe's running staff can archive its NPCs."
        )
    return lock_character(db, character.id)


@router.post("/{character_id}/archive")
def archive_npc(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> CharacterOut:
    """Archive an NPC (#1457): out of the troupe's lists, search and pickers until it
    is unarchived. Nothing in play changes."""
    character = archivable_npc(db, user, character_id)
    npc_archive.archive(db, user, character)
    db.commit()
    return character_out(db, character)


@router.post("/{character_id}/unarchive")
def unarchive_npc(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> CharacterOut:
    """Put an archived NPC back in its troupe's lists."""
    character = archivable_npc(db, user, character_id)
    npc_archive.unarchive(db, user, character)
    db.commit()
    return character_out(db, character)


@router.post("/{character_id}/retire")
def retire_character(
    character_id: uuid.UUID, db: DbSession, user: CurrentUser, body: Retiring | None = None
) -> CharacterOut:
    """Characters are never deleted, only retired: for a reason, which goes in the log
    with the note, and listed on its troupes' Who's Who if the player chooses. With
    no reason it is not listed. While its home troupe uses Remembrances, its player
    can ask for them, and running staff open them."""
    character = editable_character(db, user, character_id)
    if body is None:
        leaving.retire(db, user, character, None, "", listed=False)
    else:
        leaving.retire(db, user, character, body.reason, body.note, body.listed)
        home = db.get(Troupe, character.home_troupe_id) if character.home_troupe_id else None
        if body.remembrances and home is not None and remembrances.on(home):
            if remembrances.can_open(db, user, home):
                remembrances.open_for(db, user, character)
            else:
                remembrances.ask_for(db, user, character)
    db.commit()
    return character_out(db, character)


@router.get("/{character_id}/leaving/warnings")
def leaving_warnings(
    character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> LeavingWarningsOut:
    """What the retire dialog, and changing why a character left, warn of before it
    tells other players something they haven't been told (#748): its player's, and its
    home troupe's running staff's, each as they may know of it."""
    character = visible_character(db, user, character_id)
    if not can_change_leaving(db, user, character):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Only the character's player or its home troupe's staff retire it.",
        )
    found = retiring.what_it_would_tell(db, user, character)
    return LeavingWarningsOut(
        thralls=[LeavingThrallOut(name=t.name, troupe=t.troupe) for t in found.thralls],
        shared=[
            LeavingSharersOut(
                name=s.name, background=s.background, troupe=s.troupe, others=s.others
            )
            for s in found.shared
        ],
        staff=found.staff,
    )


@router.put("/{character_id}/leaving")
def change_leaving(
    character_id: uuid.UUID, body: Leaving, db: DbSession, user: CurrentUser
) -> CharacterOut:
    """Change why a retired character left, or whether its troupes' Who's Who lists
    it: its player, or its home troupe's running staff."""
    character = visible_character(db, user, character_id)
    if not can_change_leaving(db, user, character):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Only the character's player or its home troupe's staff can change why it left.",
        )
    if character.status != "retired":
        raise HTTPException(status.HTTP_409_CONFLICT, "This character is not retired.")
    leaving.change(db, user, character, body.reason, body.note, body.listed)
    db.commit()
    return character_out(db, character)
