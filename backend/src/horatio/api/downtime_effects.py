"""What a downtime response does besides its words (horatio.downtime_effects): owed
actions on another character, backgrounds raised or lowered for a while, and letter
awards (horatio.letter_awards), and what examining a letter found
(horatio.letter_examinations); and any background staff lower from the character's
page (horatio.lowered_backgrounds)."""

import uuid
from datetime import datetime

from pydantic import BaseModel, Field

from horatio import (
    downtime_effects,
    letter_awards,
    letter_examinations,
    letters,
    lowered_backgrounds,
)
from horatio.api.responses import response_item
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.downtime_effects import Kind, Lowering
from horatio.letter_awards import AwardKind
from horatio.letter_examinations import Finding
from horatio.lowered_backgrounds import Recovery
from horatio.models import BackgroundChange, Character, Troupe, User
from horatio.permissions import (
    TroupeAction,
    may,
    require_troupe_action,
    troupe_role,
    visible_character,
)
from horatio.responses import WorkItem
from horatio.sheets import unprocessable

router = APIRouter(tags=["downtime effects"])


class AppliedOut(BaseModel):
    id: uuid.UUID
    kind: str
    character_name: str
    # "Call of the Hungry Dead: Bram −1".
    text: str


class EffectTargetOut(BaseModel):
    id: uuid.UUID
    name: str


class LetterAwardChoiceOut(BaseModel):
    """A letter award staff can make from the response (#1494): "May hide a letter"."""

    kind: AwardKind
    name: str


class ExaminingOut(BaseModel):
    """The letter an Examine a letter action names (#1495), for staff to say what was
    found: as its examiner sees it, and the truth."""

    letter_id: uuid.UUID
    subject: str
    # Who it is from, as the examiner sees it.
    shown_sender: str
    # Who really wrote it, and the character it was forged as, if it was.
    sender_name: str
    forged_as: str | None
    # What was found is recorded already, from this response.
    found: bool


class ResponseEffectsOut(BaseModel):
    applied: list[AppliedOut]
    # Who an effect on another character can be aimed at.
    targets: list[EffectTargetOut]
    # What an indirect attack through this answer costs its target; None for an answer
    # that is not a general influence action.
    indirect_cost: int | None
    # The character's Resources are recovering from overtaxing, so three actions here
    # can halve the wait; and whether that is done already.
    recovering: bool
    halved: bool
    # The letter awards the troupe turned on, for the response's character.
    letter_awards: list[LetterAwardChoiceOut]
    # The letter its Examine a letter action names, if it is one (#1495).
    examining: ExaminingOut | None = None


class LowerIn(BaseModel):
    """A background staff lower for a while (horatio.lowered_backgrounds)."""

    trait: str
    # Which of a background bought once each: the Retainer's or identity's name.
    detail: str = ""
    dots: int = Field(ge=1, le=10)
    reason: str = Field(max_length=500)
    # book: a dot back every two games or a month, whichever is longer (p. 98);
    # date: all back on `until`; staff: when staff give it back.
    recovery: Recovery
    until: datetime | None = None
    # Its player is shown why; staff always are.
    reason_shown: bool = False


class EffectIn(BaseModel):
    kind: Kind
    # The character an effect on another is aimed at.
    character_id: uuid.UUID | None = None
    # A background lowered: which, by how much, why and how it comes back.
    lowered: LowerIn | None = None
    # A letter award: which kind.
    award: AwardKind | None = None
    # What examining a letter found (#1495).
    finding: Finding | None = None


class BackgroundChangeOut(BaseModel):
    id: uuid.UUID
    # crafts | performance | overtaxed | lowered
    source: str
    # As it stands now: a lowered background's dots already back are taken off.
    delta: int
    starts_at: datetime
    # Overtaxed: when its time is up, and the games still to play. None for a boost,
    # which lasts until the troupe's next cycle opens. Lowered by the book's clock: when
    # its next dot is back, and the games to play first; on a date: that date.
    ends_at: datetime | None
    games_left: int
    # Lowered: how its dots come back (book, date, staff), and why, if the viewer is
    # staff or staff show its player why.
    recovery: str | None = None
    reason: str | None = None
    reason_shown: bool = False


class BackgroundNowOut(BaseModel):
    """A background raised or lowered for now: "Resources 3 (+1 this month, Crafts)"."""

    trait: str
    # Which of a background bought once each: the Retainer's or identity's name.
    detail: str = ""
    # On the sheet, and as it stands now.
    rating: int
    now: int
    changes: list[BackgroundChangeOut]


class LowerChoiceOut(BaseModel):
    """A background staff can lower: its rating on the sheet and as it stands now."""

    trait: str
    detail: str
    rating: int
    now: int


def home_of(db: DbSession, character: Character) -> Troupe | None:
    home_id = character.home_troupe_id or character.owner_troupe_id
    return db.get(Troupe, home_id) if home_id else None


def sees_reasons(db: DbSession, user: User, character: Character) -> bool:
    """Staff of its home troupe who change allowances see why a background was
    lowered; its own player only if staff show them."""
    if character.kind == "pc" and character.player_id == user.id:
        return False
    home = home_of(db, character)
    return home is not None and may(
        user, troupe_role(db, user, home), TroupeAction.ADJUST_ALLOWANCES, home
    )


def background_changes(db: DbSession, character: Character, user: User) -> list[BackgroundNowOut]:
    staff = sees_reasons(db, user, character)
    return [
        BackgroundNowOut(
            trait=c.trait,
            detail=c.detail,
            rating=c.rating,
            now=c.now,
            changes=[
                BackgroundChangeOut(
                    id=change.id,
                    source=change.source,
                    delta=change.delta + held.returned,
                    starts_at=change.starts_at,
                    ends_at=held.ends_at,
                    games_left=held.games_left,
                    recovery=change.recovery,
                    reason=change.reason if staff or change.reason_shown else None,
                    reason_shown=change.reason_shown,
                )
                for change, held in c.changes
            ],
        )
        for c in downtime_effects.changed(db, character)
    ]


def examining_out(db: DbSession, item: WorkItem) -> ExaminingOut | None:
    letter = letter_examinations.examining(db, item)
    if letter is None:
        return None
    return ExaminingOut(
        letter_id=letter.id,
        subject=letter.subject,
        shown_sender=letters.shown_sender(letter),
        sender_name=letter.sender_name,
        forged_as=letter.forged_as_name,
        found=bool(letter_examinations.from_response(db, item.response.id)),
    )


def effects_out(db: DbSession, item: WorkItem, troupe: Troupe) -> ResponseEffectsOut:
    overtaxed = downtime_effects.overtaxed_now(db, item.character)
    return ResponseEffectsOut(
        applied=[AppliedOut(**vars(a)) for a in downtime_effects.applied(db, item)],
        targets=[
            EffectTargetOut(id=c.id, name=c.name)
            for c in downtime_effects.target_choices(db, troupe)
        ],
        indirect_cost=downtime_effects.indirect_cost(db, item),
        recovering=overtaxed is not None,
        halved=overtaxed is not None and overtaxed.halved_by_response_id is not None,
        letter_awards=[
            LetterAwardChoiceOut(kind=k, name=letter_awards.OFFERS[k].name)
            for k in letter_awards.offered(troupe)
        ],
        examining=examining_out(db, item),
    )


def staff_item(db: DbSession, user: User, response_id: uuid.UUID) -> tuple[WorkItem, Troupe]:
    """A response, for storytellers and assistants, who change allowances."""
    item, troupe = response_item(db, user, response_id)
    require_troupe_action(db, user, troupe, TroupeAction.ADJUST_ALLOWANCES)
    return item, troupe


@router.get("/responses/{response_id}/effects")
def read_effects(response_id: uuid.UUID, db: DbSession, user: CurrentUser) -> ResponseEffectsOut:
    """What staff have applied from this response, and what they can."""
    item, troupe = staff_item(db, user, response_id)
    return effects_out(db, item, troupe)


@router.post("/responses/{response_id}/effects")
def apply_effect(
    response_id: uuid.UUID, body: EffectIn, db: DbSession, user: CurrentUser
) -> ResponseEffectsOut:
    item, troupe = staff_item(db, user, response_id)
    lowering = Lowering(**body.lowered.model_dump()) if body.lowered else None
    downtime_effects.apply(
        db, user, troupe, item, body.kind, body.character_id, lowering, body.award, body.finding
    )
    db.commit()
    return effects_out(db, item, troupe)


@router.delete("/responses/{response_id}/effects/{effect_id}")
def remove_effect(
    response_id: uuid.UUID, effect_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> ResponseEffectsOut:
    item, troupe = staff_item(db, user, response_id)
    downtime_effects.remove(db, user, troupe, item, effect_id)
    db.commit()
    return effects_out(db, item, troupe)


@router.get("/characters/{character_id}/background-changes")
def read_background_changes(
    character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[BackgroundNowOut]:
    """The character's backgrounds raised or lowered for now, for its sheet."""
    return background_changes(db, visible_character(db, user, character_id), user)


def lowering_staff(db: DbSession, user: User, character_id: uuid.UUID) -> tuple[Character, Troupe]:
    """A character, for the storytellers and assistants of its home troupe, who lower
    its backgrounds."""
    character = visible_character(db, user, character_id)
    home = home_of(db, character)
    if home is None:
        raise unprocessable("Only a character with a home troupe has its backgrounds lowered.")
    require_troupe_action(db, user, home, TroupeAction.ADJUST_ALLOWANCES)
    return character, home


@router.get("/characters/{character_id}/background-lowering")
def read_lower_choices(
    character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[LowerChoiceOut]:
    """The backgrounds staff can lower, each with its rating now."""
    character, _ = lowering_staff(db, user, character_id)
    return [LowerChoiceOut(**vars(c)) for c in lowered_backgrounds.choices(db, character)]


@router.post("/characters/{character_id}/background-changes")
def lower_background(
    character_id: uuid.UUID, body: LowerIn, db: DbSession, user: CurrentUser
) -> list[BackgroundNowOut]:
    """Staff lower one of the character's backgrounds for a while."""
    character, home = lowering_staff(db, user, character_id)
    lowered_backgrounds.lower(db, user, character, home, **body.model_dump())
    db.commit()
    return background_changes(db, character, user)


@router.post("/characters/{character_id}/background-changes/{change_id}/give-back")
def give_back_background(
    character_id: uuid.UUID, change_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[BackgroundNowOut]:
    """Staff give a lowered background's dots back now."""
    character, _ = lowering_staff(db, user, character_id)
    change = db.get(BackgroundChange, change_id)
    if change is None or change.character_id != character.id:
        raise unprocessable("No such change on this character.")
    lowered_backgrounds.give_back(db, user, change)
    db.commit()
    return background_changes(db, character, user)
