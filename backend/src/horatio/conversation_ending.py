"""Ending a conversation (#1507, horatio.conversations): any member ends one when it is
done, with a short summary of what happened, and that frees its characters for the
next.

**Who.** Any member: the player of one of its characters still in it, or whoever one
of its NPCs is assigned to (horatio.conversations.people). Nobody else has to agree.
Staff acting as staff are never members: they close one by hand instead
(horatio.conversation_closing).

**What happens.** It is marked to close at once (`ENDED`) and closes as an idle one
does: Horatio saves its whole history (every message, thread and picture), then
deletes its channel, and the slot is free for each of its characters. The summary, a
few sentences at most and required, waits on the conversation until then, and is kept
with that history (`ConversationClosing.summary`, and its manifest), where its members
and the troupe's staff read it; the troupe's log has it too. Its other members are told
who ended it, through the bell. Once ended, nothing changes it: it can't be kept open,
closed by hand, added to, taken out of or renamed. Asking for the same characters
again later reopens it in a new channel, as for any closed one.

**The wait.** The troupe can have its characters wait some hours after a conversation
they were in ends (Settings › Between characters, 0 by default): until then they can't
ask, and are busy to anyone asking for them (horatio.conversations.cooling).

**Both places.** `end` decides it and records it, wherever the conversation is held.
On Discord each new channel starts with a message with an End the conversation button
(`button_said`): a press opens a form asking for the summary (`press`), and sending it
ends the conversation (`submit`), the message then saying who ended it. Without the
app's public key, the message points to the conversation's page instead, which ends it
the same way (horatio.api.conversations).
"""

import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, conversations
from horatio.config import get_settings
from horatio.models import Conversation, ConversationClosing, ConversationPrompt, User
from horatio.notifications import notify

ENDED = conversations.ENDED
# What Horatio posts in a channel with the button, and the button's choice.
END = "end"
# The longest summary: a few sentences.
SUMMARY_LIMIT = 1000
# The form's text box.
SUMMARY = "summary"


def may_end(db: Session, user: User, conversation: Conversation) -> bool:
    """Its members: the players of its characters, and those its NPCs are assigned to."""
    return user.id in conversations.people(db, conversation)


def can_end(db: Session, user: User, conversation: Conversation) -> bool:
    """Whether `user` can end it now: a member, of one under way and not ended."""
    return (
        conversation.state == conversations.MADE
        and not conversations.ended(conversation)
        and may_end(db, user, conversation)
    )


def end(db: Session, actor: User, conversation: Conversation, summary: str) -> None:
    """A member ends a conversation, with a summary of what happened: it closes as soon
    as Horatio has saved its history, which keeps the summary, and its characters wait
    the troupe's hours before another. Wherever it is held: Discord's button and
    Horatio's page both call this. Commits nothing; raises HTTPException."""
    if not may_end(db, actor, conversation):
        raise conversations.forbidden(
            "Only the players of its characters, and those its NPCs are assigned to, end a"
            " conversation."
        )
    if conversations.ended(conversation):
        raise conversations.conflict(
            "It has been ended already: Horatio keeps its history, then closes it."
        )
    if conversation.state == conversations.CLOSED:
        raise conversations.conflict("It's closed already.")
    if conversation.state != conversations.MADE:
        raise conversations.conflict(
            "It hasn't started yet: take your character out of it instead."
        )
    summary = summary.strip()
    if not summary:
        raise conversations.unprocessable("Write a short summary of what happened.")
    if len(summary) > SUMMARY_LIMIT:
        raise conversations.unprocessable(
            f"Keep the summary to a few sentences, at most {SUMMARY_LIMIT:,} characters."
        )
    people = conversations.people(db, conversation)
    mine = sorted(c.name for c in people.get(actor.id, []))
    at = conversations.now()
    conversation.ended_at = at
    conversation.summary = summary
    conversation.closing_at = at
    conversation.closing_reason = ENDED
    conversation.closing_by_id = actor.id
    conversation.closing_try_at = None
    conversation.note = None
    title = conversations.title_of(db, conversation)
    audit.record(
        db,
        actor,
        "conversation.ended",
        troupe_id=conversation.troupe_id,
        conversation=title,
        characters=conversations.listed(mine),
        summary=summary,
    )
    notify(
        db,
        [u for u in people if u != actor.id],
        "conversation.ended",
        f"{actor.display_name} ended the private conversation {title}, as"
        f" {conversations.listed(mine)}. Horatio keeps its history and their summary.",
        conversations.page_of(conversation),
        troupe_id=conversation.troupe_id,
    )
    # The button's message on Discord says so, while the channel is still there.
    for prompt in db.scalars(
        select(ConversationPrompt).where(
            ConversationPrompt.conversation_id == conversation.id,
            ConversationPrompt.kind == END,
            ConversationPrompt.message_id.is_not(None),
        )
    ):
        prompt.stale = True
        conversations.queue(conversation)


def kept_with(conversation: Conversation, closing: ConversationClosing) -> None:
    """Its history is saved: an ended conversation's summary, and who ended it, go
    with it."""
    if conversation.closing_reason == ENDED:
        closing.summary = conversation.summary
        closing.ended_by_id = conversation.closing_by_id
    conversation.summary = None


def ended_by(db: Session, conversation: Conversation) -> str | None:
    """Who ended it, by name, while it is closing."""
    if not conversations.ended(conversation) or conversation.closing_by_id is None:
        return None
    found = db.get(User, conversation.closing_by_id)
    return found.display_name if found else "Someone"


# --- on Discord ---------------------------------------------------------------------------


def button_said(db: Session, conversation: Conversation, channel_id: str) -> None:
    """A new channel starts with the End the conversation button, posted by the
    delivery worker."""
    db.add(
        ConversationPrompt(
            conversation_id=conversation.id, kind=END, character_name="", channel_id=channel_id
        )
    )


def custom_id(conversation: Conversation, prompt: ConversationPrompt) -> str:
    from horatio import conversation_departures

    return f"{conversation_departures.PREFIX}:{conversation.id}:{prompt.id}:{END}"


def message(db: Session, conversation: Conversation, prompt: ConversationPrompt) -> dict[str, Any]:
    """The button's message as it stands now: the button, or who ended it."""
    from horatio import conversation_departures as d

    components: list[dict[str, Any]] = []
    who = ended_by(db, conversation)
    if who is not None:
        content = (
            f"{who} ended this conversation. Horatio keeps its history and their summary,"
            " then closes this channel."
        )
    elif d.buttons_on():
        content = (
            "When this conversation is done, any of its members can end it here, with a"
            " short summary of what happened. Horatio keeps its history and the summary,"
            " then closes this channel."
        )
        components = [
            {
                "type": d.ROW,
                "components": [
                    {
                        "type": d.BUTTON,
                        "style": d.RED,
                        "label": "End the conversation",
                        "custom_id": custom_id(conversation, prompt),
                    }
                ],
            }
        ]
    else:
        url = get_settings().public_url.rstrip("/")
        content = (
            "When this conversation is done, any of its members can end it on Horatio, with"
            " a short summary of what happened: Horatio keeps its history and the summary,"
            f" then closes this channel. {url}{conversations.page_of(conversation)}"
        )
    return {"content": content, "components": components, "allowed_mentions": {"parse": []}}


def form(pressed_id: str) -> dict[str, Any]:
    """The form a press opens, asking for the summary."""
    return {
        "custom_id": pressed_id,
        "title": "End the conversation",
        "components": [
            {
                "type": 1,
                "components": [
                    {
                        "type": 4,
                        "custom_id": SUMMARY,
                        "style": 2,
                        "label": "What happened, in a few sentences",
                        "placeholder": "Kept with its history, for its members and the troupe's"
                        " staff.",
                        "min_length": 1,
                        "max_length": SUMMARY_LIMIT,
                        "required": True,
                    }
                ],
            }
        ],
    }


def is_end(pressed_id: str) -> bool:
    """Whether a custom_id is an End the conversation button's (or its form's)."""
    bits = pressed_id.split(":")
    return len(bits) == 4 and bits[3] == END


@dataclass(frozen=True)
class Answer:
    """What a press or a sent form came to: the form to open, or the message as it now
    stands; or why the presser can't, for a reply only they see."""

    data: Mapping[str, Any]
    refusal: str | None = None


def refused(text: str) -> Answer:
    return Answer({}, text)


def found(
    db: Session, pressed_id: str, discord_id: str | None, *, lock: bool = False
) -> tuple[Conversation, ConversationPrompt, User] | Answer:
    """The conversation, the button's message and the presser, or why not."""
    from horatio import conversation_departures

    bits = pressed_id.split(":")
    if len(bits) != 4 or bits[0] != conversation_departures.PREFIX or bits[3] != END:
        return refused("Horatio doesn't know that button.")
    try:
        conversation_id, prompt_id = uuid.UUID(bits[1]), uuid.UUID(bits[2])
    except ValueError:
        return refused("Horatio doesn't know that button.")
    conversation = db.get(Conversation, conversation_id, with_for_update=lock)
    prompt = db.get(ConversationPrompt, prompt_id)
    if conversation is None or prompt is None or prompt.conversation_id != conversation.id:
        return refused("That conversation is no longer in Horatio.")
    user = db.scalar(select(User).where(User.discord_user_id == discord_id)) if discord_id else None
    if user is None:
        return refused(
            "Horatio doesn't know your Discord account. Link it in Horatio, under Account ›"
            " Sign-in, and press again."
        )
    if not may_end(db, user, conversation):
        return refused(
            "Only the players of its characters, and those its NPCs are assigned to, can end"
            " this conversation."
        )
    who = ended_by(db, conversation)
    if who is not None:
        return refused(f"{who} has ended this conversation already.")
    if conversation.state != conversations.MADE:
        return refused("This conversation is closed.")
    return conversation, prompt, user


def press(db: Session, pressed_id: str, discord_id: str | None) -> Answer:
    """A press of End the conversation on Discord: the form asking for the summary, for
    a member. Changes nothing."""
    got = found(db, pressed_id, discord_id)
    if isinstance(got, Answer):
        return got
    return Answer(form(pressed_id))


def summary_of(data: Mapping[str, Any]) -> str:
    """The summary from a sent form's components, however Discord nests them."""
    stack: list[Any] = [data.get("components") or []]
    while stack:
        each = stack.pop()
        if isinstance(each, list):
            stack.extend(each)
        elif isinstance(each, dict):
            if each.get("custom_id") == SUMMARY and "value" in each:
                return str(each.get("value") or "")
            stack.extend(v for v in each.values() if isinstance(v, (list, dict)))
    return ""


def submit(db: Session, pressed_id: str, discord_id: str | None, summary: str) -> Answer:
    """The form sent: a member ends the conversation, and the button's message says who.
    Commits nothing."""
    got = found(db, pressed_id, discord_id, lock=True)
    if isinstance(got, Answer):
        return got
    conversation, prompt, user = got
    try:
        end(db, user, conversation, summary)
    except HTTPException as error:
        return refused(str(error.detail))
    prompt.stale = False
    db.flush()
    return Answer(message(db, conversation, prompt))
