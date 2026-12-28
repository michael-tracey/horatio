"""A troupe's connectors, and how each cycle's deliveries went on each channel."""

import uuid
from datetime import datetime
from typing import Any, Literal

from fastapi import HTTPException, status
from pydantic import BaseModel
from sqlalchemy import select

from horatio import audit, delivery, responses
from horatio.api.downtimes import staff_cycle, staff_troupe
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.connectors import CONNECTORS
from horatio.db import waiting
from horatio.models import (
    Character,
    CycleParticipant,
    Delivery,
    DowntimeCycle,
    Quest,
    Submission,
    Troupe,
    TroupeConnector,
    User,
)
from horatio.permissions import TroupeAction, acting_as_custodian

router = APIRouter(tags=["connectors"])


class ConnectorOut(BaseModel):
    kind: str
    name: str
    # Why this server cannot use it (it is not set up), in plain words, or None.
    unavailable: str | None
    # The server settings it still needs, named only to the custodian, who can set
    # them; empty for anyone else, and once it is set up.
    needs: list[str]
    enabled: bool
    mode: Literal["full", "alert"]
    test_mode: bool
    settings: dict[str, Any]


class ConnectorChange(BaseModel):
    enabled: bool
    mode: Literal["full", "alert"] = "alert"
    test_mode: bool = False
    settings: dict[str, Any] = {}


# Said when another storyteller connected or disconnected a server while Discord was asked.
SERVER_CHANGED = "The troupe's Discord server has just been changed. Try again."


def connector_row(
    db: DbSession, troupe_id: uuid.UUID, kind: str, *, lock: bool = False
) -> TroupeConnector | None:
    query = select(TroupeConnector).where(
        TroupeConnector.troupe_id == troupe_id, TroupeConnector.kind == kind
    )
    return db.scalar(query.with_for_update() if lock else query)


def connectors_out(db: DbSession, troupe_id: uuid.UUID, user: User) -> list[ConnectorOut]:
    found: list[ConnectorOut] = []
    for kind, connector in sorted(CONNECTORS.items()):
        row = connector_row(db, troupe_id, kind)
        unavailable = connector.unavailable()
        found.append(
            ConnectorOut(
                kind=kind,
                name=connector.name,
                unavailable=unavailable,
                needs=list(connector.needs) if unavailable and acting_as_custodian(user) else [],
                enabled=row.enabled if row else False,
                mode=row.mode if row else "alert",  # type: ignore[arg-type]  # checked by the database
                test_mode=row.test_mode if row else False,
                settings=row.settings if row else {},
            )
        )
    return found


@router.get("/troupes/{troupe_id}/connectors")
def list_connectors(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> list[ConnectorOut]:
    """The connectors this server offers, as the troupe has set them up. In-app
    delivery is always on and is not listed."""
    staff_troupe(db, user, troupe_id, TroupeAction.DELIVER_RESPONSES)
    return connectors_out(db, troupe_id, user)


@router.put("/troupes/{troupe_id}/connectors/{kind}")
def change_connector(
    troupe_id: uuid.UUID, kind: str, body: ConnectorChange, db: DbSession, user: CurrentUser
) -> ConnectorOut:
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_CONNECTORS)
    connector = CONNECTORS.get(kind)
    if connector is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such connector.")
    if body.enabled and (reason := connector.unavailable()) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, reason)
    row = connector_row(db, troupe.id, kind)
    before = row.settings if row else {}
    try:
        connector.check_settings(body.settings, before)
        with waiting(db):
            connector.verify(body.settings, before)
        # Asked again, and set against what is stored now: either may have changed.
        troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_CONNECTORS)
        row = connector_row(db, troupe.id, kind, lock=True)
        now = row.settings if row else {}
        if now.get("guild_id") != before.get("guild_id"):
            raise HTTPException(status.HTTP_409_CONFLICT, SERVER_CHANGED)
        settings = connector.check_settings(body.settings, now)
    except ValueError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from None
    if row is None:
        row = TroupeConnector(troupe_id=troupe.id, kind=kind, settings={})
        db.add(row)
    row.enabled = body.enabled
    row.mode = body.mode
    row.test_mode = body.test_mode
    row.settings = settings
    audit.record(
        db,
        user,
        "connector.changed",
        troupe_id=troupe.id,
        connector=connector.name,
        state=("on, in test mode" if body.test_mode else "on") if body.enabled else "off",
    )
    db.commit()
    return next(c for c in connectors_out(db, troupe.id, user) if c.kind == kind)


# --- delivery status ---------------------------------------------------------------------


class DeliveryOut(BaseModel):
    id: uuid.UUID
    channel: str
    # "cancelled": never sent, as its player turned off the character's own Discord
    # channel while it waited (#1134).
    status: Literal["pending", "sent", "failed", "cancelled"]
    test_mode: bool
    attempts: int
    last_error: str | None
    sent_at: datetime | None
    next_attempt_at: datetime | None
    # Who marked it sent by hand, if anyone did.
    marked_by: str | None


class ParticipantDeliveries(BaseModel):
    character_id: uuid.UUID
    character_name: str
    # Responses written, with the feeding answer for a character who feeds, of all
    # there are to write.
    answered: int
    to_answer: int
    # Delivered in Horatio; changed since, from responses written or changed after;
    # and whether it has anything its player has not had (first results, or a change).
    delivered: bool
    changed: bool
    due: bool
    # The latest delivery on each channel; a channel with none is missing.
    deliveries: dict[str, DeliveryOut]
    # The connectors on, outside test mode, with nowhere to send this character's
    # results (Discord, with no channel chosen), to warn about before delivering.
    unreachable: list[str]
    # The connectors on, outside test mode, whose posts to the character's own
    # channel its player turned off (Discord, #1077): nothing goes there.
    turned_off: list[str] = []
    # The connectors on that have had its results only in test mode, waiting to be
    # sent to its player (horatio.delivery.test_only).
    test_only: list[str]


class DeliveryStatus(BaseModel):
    # In-app first, then each of the troupe's connectors that is on.
    channels: list[str]
    # Those of them in test mode.
    testing: list[str]
    participants: list[ParticipantDeliveries]


@router.get("/cycles/{cycle_id}/deliveries")
def cycle_deliveries(cycle_id: uuid.UUID, db: DbSession, user: CurrentUser) -> DeliveryStatus:
    """Each submission against each channel: how ready it is, and how its delivery
    went."""
    cycle, troupe = staff_cycle(db, user, cycle_id, TroupeAction.DELIVER_RESPONSES)
    rows = responses.readiness(db, cycle)
    deliveries = db.scalars(
        select(Delivery)
        .where(Delivery.submission_id.in_([r.submission.id for r in rows]))
        .order_by(Delivery.created_at, Delivery.id)
    ).all()
    names = {
        user_id: name
        for user_id, name in db.execute(
            select(User.id, User.display_name).where(
                User.id.in_([d.marked_by for d in deliveries if d.marked_by])
            )
        )
    }
    latest: dict[tuple[uuid.UUID | None, str], Delivery] = {}
    for d in deliveries:
        latest[(d.submission_id, d.channel)] = d
    on = delivery.enabled_connectors(db, troupe.id)
    channels = ["horatio", *[c.kind for c in on]]
    channels += sorted({d.channel for d in deliveries} - set(channels))
    tested = delivery.test_only(db, [r.submission.id for r in rows], on)
    unreachable: dict[uuid.UUID, list[str]] = {}
    for connector in on:
        if connector.test_mode:
            continue
        missing = CONNECTORS[connector.kind].unreachable(
            connector.settings, [r.character.id for r in rows]
        )
        for character_id in missing:
            unreachable.setdefault(character_id, []).append(connector.kind)
    off = delivery.turned_off(db, on, [r.character.id for r in rows])
    return DeliveryStatus(
        channels=channels,
        testing=[c.kind for c in on if c.test_mode],
        participants=[
            ParticipantDeliveries(
                character_id=r.character.id,
                character_name=r.character.name,
                answered=r.answered,
                to_answer=r.to_answer,
                delivered=r.last is not None,
                changed=r.changed,
                due=r.due,
                deliveries={
                    channel: delivery_out(d, names)
                    for channel in channels
                    if (d := latest.get((r.submission.id, channel))) is not None
                },
                unreachable=unreachable.get(r.character.id, []),
                turned_off=off.get(r.character.id, []),
                test_only=tested.get(r.submission.id, []),
            )
            for r in rows
        ],
    )


def delivery_out(d: Delivery, names: dict[uuid.UUID, str]) -> DeliveryOut:
    return DeliveryOut(
        id=d.id,
        channel=d.channel,
        status=d.status,  # type: ignore[arg-type]  # checked by the database
        test_mode=d.test_mode,
        attempts=d.attempts,
        last_error=d.last_error,
        sent_at=d.sent_at,
        next_attempt_at=d.next_attempt_at,
        marked_by=names.get(d.marked_by) if d.marked_by else None,
    )


def staff_delivery(
    db: DbSession, user: User, delivery_id: uuid.UUID
) -> tuple[Delivery, Troupe, Character]:
    found = db.execute(
        select(Delivery, DowntimeCycle, Character)
        .join(Submission, Delivery.submission_id == Submission.id)
        .join(CycleParticipant, Submission.participant_id == CycleParticipant.id)
        .join(DowntimeCycle, CycleParticipant.cycle_id == DowntimeCycle.id)
        .join(Character, CycleParticipant.character_id == Character.id)
        .where(Delivery.id == delivery_id)
        .with_for_update(of=Delivery)
    ).first()
    if found is not None:
        d, cycle, character = found
        troupe = staff_troupe(db, user, cycle.troupe_id, TroupeAction.DELIVER_RESPONSES)
        return d, troupe, character
    # A quest's news (horatio.quests).
    quest_found = db.execute(
        select(Delivery, Quest, Character)
        .join(Quest, Delivery.quest_id == Quest.id)
        .join(Character, Delivery.character_id == Character.id)
        .where(Delivery.id == delivery_id)
        .with_for_update(of=Delivery)
    ).first()
    if quest_found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such delivery.")
    d, quest, character = quest_found
    troupe = staff_troupe(db, user, quest.troupe_id, TroupeAction.MANAGE_QUESTS)
    return d, troupe, character


@router.post("/deliveries/{delivery_id}/retry")
def retry_delivery(delivery_id: uuid.UUID, db: DbSession, user: CurrentUser) -> DeliveryOut:
    d, troupe, character = staff_delivery(db, user, delivery_id)
    if d.status != "failed":
        raise HTTPException(status.HTTP_409_CONFLICT, "Only a failed delivery can be retried.")
    delivery.retry(d)
    audit.record(
        db,
        user,
        "delivery.retried",
        troupe_id=troupe.id,
        character_id=character.id,
        channel=d.channel,
    )
    db.commit()
    return delivery_out(d, {})


@router.post("/deliveries/{delivery_id}/mark-sent")
def mark_delivery_sent(delivery_id: uuid.UUID, db: DbSession, user: CurrentUser) -> DeliveryOut:
    d, troupe, character = staff_delivery(db, user, delivery_id)
    if d.status == "sent":
        raise HTTPException(status.HTTP_409_CONFLICT, "That delivery was already sent.")
    if d.status == "cancelled":
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "That delivery was cancelled: its player turned off the character's own channel.",
        )
    delivery.mark_sent(d, user)
    audit.record(
        db,
        user,
        "delivery.marked_sent",
        troupe_id=troupe.id,
        character_id=character.id,
        channel=d.channel,
    )
    db.commit()
    return delivery_out(d, {user.id: user.display_name})
