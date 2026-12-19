"""Holding a conversation (#1508, horatio.conversations): what joining a request for a
busy character can do to one of its conversations (horatio.conversation_requests).

**On hold.** Nobody writes in a conversation on hold until whoever held it takes it
off hold (`unhold`); its members still read it, and any of them can still end it
(horatio.conversation_ending), so nobody is stuck waiting forever. Its idle days keep
running. Its other members are told it's on hold, and by whom, through the bell and in
the conversation itself.

**Both places.** Held in Horatio (#1510), it stops writing on its page
(horatio.conversation_messages.why_not_write): its messages are already in Horatio,
and are kept in its history when it closes. On Discord its channel is made read-only
for every member (horatio.conversations.player_rule, by the delivery worker), and its
history so far is saved in Horatio the same way closing saves it
(horatio.conversation_closing.keep_so_far, at the worker's slow round); taking it off
hold lets them write in the same channel again, and ending it saves the rest.

**The limit.** A conversation on hold counts against the troupe's most conversations
on hold for the character that held it (1 by default; its storytellers can raise or
lower it for one character, #1509), not against the most open.
"""

from sqlalchemy.orm import Session

from horatio import audit, conversations
from horatio.models import Character, Conversation, Troupe, User
from horatio.notifications import notify

# What Horatio says in the conversation as it goes on hold and comes off it.
HELD, UNHELD = "held", "unheld"


def holder(db: Session, conversation: Conversation) -> str | None:
    """Who put it on hold, by name, while it is on hold."""
    if not conversations.held(conversation) or conversation.held_by_id is None:
        return None
    found = db.get(User, conversation.held_by_id)
    return found.display_name if found else "Someone"


def held_as(db: Session, conversation: Conversation) -> str | None:
    """The character it was put on hold as, by name, while it is on hold."""
    if not conversations.held(conversation) or conversation.held_as_id is None:
        return None
    found = db.get(Character, conversation.held_as_id)
    return found.name if found else None


def can_unhold(user: User, conversation: Conversation) -> bool:
    return (
        conversations.held(conversation)
        and conversation.held_by_id == user.id
        and not conversations.ended(conversation)
    )


def check_room(db: Session, troupe: Troupe, character: Character) -> None:
    """Refuse a character with as many conversations on hold as it may have."""
    parts = conversations.rules_of(troupe)
    most = conversations.most_held_for(db, troupe.id, parts, [character.id])[character.id]
    if most == 0:
        raise conversations.conflict(
            f"{troupe.name} doesn't let {character.name} put a conversation on hold: end one first."
        )
    if conversations.held_count(db, [character.id]).get(character.id, 0) >= most:
        raise conversations.conflict(
            f"{character.name} has as many conversations on hold as {troupe.name} allows"
            f" ({most}): take one off hold, or end one, first."
        )


def hold(db: Session, actor: User, conversation: Conversation, character: Character) -> None:
    """Put a conversation on hold, as one of the actor's characters in it, within its
    limit. Commits nothing; raises HTTPException."""
    closing = (
        conversation.closing_at is not None and conversation.closing_reason != conversations.IDLE
    )
    if conversation.state != conversations.MADE or closing:
        raise conversations.conflict(
            f"{conversations.title_of(db, conversation)} isn't open, so it can't go on hold."
        )
    if conversation.held_at is not None:
        raise conversations.conflict(f"{conversations.title_of(db, conversation)} is on hold.")
    mine = {c.id for c in conversations.people(db, conversation).get(actor.id, [])}
    if character.id not in mine:
        raise conversations.forbidden("Put a conversation on hold as your own character in it.")
    troupe = db.get_one(Troupe, conversation.troupe_id)
    check_room(db, troupe, character)
    at = conversations.now()
    conversation.held_at = at
    conversation.held_by_id = actor.id
    conversation.held_as_id = character.id
    if not conversations.in_horatio(conversation):
        # The worker makes its channel read-only, and the slow round saves its history
        # so far.
        conversation.held_try_at = at
        conversations.queue(conversation)
    said(db, conversation, HELD, character.name)
    title = conversations.title_of(db, conversation)
    audit.record(
        db,
        actor,
        "conversation.held",
        troupe_id=troupe.id,
        character_id=character.id,
        conversation=title,
    )
    notify(
        db,
        [u for u in conversations.people(db, conversation) if u != actor.id],
        "conversation.held",
        f"{actor.display_name} put the private conversation {title} on hold, as"
        f" {character.name}: nobody writes in it until they take it off hold.",
        conversations.page_of(conversation),
        troupe_id=troupe.id,
    )


def unhold(db: Session, actor: User, conversation: Conversation) -> None:
    """Take a conversation off hold: whoever put it on hold, with their character in as
    few open conversations as it may be. Commits nothing; raises HTTPException."""
    if not conversations.held(conversation):
        raise conversations.conflict("It isn't on hold.")
    if conversation.held_by_id != actor.id:
        raise conversations.forbidden("Only whoever put it on hold takes it off hold.")
    if conversations.ended(conversation):
        raise conversations.conflict("A member ended it: it closes as soon as its history is kept.")
    troupe = db.get_one(Troupe, conversation.troupe_id)
    character = db.get(Character, conversation.held_as_id) if conversation.held_as_id else None
    if character is not None:
        parts = conversations.rules_of(troupe)
        most = conversations.most_open_for(db, troupe.id, parts, [character.id])[character.id]
        if conversations.open_count(db, [character.id]).get(character.id, 0) >= most:
            raise conversations.conflict(
                f"{character.name} is in as many open conversations as {troupe.name} allows"
                f" ({most}): end one first."
            )
    name = character.name if character is not None else actor.display_name
    conversation.held_at = None
    conversation.held_by_id = None
    conversation.held_as_id = None
    conversations.queue(conversation)
    said(db, conversation, UNHELD, name)
    title = conversations.title_of(db, conversation)
    audit.record(
        db,
        actor,
        "conversation.unheld",
        troupe_id=troupe.id,
        character_id=character.id if character is not None else None,
        conversation=title,
    )
    notify(
        db,
        [u for u in conversations.people(db, conversation) if u != actor.id],
        "conversation.held",
        f"{actor.display_name} took the private conversation {title} off hold: write on.",
        conversations.page_of(conversation),
        troupe_id=troupe.id,
    )


def said(db: Session, conversation: Conversation, kind: str, name: str) -> None:
    """Say so in the conversation: in its channel, by the worker, or on its page."""
    from horatio import conversation_departures

    conversation_departures.say(db, conversation, kind, name, None)


def words(kind: str, name: str) -> str:
    """What Horatio says in the conversation as it goes on hold, or comes off it."""
    if kind == HELD:
        return (
            f"{name} put this conversation on hold: nobody writes here until {name}'s player"
            " takes it off hold. Any member can still end it."
        )
    return f"{name} took this conversation off hold: write on."
