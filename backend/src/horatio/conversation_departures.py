"""When a character in a private conversation dies or retires (#1465,
horatio.conversations). Inactive characters are left alone: inactive is a pause.

**A conversation of two characters closes.** Horatio posts in its channel that it is
closing because the character has died or retired, and marks it to close the #1466
way after a 7-day notice: its history saved, then the channel deleted. Posting in it
doesn't stop that; the character coming back within the 7 days does (`came_back`),
and Horatio says so in the channel.

**A conversation of three or more carries on without them, and asks.** The character
leaves its set at once, and its player is let out of the channel; their past messages
stay. Horatio posts that the character has died or retired and has left, with two
buttons, **Archive this channel** and **Keep it going** (a `ConversationPrompt`):

- Only the players of the characters still in it, and the troupe's staff, can press
  them. Anyone else is told so, in a reply only they see.
- **Keep it going** edits the message to say who chose it, and the buttons go.
- **Archive this channel** edits it to say who chose it, and the conversation is
  marked to close after 24 hours; the message's **Undo** takes it back until then.
- Every press is in the troupe's log. With no press the channel stays open, and the
  idle rule (#1466) closes it in time.

The conversation's page in Horatio offers the same choice (`choose`), for anyone not on
Discord then; Horatio edits the message on Discord to match. Discord's presses come to
horatio.api.discord_interactions (`press`). Without the app's public key set there,
Horatio can't hear them: it posts the question with no buttons, pointing to the page.

**Duplicates.** A character leaving this way leaves the conversation's set, which may
now be another conversation's. Then this one closes, and Horatio points its members to
the other, in the channel and through the bell.

**A character who comes back** isn't let back in. A conversation still open lists them
as left, and anyone in it can add them again in the usual way.

Messages are posted and edited by the delivery worker, with the rest of a
conversation's upkeep (horatio.conversations.work).
"""

import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, conversations
from horatio.config import get_settings
from horatio.connectors import discord
from horatio.models import (
    Character,
    Conversation,
    ConversationMember,
    ConversationPrompt,
    Troupe,
    User,
)
from horatio.notifications import notify
from horatio.permissions import troupe_role

# How long a conversation of two lasts once a character in it has died or retired, and
# one whose members chose to archive it.
NOTICE = timedelta(days=7)
ARCHIVE_AFTER = timedelta(hours=24)
# What Horatio says in a channel; idle and history are #1466's
# (horatio.conversation_closing).
CLOSING, BACK, ASK, MERGED = "closing", "back", "ask", "merged"
IDLE, HISTORY = "idle", "history"
# The End the conversation button's (#1507, horatio.conversation_ending).
END = "end"
# Going on hold and coming off it (#1508, horatio.conversation_holding).
HELD, UNHELD = "held", "unheld"
# The choices, and taking an archive back.
ARCHIVE, KEEP, UNDO = "archive", "keep", "undo"
# A button's custom_id: the conversation, the question, and the choice.
PREFIX = "conversation"
# Discord's message components: a row, and a button in it of a style.
ROW, BUTTON = 1, 2
GREY, RED = 2, 4


def departed(character: Character) -> bool:
    """Dead or retired: retired for any reason but Inactive, which is a pause."""
    return character.status == "retired" and character.left_reason != "inactive"


def why_of(character: Character) -> str:
    return (
        conversations.FINAL_DEATH
        if character.left_reason == "final_death"
        else conversations.RETIRED
    )


def gone_words(why: str | None) -> str:
    return "met Final Death" if why == conversations.FINAL_DEATH else "retired"


def live_with(db: Session, character: Character) -> list[Conversation]:
    """The conversations not closed with the character in them, each locked."""
    inside = select(ConversationMember.conversation_id).where(
        ConversationMember.character_id == character.id,
        ConversationMember.left_at.is_(None),
    )
    return list(
        db.scalars(
            select(Conversation)
            .where(Conversation.id.in_(inside), Conversation.state.in_(conversations.LIVE))
            .order_by(Conversation.id)
            .with_for_update()
        )
    )


def say(db: Session, conversation: Conversation, kind: str, name: str, why: str | None) -> None:
    """Have the worker post in a made conversation's channel. Held in Horatio (#1510),
    Horatio says it there at once, and only a question for its page is kept."""
    if conversation.state != conversations.MADE:
        return
    if conversations.in_horatio(conversation):
        from horatio import conversation_messages

        conversation_messages.say(db, conversation, kind, name, why)
        if kind != ASK:
            return
    db.add(
        ConversationPrompt(
            conversation_id=conversation.id,
            kind=kind,
            character_name=name,
            why=why,
            channel_id=conversation.channel_id,
        )
    )
    conversations.queue(conversation)


def character_left(db: Session, actor: User | None, character: Character) -> int:
    """Call when a character has just died or retired: each conversation it is in
    closes (with two characters) or carries on without it, asking (with three or
    more), as this module says. Returns how many; commits nothing."""
    if not departed(character):
        return 0
    why = why_of(character)
    found = live_with(db, character)
    for conversation in found:
        current = conversations.members(db, conversation)
        if len(current) <= 2:
            conversations.mark_closing(
                db, conversation, conversations.DEPARTED, conversations.now() + NOTICE
            )
            say(db, conversation, CLOSING, character.name, why)
            continue
        member = next(m for m in current if m.character_id == character.id)
        rest = [
            m.character_id for m in current if m.character_id and m.character_id != character.id
        ]
        key = conversations.key_of(conversation.troupe_id, rest)
        other = conversations.other_with(db, conversation, key)
        member.left_at = conversations.now()
        member.left_why = why
        audit.record(
            db,
            None,
            "conversation.character_left",
            troupe_id=conversation.troupe_id,
            character_id=character.id,
            conversation=conversations.title_of(db, conversation),
            why=gone_words(why),
        )
        if other is not None:
            say(db, conversation, MERGED, character.name, why)
            point_to(db, conversation, other)
            conversations.mark_closing(
                db, conversation, conversations.DUPLICATE, conversations.now(), merged_into=other
            )
        else:
            conversation.members_key = key
            say(db, conversation, ASK, character.name, why)
        conversations.queue(conversation)
    db.flush()
    return len(found)


def point_to(db: Session, conversation: Conversation, other: Conversation) -> None:
    """Tell the people in a conversation closing as a duplicate where theirs is."""
    names = conversations.listed([m.character_name for m in conversations.members(db, other)])
    notify(
        db,
        conversations.players_of(db, conversation),
        "conversation.merged",
        f"{conversations.title_of(db, conversation)} closes: {names} have another"
        f" conversation, {conversations.title_of(db, other)}.",
        conversations.page_of(other),
        troupe_id=conversation.troupe_id,
    )


def came_back(db: Session, actor: User | None, character: Character) -> int:
    """Call when a character no longer counts as dead or retired: a conversation of
    two closing because it had stays open, and Horatio says so in the channel. Returns
    how many; commits nothing."""
    if departed(character):
        return 0
    kept = 0
    for conversation in live_with(db, character):
        if conversations.keep_open(db, conversation, conversations.DEPARTED):
            say(db, conversation, BACK, character.name, None)
            audit.record(
                db,
                actor,
                "conversation.stays_open",
                troupe_id=conversation.troupe_id,
                character_id=character.id,
                conversation=conversations.title_of(db, conversation),
            )
            kept += 1
    return kept


def leaving_changed(db: Session, actor: User | None, character: Character, was: str | None) -> None:
    """Call when why a retired character left changes (horatio.leaving.change): from
    Inactive to dead or retired it leaves its conversations; the other way it comes
    back."""
    was_departed = character.status == "retired" and was != "inactive"
    if departed(character) and not was_departed:
        character_left(db, actor, character)
    elif was_departed and not departed(character):
        came_back(db, actor, character)


# --- the messages ------------------------------------------------------------------------


def buttons_on() -> bool:
    """Whether Horatio can hear Discord's button presses: the app's public key is set."""
    return bool(get_settings().discord_public_key)


def custom_id(conversation: Conversation, prompt: ConversationPrompt, choice: str) -> str:
    return f"{PREFIX}:{conversation.id}:{prompt.id}:{choice}"


def button(conversation: Conversation, prompt: ConversationPrompt, choice: str) -> dict[str, Any]:
    label, style = {
        ARCHIVE: ("Archive this channel", RED),
        KEEP: ("Keep it going", GREY),
        UNDO: ("Undo", GREY),
    }[choice]
    return {
        "type": BUTTON,
        "style": style,
        "label": label,
        "custom_id": custom_id(conversation, prompt, choice),
    }


def stamp(at: datetime | None, style: str) -> str:
    """A time Discord shows in each reader's own zone and language."""
    return f"<t:{int(at.timestamp())}:{style}>" if at is not None else "soon"


def message(db: Session, conversation: Conversation, prompt: ConversationPrompt) -> dict[str, Any]:
    """The message for a prompt as it stands now: its words and its buttons."""
    if prompt.kind == END:
        from horatio import conversation_ending

        return conversation_ending.message(db, conversation, prompt)
    name = prompt.character_name
    components: list[dict[str, Any]] = []
    if prompt.kind in (HELD, UNHELD):
        from horatio import conversation_holding

        content = conversation_holding.words(prompt.kind, name)
        if prompt.kind == HELD:
            content += " Horatio keeps its history so far."
    elif prompt.kind == CLOSING:
        content = (
            f"{name} has {gone_words(prompt.why)}, so this conversation closes"
            f" {stamp(conversation.closing_at, 'D')}. Horatio keeps its history first. If"
            f" {name} comes back before then, it stays open."
        )
    elif prompt.kind == BACK:
        content = f"{name} is back: this conversation stays open."
    elif prompt.kind == IDLE:
        days = conversations.settings_for(db, conversation.troupe_id)["idle_days"]
        content = (
            f"Nobody has written here for {days} days, so this conversation closes"
            f" {stamp(conversation.closing_at, 'D')} unless someone does: any message keeps it"
            " open. Horatio keeps its history first."
        )
    elif prompt.kind == HISTORY:
        url = get_settings().public_url.rstrip("/")
        content = (
            "This conversation was closed before, and Horatio kept its history:"
            f" {url}{conversations.page_of(conversation)}"
        )
    elif prompt.kind == MERGED:
        other = (
            db.get(Conversation, conversation.merged_into_id)
            if conversation.merged_into_id
            else None
        )
        where = (
            f"<#{other.channel_id}>"
            if other is not None and other.channel_id
            else conversations.title_of(db, other)
            if other is not None
            else "another conversation"
        )
        content = (
            f"{name} has {gone_words(prompt.why)} and has left this conversation. The"
            f" characters still here have another conversation, {where}, so this one"
            " closes. Horatio keeps its history first."
        )
    else:
        content = (
            f"{name} has {gone_words(prompt.why)} and has left this conversation. Keep it"
            " going, or archive this channel? Archived, it closes in 24 hours, and"
            " Horatio keeps its history first."
        )
        chooser = db.get(User, prompt.chosen_by_id) if prompt.chosen_by_id else None
        who = chooser.display_name if chooser else "Someone"
        if prompt.choice == KEEP:
            content += f"\n\n{who} chose to keep it going."
        elif prompt.choice == ARCHIVE:
            content += (
                f"\n\n{who} chose to archive this channel: it closes"
                f" {stamp(conversation.closing_at, 'R')}."
            )
            components = [{"type": ROW, "components": [button(conversation, prompt, UNDO)]}]
        else:
            components = [
                {
                    "type": ROW,
                    "components": [
                        button(conversation, prompt, ARCHIVE),
                        button(conversation, prompt, KEEP),
                    ],
                }
            ]
        if not buttons_on() and prompt.choice != KEEP:
            components = []
            url = get_settings().public_url.rstrip("/")
            content += f"\n\nChoose on Horatio: {url}{conversations.page_of(conversation)}"
    return {"content": content, "components": components, "allowed_mentions": {"parse": []}}


def post_due(db: Session, conversation: Conversation) -> int:
    """Post what Horatio is to say in a made conversation's channel, and edit what a
    choice in Horatio changed. Returns how many messages. Raises SendError."""
    done = 0
    for prompt in db.scalars(
        select(ConversationPrompt)
        .where(ConversationPrompt.conversation_id == conversation.id)
        .order_by(ConversationPrompt.created_at, ConversationPrompt.id)
    ):
        channel = prompt.channel_id or conversation.channel_id
        if not channel:
            continue
        if prompt.message_id is None:
            prompt.message_id = discord.post_message(channel, message(db, conversation, prompt))
            prompt.channel_id = channel
            prompt.stale = False
            done += 1
        elif prompt.stale:
            discord.edit_message(channel, prompt.message_id, message(db, conversation, prompt))
            prompt.stale = False
            done += 1
    return done


# --- choosing --------------------------------------------------------------------------------


def may_choose(db: Session, user: User, conversation: Conversation) -> bool:
    """The players of the characters still in it, and the troupe's staff."""
    if user.id in conversations.players_of(db, conversation):
        return True
    troupe = db.get_one(Troupe, conversation.troupe_id)
    return troupe_role(db, user, troupe) is not None or conversations.running(db, user, troupe)


CHOICE_WORDS = {
    KEEP: "conversation.kept_going",
    ARCHIVE: "conversation.archive_chosen",
    UNDO: "conversation.archive_undone",
}


def choose(
    db: Session, user: User, conversation: Conversation, prompt: ConversationPrompt, choice: str
) -> bool:
    """Keep a conversation going, archive it, or take an archive back, as `user`
    chooses. Returns whether anything changed: a choice made already stays. Callers
    check that `user` may choose."""
    if prompt.kind != ASK or conversation.state != conversations.MADE:
        return False
    if choice in (KEEP, ARCHIVE) and prompt.choice is None:
        prompt.choice = choice
        prompt.chosen_by_id = user.id
        prompt.chosen_at = conversations.now()
        if choice == ARCHIVE:
            conversations.mark_closing(
                db,
                conversation,
                conversations.ARCHIVED,
                conversations.now() + ARCHIVE_AFTER,
                by=user,
            )
    elif choice == UNDO and prompt.choice == ARCHIVE:
        conversations.keep_open(db, conversation, conversations.ARCHIVED)
        prompt.choice = None
        prompt.chosen_by_id = None
        prompt.chosen_at = None
    else:
        return False
    audit.record(
        db,
        user,
        CHOICE_WORDS[choice],
        troupe_id=conversation.troupe_id,
        conversation=conversations.title_of(db, conversation),
        name=prompt.character_name,
    )
    return True


@dataclass(frozen=True)
class Pressed:
    """What a button press came to: the message as it now stands, or why the presser
    can't, for a reply only they see."""

    message: Mapping[str, Any]
    refusal: str | None = None


def refused(text: str) -> Pressed:
    return Pressed({}, text)


def press(db: Session, pressed_id: str, discord_id: str | None) -> Pressed:
    """A press of one of Horatio's buttons on Discord, named by its custom_id, by the
    Discord account `discord_id`. Commits nothing."""
    bits = pressed_id.split(":")
    if len(bits) != 4 or bits[0] != PREFIX or bits[3] not in CHOICE_WORDS:
        return refused("Horatio doesn't know that button.")
    try:
        conversation_id, prompt_id = uuid.UUID(bits[1]), uuid.UUID(bits[2])
    except ValueError:
        return refused("Horatio doesn't know that button.")
    conversation = db.get(Conversation, conversation_id, with_for_update=True)
    prompt = db.get(ConversationPrompt, prompt_id, with_for_update=True)
    if conversation is None or prompt is None or prompt.conversation_id != conversation.id:
        return refused("That conversation is no longer in Horatio.")
    user = db.scalar(select(User).where(User.discord_user_id == discord_id)) if discord_id else None
    if user is None:
        return refused(
            "Horatio doesn't know your Discord account. Link it in Horatio, under Account ›"
            " Sign-in, and press again."
        )
    if not may_choose(db, user, conversation):
        return refused(
            "Only the players of the characters still in this conversation, and the troupe's"
            " staff, can choose."
        )
    choose(db, user, conversation, prompt, bits[3])
    prompt.stale = False
    db.flush()
    return Pressed(message(db, conversation, prompt))


def choose_in_horatio(
    db: Session, user: User, conversation: Conversation, prompt: ConversationPrompt, choice: str
) -> None:
    """The same choice from the conversation's page: the worker edits the message on
    Discord to match."""
    if choose(db, user, conversation, prompt, choice):
        prompt.stale = prompt.message_id is not None
        conversations.queue(conversation)


def open_prompts(db: Session, conversation: Conversation) -> list[ConversationPrompt]:
    """The questions its page offers: those not answered, and an archive still to be
    taken back."""
    return [
        p
        for p in db.scalars(
            select(ConversationPrompt)
            .where(
                ConversationPrompt.conversation_id == conversation.id,
                ConversationPrompt.kind == ASK,
            )
            .order_by(ConversationPrompt.created_at, ConversationPrompt.id)
        )
        if p.choice is None
        or (p.choice == ARCHIVE and conversation.closing_reason == conversations.ARCHIVED)
    ]
