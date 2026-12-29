"""Asking a busy character for a conversation (#1508, horatio.conversations): the
request waits, and the busy character's player decides what to do with it.

**Busy.** A character in as many open conversations as it may be, or waiting after
one ended (#1507). Asked for by a player as their character, or by whoever an NPC is
assigned to as the NPC, the conversation isn't refused: it is asked for (`ASKING`),
with a `ConversationRequest`, and each busy character's player (or whoever it is
assigned to) is told, through the bell and, as they chose, push, email or Discord
(horatio.notifications). Staff acting as staff never ask, so a request they make on
characters' behalf is refused as before. Where the troupe approves conversations, its
storytellers approve first, and then it waits.

**Answering.** For each busy character, its player:
- **joins now**: one of its conversations goes on hold, if it is at its limit
  (horatio.conversation_holding), and once every busy character has joined, the
  conversation opens, as any does;
- **keeps it waiting**: it stays waiting, to join later;
- **turns it away**: the request ends, and its conversation goes (or stays closed, if
  it was asked for again). Its asker can ask again without them, and can **leave
  word**: a short message of the request's own, which the busy player reads with it.
  It is never a letter.

The asker sees it as waiting, is told when it is joined or turned away, and can
withdraw it. Unanswered for the troupe's hours (24 by default) it **lapses**, at the
worker's slow round (`lapse_due`).

**The log.** Each request is kept: who asked whom, when, and what happened, with any
word left. The players of the asking and the asked characters see their own; the
troupe's running staff see every one, for consequences in the story.
"""

import uuid
from collections.abc import Sequence
from datetime import datetime, timedelta

from fastapi import HTTPException, status
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from horatio import audit, conversation_holding, conversations
from horatio.models import (
    Character,
    Conversation,
    ConversationMember,
    ConversationRequest,
    ConversationRequestAnswer,
    Troupe,
    User,
)
from horatio.notifications import notify

# Where a request stands.
WAITING, JOINED, TURNED_AWAY, LAPSED, WITHDRAWN = (
    "waiting",
    "joined",
    "turned_away",
    "lapsed",
    "withdrawn",
)
# The longest word an asker leaves: a short message.
WORD_LIMIT = 500
# How many requests the troupe's log shows.
SHOWN = 500


def answers_of(db: Session, request: ConversationRequest) -> list[ConversationRequestAnswer]:
    return sorted(
        db.scalars(
            select(ConversationRequestAnswer).where(
                ConversationRequestAnswer.request_id == request.id
            )
        ),
        key=lambda a: (a.character_name.casefold(), str(a.character_id)),
    )


def waiting_for(db: Session, conversation: Conversation) -> ConversationRequest | None:
    """The request waiting for the conversation's busy characters, if one is."""
    return db.scalar(
        select(ConversationRequest).where(
            ConversationRequest.conversation_id == conversation.id,
            ConversationRequest.state == WAITING,
        )
    )


def players_of(
    db: Session, conversation: Conversation, character_id: uuid.UUID | None
) -> list[uuid.UUID]:
    """Who answers for a character in it: its player, or those it is assigned to."""
    return [
        u
        for u, mine in conversations.people(db, conversation).items()
        if character_id in {c.id for c in mine}
    ]


def page_for(request: ConversationRequest) -> str:
    """Where its asker reads it once it has ended: its character's conversations."""
    if request.asked_as_id is not None:
        return f"/characters/{request.asked_as_id}/conversations"
    return "/characters"


# --- asking -----------------------------------------------------------------------------------


def start(
    db: Session,
    actor: User,
    conversation: Conversation,
    asked_as: Character,
    busy: Sequence[Character],
    *,
    approved: bool = False,
) -> ConversationRequest:
    """The conversation waits for its busy characters: each one's player is told.
    Called as it is asked for, or approved. Commits nothing."""
    troupe = db.get_one(Troupe, conversation.troupe_id)
    hours = int(conversations.rules_of(troupe)["lapse_hours"])
    at = conversations.now()
    characters = conversations.characters_of(db, conversation)
    request = ConversationRequest(
        troupe_id=troupe.id,
        conversation_id=conversation.id,
        title=conversations.title_of(db, conversation),
        names=conversations.listed([c.name for c in characters]),
        asked_by_id=actor.id,
        asked_as_id=asked_as.id,
        asked_as_name=asked_as.name,
        asked_at=at,
        lapses_at=at + timedelta(hours=hours),
        state=WAITING,
    )
    db.add(request)
    db.flush()
    for character in busy:
        db.add(
            ConversationRequestAnswer(
                request_id=request.id, character_id=character.id, character_name=character.name
            )
        )
    db.flush()
    busy_names = conversations.listed([c.name for c in busy])
    audit.record(
        db,
        actor,
        "conversation.waiting",
        troupe_id=troupe.id,
        character_id=asked_as.id,
        names=request.names,
        busy=busy_names,
        busy_are="is" if len(busy) == 1 else "are",
    )
    if approved:
        notify(
            db,
            [actor.id],
            "conversation.approved",
            f"The storytellers approved your conversation between {request.names}:"
            f" {busy_names} {'is' if len(busy) == 1 else 'are'} busy, so it waits for them to"
            " join it.",
            conversations.page_of(conversation),
            troupe_id=troupe.id,
            character_id=asked_as.id,
        )
    for character in busy:
        for user_id in players_of(db, conversation, character.id):
            if user_id == actor.id:
                continue
            person = db.get(User, user_id)
            if person is None:
                continue
            notify(
                db,
                [user_id],
                "conversation.waiting",
                f"{asked_as.name} asks {character.name} for a private conversation, and"
                f" {character.name} is busy: join now, keep it waiting, or turn it away. It"
                f" lapses on {conversations.when(person, request.lapses_at)}.",
                conversations.page_of(conversation),
                troupe_id=troupe.id,
                character_id=character.id,
            )
    return request


# --- answering ---------------------------------------------------------------------------------


def live(db: Session, request: ConversationRequest) -> Conversation:
    """Its conversation, locked, while the request waits; refused once it has ended."""
    conversation = (
        db.get(Conversation, request.conversation_id, with_for_update=True)
        if request.conversation_id
        else None
    )
    if (
        request.state != WAITING
        or conversation is None
        or conversation.state != conversations.ASKING
    ):
        raise conversations.conflict("This request isn't waiting any more.")
    return conversation


def open_answers(
    db: Session, user: User, request: ConversationRequest, conversation: Conversation
) -> list[ConversationRequestAnswer]:
    """The answers still to give that are `user`'s: for their characters it waits for."""
    mine = {c.id for c in conversations.people(db, conversation).get(user.id, [])}
    return [
        a
        for a in answers_of(db, request)
        if a.answer == WAITING and a.character_id is not None and a.character_id in mine
    ]


def answer_for(
    db: Session,
    user: User,
    request: ConversationRequest,
    conversation: Conversation,
    character_id: uuid.UUID | None,
) -> ConversationRequestAnswer:
    found = open_answers(db, user, request, conversation)
    if character_id is not None:
        found = [a for a in found if a.character_id == character_id]
    if not found:
        raise conversations.forbidden(
            "Only the players of the busy characters it waits for answer it."
        )
    return found[0]


def hold_choices(db: Session, character: Character, but: Conversation) -> list[Conversation]:
    """The conversations the character could put on hold to join: those it is in that
    are open, not on hold and not closing (one idle may be), but `but`."""
    inside = select(ConversationMember.conversation_id).where(
        ConversationMember.character_id == character.id,
        ConversationMember.left_at.is_(None),
    )
    return sorted(
        db.scalars(
            select(Conversation).where(
                Conversation.id.in_(inside),
                Conversation.id != but.id,
                Conversation.state == conversations.MADE,
                Conversation.held_at.is_(None),
                or_(
                    Conversation.closing_at.is_(None),
                    Conversation.closing_reason == conversations.IDLE,
                ),
            )
        ),
        key=lambda c: c.last_active_at or c.made_at or c.asked_at,
        reverse=True,
    )


def needs_hold(db: Session, troupe: Troupe, character: Character) -> tuple[bool, int]:
    """Whether the character must put a conversation on hold to join, and its limit."""
    parts = conversations.rules_of(troupe)
    most = conversations.most_open_for(db, troupe.id, parts, [character.id])[character.id]
    return conversations.open_count(db, [character.id]).get(character.id, 0) >= most, most


def join(
    db: Session,
    actor: User,
    request: ConversationRequest,
    character_id: uuid.UUID | None,
    hold_id: uuid.UUID | None,
) -> None:
    """Join now, as a busy character: one of its conversations goes on hold, chosen,
    when it is in as many open conversations as it may be. Once every busy character
    has joined, the conversation opens. Commits nothing; raises HTTPException."""
    conversation = live(db, request)
    answer = answer_for(db, actor, request, conversation, character_id)
    character = db.get_one(Character, answer.character_id)
    troupe = db.get_one(Troupe, conversation.troupe_id)
    until = conversations.cooling(db, troupe, [character.id])
    if until:
        raise conversations.conflict(
            f"{conversations.busy_words(actor, [character], until)} Keep it waiting, and join"
            " once that is over."
        )
    full, most = needs_hold(db, troupe, character)
    if most == 0:
        raise conversations.conflict(
            f"{character.name} can't be in a conversation in {troupe.name} now."
        )
    held: Conversation | None = None
    if hold_id is not None:
        held = next((c for c in hold_choices(db, character, conversation) if c.id == hold_id), None)
        if held is None:
            raise HTTPException(
                status.HTTP_404_NOT_FOUND,
                f"{character.name} has no open conversation like that to put on hold.",
            )
        count = conversations.open_count(db, [character.id]).get(character.id, 0)
        if count - 1 >= most:
            raise conversations.conflict(
                f"{character.name} is in more open conversations than {troupe.name} allows"
                f" ({most}), even with one on hold: end one first."
            )
        db.refresh(held, with_for_update=True)
        conversation_holding.hold(db, actor, held, character)
    elif full:
        raise conversations.conflict(
            f"{character.name} is in as many open conversations as {troupe.name} allows"
            f" ({most}): choose one to put on hold."
        )
    at = conversations.now()
    answer.answer = JOINED
    answer.answered_by_id = actor.id
    answer.answered_at = at
    answer.held_id = held.id if held is not None else None
    db.flush()
    audit.record(
        db,
        actor,
        "conversation.joined",
        troupe_id=troupe.id,
        character_id=character.id,
        conversation=request.title,
        held=f", putting {conversations.title_of(db, held)} on hold" if held else "",
    )
    left = [a for a in answers_of(db, request) if a.answer != JOINED]
    still = conversations.listed([a.character_name for a in left])
    if left:
        notify(
            db,
            [request.asked_by_id],
            "conversation.joined",
            f"{character.name} joined your request for a private conversation with"
            f" {request.names}. It waits for {still}.",
            conversations.page_of(conversation),
            troupe_id=troupe.id,
            character_id=request.asked_as_id,
        )
        return
    open_now(db, actor, request, conversation, character)


def open_now(
    db: Session,
    actor: User,
    request: ConversationRequest,
    conversation: Conversation,
    character: Character,
) -> None:
    """Every busy character has joined: the conversation opens, as any does."""
    at = conversations.now()
    here = conversations.in_horatio(conversation)
    request.state = JOINED
    request.ended_at = at
    conversation.state = conversations.MADE if here else conversations.QUEUED
    conversation.due_at = None if here else at
    if here:
        conversation.made_at = at
    notify(
        db,
        [request.asked_by_id],
        "conversation.joined",
        f"{character.name} joined: your private conversation with {request.names} "
        + ("is open in Horatio." if here else "is made on Discord shortly."),
        conversations.page_of(conversation),
        troupe_id=conversation.troupe_id,
        character_id=request.asked_as_id,
    )
    if here:
        conversations.opened_in_horatio(db, conversation, actor, told=[request.asked_by_id])


def keep(
    db: Session, actor: User, request: ConversationRequest, character_id: uuid.UUID | None
) -> None:
    """Keep it waiting, to join later: it stays as it is, and lapses as it would."""
    conversation = live(db, request)
    answer = answer_for(db, actor, request, conversation, character_id)
    if answer.kept_at is not None:
        return
    answer.kept_at = conversations.now()
    answer.answered_by_id = actor.id
    audit.record(
        db,
        actor,
        "conversation.kept_waiting",
        troupe_id=conversation.troupe_id,
        character_id=answer.character_id,
        conversation=request.title,
        asker=request.asked_as_name,
    )


def turn_away(
    db: Session, actor: User, request: ConversationRequest, character_id: uuid.UUID | None
) -> None:
    """Turn it away: the request ends, its asker is told and can leave word, and can
    ask again without this character."""
    conversation = live(db, request)
    answer = answer_for(db, actor, request, conversation, character_id)
    at = conversations.now()
    answer.answer = TURNED_AWAY
    answer.answered_by_id = actor.id
    answer.answered_at = at
    request.state = TURNED_AWAY
    request.ended_at = at
    audit.record(
        db,
        actor,
        "conversation.turned_away",
        troupe_id=request.troupe_id,
        character_id=answer.character_id,
        conversation=request.title,
        asker=request.asked_as_name,
    )
    others = [
        u
        for a in answers_of(db, request)
        if a.id != answer.id
        for u in players_of(db, conversation, a.character_id)
        if u != actor.id
    ]
    notify(
        db,
        [request.asked_by_id],
        "conversation.turned_away",
        f"{answer.character_name} turned away your request for a private conversation with"
        f" {request.names}. You can leave word with the request, or ask again without"
        f" {answer.character_name}.",
        page_for(request),
        troupe_id=request.troupe_id,
        character_id=request.asked_as_id,
    )
    if others:
        notify(
            db,
            others,
            "conversation.turned_away",
            f"{answer.character_name} turned away {request.asked_as_name}'s request for a"
            f" private conversation with {request.names}, so it has ended.",
            page_for(request),
            troupe_id=request.troupe_id,
        )
    let_go(db, request, conversation)


def let_go(db: Session, request: ConversationRequest, conversation: Conversation) -> None:
    """Its request ended without it opening (`never_opened`)."""
    request.conversation_id = None if conversation.made_at is None else conversation.id
    db.flush()
    never_opened(db, conversation)


def never_opened(db: Session, conversation: Conversation) -> None:
    """A conversation asked for doesn't open: one never made is gone, so its characters
    can be asked for again; one asked for again stays closed."""
    if conversation.made_at is None:
        db.delete(conversation)
    else:
        conversation.state = conversations.CLOSED
        conversation.closed_at = conversation.closed_at or conversations.now()
        conversation.due_at = None
    db.flush()


def withdraw(db: Session, actor: User, request: ConversationRequest) -> None:
    """Its asker withdraws it while it waits: those it waited for are told."""
    if request.asked_by_id != actor.id:
        raise conversations.forbidden("Only whoever asked withdraws a request.")
    end_withdrawn(db, actor, request)


def end_withdrawn(db: Session, actor: User, request: ConversationRequest) -> None:
    """End a request as withdrawn: by its asker, or by the custodian as the character it
    was asked as leaves its player (horatio.npc_moves)."""
    conversation = live(db, request)
    at = conversations.now()
    request.state = WITHDRAWN
    request.ended_at = at
    audit.record(
        db,
        actor,
        "conversation.withdrawn",
        troupe_id=request.troupe_id,
        character_id=request.asked_as_id,
        conversation=request.title,
    )
    waiting = [
        u
        for a in answers_of(db, request)
        if a.answer == WAITING
        for u in players_of(db, conversation, a.character_id)
    ]
    if waiting:
        notify(
            db,
            waiting,
            "conversation.withdrawn",
            f"{request.asked_as_name} withdrew their request for a private conversation with"
            f" {request.names}.",
            "/characters",
            troupe_id=request.troupe_id,
        )
    let_go(db, request, conversation)


def ended_with(db: Session, conversation: Conversation) -> None:
    """Its conversation closed while the request waited (a character in it left, say):
    the request ends with it."""
    request = waiting_for(db, conversation)
    if request is not None:
        request.state = WITHDRAWN
        request.ended_at = conversations.now()


def leave_word(db: Session, actor: User, request: ConversationRequest, text: str) -> None:
    """Its asker leaves word once it was turned away: a short message of the request's
    own, never a letter, which the players of the characters who turned it away read
    with it. Once. Commits nothing; raises HTTPException."""
    if request.asked_by_id != actor.id:
        raise conversations.forbidden("Only whoever asked leaves word with a request.")
    if request.state != TURNED_AWAY:
        raise conversations.conflict("Word is left once a request is turned away.")
    if request.word is not None:
        raise conversations.conflict("You have left word with this request already.")
    text = text.strip()
    if not text:
        raise conversations.unprocessable("Write a few words first.")
    if len(text) > WORD_LIMIT:
        raise conversations.unprocessable(
            f"Word left with a request is short: at most {WORD_LIMIT} characters."
        )
    request.word = text
    request.word_at = conversations.now()
    audit.record(
        db,
        actor,
        "conversation.word_left",
        troupe_id=request.troupe_id,
        character_id=request.asked_as_id,
        conversation=request.title,
    )
    turned = [a for a in answers_of(db, request) if a.answer == TURNED_AWAY]
    for answer in turned:
        if answer.answered_by_id is None or answer.answered_by_id == actor.id:
            continue
        notify(
            db,
            [answer.answered_by_id],
            "conversation.word",
            f"{request.asked_as_name} left word with the request {answer.character_name}"
            f" turned away: “{text}”",
            f"/characters/{answer.character_id}/conversations"
            if answer.character_id
            else "/characters",
            troupe_id=request.troupe_id,
            character_id=answer.character_id,
        )


# --- lapsing ----------------------------------------------------------------------------------


def lapse_due(db: Session, at: datetime | None = None) -> int:
    """Lapse the requests nobody joined in the troupe's hours, each in its own
    transaction: its asker, and the players it still waited for, are told. Returns
    how many; commits."""
    at = at or conversations.now()
    ids = list(
        db.scalars(
            select(ConversationRequest.id).where(
                ConversationRequest.state == WAITING, ConversationRequest.lapses_at <= at
            )
        )
    )
    lapsed = 0
    for request_id in ids:
        request = db.scalar(
            select(ConversationRequest)
            .where(ConversationRequest.id == request_id)
            .with_for_update(skip_locked=True)
        )
        if request is None or request.state != WAITING or request.lapses_at > at:
            db.commit()
            continue
        lapse(db, request, at)
        db.commit()
        lapsed += 1
    return lapsed


def lapse(db: Session, request: ConversationRequest, at: datetime) -> None:
    conversation = (
        db.get(Conversation, request.conversation_id, with_for_update=True)
        if request.conversation_id
        else None
    )
    request.state = LAPSED
    request.ended_at = at
    waiting = [a for a in answers_of(db, request) if a.answer == WAITING]
    names = conversations.listed([a.character_name for a in waiting]) or "nobody"
    audit.record(
        db,
        None,
        "conversation.lapsed",
        troupe_id=request.troupe_id,
        character_id=request.asked_as_id,
        conversation=request.title,
        busy=names,
    )
    notify(
        db,
        [request.asked_by_id],
        "conversation.lapsed",
        f"Your request for a private conversation with {request.names} lapsed: {names}"
        f" didn't join in time.",
        page_for(request),
        troupe_id=request.troupe_id,
        character_id=request.asked_as_id,
    )
    if conversation is not None and conversation.state == conversations.ASKING:
        told = [u for a in waiting for u in players_of(db, conversation, a.character_id)]
        if told:
            notify(
                db,
                told,
                "conversation.lapsed",
                f"{request.asked_as_name}'s request for a private conversation with"
                f" {request.names} lapsed.",
                "/characters",
                troupe_id=request.troupe_id,
            )
        let_go(db, request, conversation)


def lapse_due_now() -> int:
    """`lapse_due` in a session of its own, for the worker's slow round."""
    from horatio.db import get_sessionmaker

    with get_sessionmaker()() as db:
        return lapse_due(db)


# --- the log ----------------------------------------------------------------------------------


def of_character(db: Session, character: Character) -> list[ConversationRequest]:
    """The requests the character asked, or was asked, newest first."""
    asked = select(ConversationRequestAnswer.request_id).where(
        ConversationRequestAnswer.character_id == character.id
    )
    return list(
        db.scalars(
            select(ConversationRequest)
            .where(
                or_(
                    ConversationRequest.asked_as_id == character.id,
                    ConversationRequest.id.in_(asked),
                )
            )
            .order_by(ConversationRequest.asked_at.desc(), ConversationRequest.id)
        )
    )


def of_troupe(db: Session, troupe: Troupe) -> list[ConversationRequest]:
    """The troupe's requests, newest first, for its running staff."""
    return list(
        db.scalars(
            select(ConversationRequest)
            .where(ConversationRequest.troupe_id == troupe.id)
            .order_by(ConversationRequest.asked_at.desc(), ConversationRequest.id)
            .limit(SHOWN)
        )
    )
