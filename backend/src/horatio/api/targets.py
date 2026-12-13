"""Downtime actions aimed at characters, for the storytellers and assistant
storytellers who resolve them (horatio.targets)."""

import uuid

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from horatio import identity_investigations, responses, targets
from horatio.api.downtimes import staff_cycle
from horatio.api.responses import (
    InvestigationOut,
    PairOut,
    WorkItemOut,
    item_out,
    pair_out,
    response_item,
    summary_out,
)
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import Character
from horatio.permissions import TroupeAction, require_troupe_action

router = APIRouter(tags=["targets"])


class AimedOut(BaseModel):
    """One action aimed at a character."""

    response_id: uuid.UUID
    character_id: uuid.UUID
    character_name: str
    question: str
    answer: str
    # Who else it is aimed at.
    also: list[str]
    # cancel | observe
    counter: str | None
    # The target's Haven has Location, so it costs two actions unless it isn't
    # against them.
    located: bool
    not_against: bool
    # A Cancel or Observe: the target's action staff paired it with.
    paired: PairOut | None
    status: str
    # Counted as investigating one of this character's Alternate Identities (#1376).
    investigation: InvestigationOut | None = None


class TargetOut(BaseModel):
    character_id: uuid.UUID
    character_name: str
    actions: list[AimedOut]
    # Its own actions this cycle, to pair a Cancel or Observe with.
    own: list[PairOut]


class UnlinkedOut(BaseModel):
    """An action aimed at someone not listed, in its player's words, whom staff
    haven't linked to a character yet (#1362)."""

    response_id: uuid.UUID
    character_id: uuid.UUID
    character_name: str
    question: str
    answer: str
    words: str
    status: str


class LinkableOut(BaseModel):
    """A character of the troupe staff can link someone not listed to."""

    id: uuid.UUID
    name: str
    npc: bool


class LinkIn(BaseModel):
    # The player's words for whom it is aimed at, as they named them.
    words: str
    # The character they mean; None to undo the link.
    character_id: uuid.UUID | None


class NotAgainstIn(BaseModel):
    not_against: bool


class PairingIn(BaseModel):
    # The target's action, by its response; None to undo the pairing.
    response_id: uuid.UUID | None


class InvestigationIn(BaseModel):
    """Count an action as investigating one of its target's Alternate Identities."""

    # A character the action is aimed at.
    target_id: uuid.UUID
    # The identity by its name on the target's sheet ("" for one held without a
    # name); None for no identity: there's nothing to find.
    identity: str | None
    actions: int = Field(ge=1, le=identity_investigations.MOST_ACTIONS)


class IdentityTestIn(BaseModel):
    # holds | broken
    result: str


class IdentityChoiceOut(BaseModel):
    name: str
    dots: int


class InvestigationTargetOut(BaseModel):
    """A character an action is aimed at, with the identities it could be counted
    against."""

    character_id: uuid.UUID
    character_name: str
    identities: list[IdentityChoiceOut]


@router.get("/cycles/{cycle_id}/aimed")
def aimed(cycle_id: uuid.UUID, db: DbSession, user: CurrentUser) -> list[TargetOut]:
    """Each character the cycle's submitted actions are aimed at, by name, with those
    actions: who, which question, and the answer."""
    cycle, _ = staff_cycle(db, user, cycle_id, TroupeAction.ASSIGN_RESPONSES)
    found = targets.by_target(db, cycle)
    names = targets.names_of(db, [a.item.answer.structured for t in found for a in t.actions])
    counts = identity_investigations.counts_on(
        db, {a.item.response.id for t in found for a in t.actions}
    )
    summaries = {
        response_id: summary_out(db, identity_investigations.summarise(db, c), response_id)
        for response_id, c in counts.items()
    }
    return [
        TargetOut(
            character_id=t.character.id,
            character_name=t.character.name,
            actions=[
                AimedOut(
                    response_id=a.item.response.id,
                    character_id=a.item.character.id,
                    character_name=a.item.character.name,
                    question=a.item.question.prompt,
                    answer=a.item.answer.body,
                    also=[
                        names.get(other, "?")
                        for other in targets.staff_targets(a.item.answer.structured)
                        if other != t.character.id
                    ]
                    + [
                        f"“{w}”"
                        for w in targets.named(a.item.answer.structured)
                        if w not in targets.links(a.item.answer.structured)
                    ],
                    counter=targets.counter_of(a.item.answer.structured),
                    located=a.located,
                    not_against=a.item.answer.not_against,
                    paired=pair_out(a.paired) if a.paired else None,
                    status=a.item.response.status,
                    investigation=(
                        summaries[a.item.response.id]
                        if a.item.response.id in summaries
                        and counts[a.item.response.id].target_id == t.character.id
                        else None
                    ),
                )
                for a in t.actions
            ],
            own=[pair_out(i) for i in t.own if targets.counter_of(i.answer.structured) is None],
        )
        for t in found
    ]


@router.get("/cycles/{cycle_id}/aimed/unlinked")
def aimed_unlinked(cycle_id: uuid.UUID, db: DbSession, user: CurrentUser) -> list[UnlinkedOut]:
    """The cycle's submitted actions aimed at someone not listed whom staff haven't
    linked to a character yet."""
    cycle, _ = staff_cycle(db, user, cycle_id, TroupeAction.ASSIGN_RESPONSES)
    return [
        UnlinkedOut(
            response_id=u.item.response.id,
            character_id=u.item.character.id,
            character_name=u.item.character.name,
            question=u.item.question.prompt,
            answer=u.item.answer.body,
            words=u.words,
            status=u.item.response.status,
        )
        for u in targets.unlinked(db, cycle)
    ]


@router.get("/cycles/{cycle_id}/aimed/linkable")
def aimed_linkable(cycle_id: uuid.UUID, db: DbSession, user: CurrentUser) -> list[LinkableOut]:
    """Whom staff can link someone not listed to: every character in the troupe now,
    listed or not."""
    cycle, _ = staff_cycle(db, user, cycle_id, TroupeAction.ASSIGN_RESPONSES)
    return [
        LinkableOut(id=c.id, name=c.name, npc=c.kind == "npc")
        for c in targets.linkable(db, cycle.troupe_id)
    ]


@router.put("/responses/{response_id}/named-link")
def set_named_link(
    response_id: uuid.UUID, body: LinkIn, db: DbSession, user: CurrentUser
) -> WorkItemOut:
    """Link someone not listed an action is aimed at to the character they are. Its
    player never learns of it."""
    item, troupe = response_item(db, user, response_id)
    require_troupe_action(db, user, troupe, TroupeAction.ASSIGN_RESPONSES)
    character = db.get(Character, body.character_id) if body.character_id else None
    if body.character_id and character is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such character.")
    targets.link(db, user, item, troupe, body.words, character)
    db.commit()
    return item_out(db, item, running=True)


@router.put("/responses/{response_id}/not-against")
def set_not_against(
    response_id: uuid.UUID, body: NotAgainstIn, db: DbSession, user: CurrentUser
) -> WorkItemOut:
    """Say the action isn't against those it is aimed at, such as a friendly visit,
    so a Haven's Location doesn't double it; or that it is after all."""
    item, troupe = response_item(db, user, response_id)
    require_troupe_action(db, user, troupe, TroupeAction.ASSIGN_RESPONSES)
    targets.set_not_against(db, user, item, troupe, body.not_against)
    db.commit()
    return item_out(db, item, running=True)


@router.put("/responses/{response_id}/pairing")
def set_pairing(
    response_id: uuid.UUID, body: PairingIn, db: DbSession, user: CurrentUser
) -> WorkItemOut:
    """Pair a Cancel or Observe with the action of its target's it works on."""
    item, troupe = response_item(db, user, response_id)
    require_troupe_action(db, user, troupe, TroupeAction.ASSIGN_RESPONSES)
    paired = responses.item_for(db, body.response_id) if body.response_id else None
    if body.response_id and paired is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such response.")
    targets.pair(db, user, item, troupe, paired)
    db.commit()
    return item_out(db, item, running=True)


# --- investigating an Alternate Identity (#1376) ----------------------------------------------


def running_item(db: DbSession, user: CurrentUser, response_id: uuid.UUID):
    item, troupe = response_item(db, user, response_id)
    require_troupe_action(db, user, troupe, TroupeAction.ASSIGN_RESPONSES)
    return item, troupe


@router.get("/responses/{response_id}/investigation/targets")
def investigation_targets(
    response_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[InvestigationTargetOut]:
    """Whom the action could be counted as investigating: the characters it is aimed
    at, each with its Alternate Identities."""
    item, _ = running_item(db, user, response_id)
    ids = targets.staff_targets(item.answer.structured)
    found = {c.id: c for c in db.scalars(select(Character).where(Character.id.in_(ids)))}
    return [
        InvestigationTargetOut(
            character_id=c.id,
            character_name=c.name,
            identities=[
                IdentityChoiceOut(name=name, dots=dots)
                for name, dots in identity_investigations.dots_of(db, c).items()
            ],
        )
        for c in (found[i] for i in ids if i in found)
    ]


@router.put("/responses/{response_id}/investigation")
def set_investigation(
    response_id: uuid.UUID, body: InvestigationIn, db: DbSession, user: CurrentUser
) -> WorkItemOut:
    """Count the action as investigating one of its target's Alternate Identities, or
    none, for a number of actions (Vol. II Issue 1 p. 88). No player learns of it."""
    item, troupe = running_item(db, user, response_id)
    identity_investigations.count(
        db, user, item, troupe, body.target_id, body.identity, body.actions
    )
    db.commit()
    return item_out(db, item, running=True)


@router.delete("/responses/{response_id}/investigation")
def remove_investigation(response_id: uuid.UUID, db: DbSession, user: CurrentUser) -> WorkItemOut:
    """The action doesn't count toward an investigation after all."""
    item, troupe = running_item(db, user, response_id)
    identity_investigations.uncount(db, user, item, troupe)
    db.commit()
    return item_out(db, item, running=True)


@router.post("/responses/{response_id}/identity-test")
def record_identity_test(
    response_id: uuid.UUID, body: IdentityTestIn, db: DbSession, user: CurrentUser
) -> WorkItemOut:
    """Record the Storyteller's secret test: the cover holds, or it's broken. It uses
    up the actions counted toward the investigation."""
    item, troupe = running_item(db, user, response_id)
    identity_investigations.test(db, user, item, troupe, body.result)
    db.commit()
    return item_out(db, item, running=True)


@router.delete("/responses/{response_id}/identity-test")
def undo_identity_test(response_id: uuid.UUID, db: DbSession, user: CurrentUser) -> WorkItemOut:
    """Undo the test recorded on this response: the actions it used up count again."""
    item, troupe = running_item(db, user, response_id)
    identity_investigations.undo_test(db, user, item, troupe)
    db.commit()
    return item_out(db, item, running=True)
