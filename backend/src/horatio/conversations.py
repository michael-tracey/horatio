"""Conversations: private conversations between characters, that players ask for
(#1465): channels on the troupe's Discord servers (#1464, horatio.discord_servers), or
held in Horatio itself, for troupes that don't use Discord (#1510,
horatio.conversation_messages).

**Where.** The troupe chooses where its conversations are held (`place_of`): on
Discord, or in Horatio, which is the default for a troupe with no Discord server
connected. A conversation is held where the troupe's setting said when it was asked
for (`Conversation.place`), and stays there until it closes: changing the setting
moves none. Everything else (asking, approval, the limits, who is let in, closing and
the history) is the same in both places; one held in Horatio is open as soon as it is
asked for (or approved), and nothing here calls Discord for it.

**Between characters, not players.** A conversation is its exact set of characters,
of one troupe: one player's two characters get separate ones. NPCs can be in one,
and those they are assigned to (horatio.npc_assignments) are let in. Its key
(`Conversation.members_key`) is the troupe and its characters' ids, sorted, and is
unique: written in the same transaction as the request, before Discord is asked for
anything, so two requests at the same moment can't both make a channel. Asking for
a set that has a conversation, or a request still waiting for approval, takes you
to it; one that was closed is reopened, not made again. Who is in a conversation
finds it, never its name.

**Names.** With two characters the channel is named for them, in alphabetical order
whoever asked (#agnes-wren-marcus-vale), and follows their names. With three or more
its asker chooses the name, which Horatio never changes; the asker and the troupe's
staff can rename it. A name taken on the server gets -2, -3… The topic always lists
every character.

**Who sees it.** Everyone else is kept out. Let in: the players of its characters
still in the troupe, those its NPCs are assigned to, the bot, and the troupe's staff
roles (`staff_roles`, as with character channels, #855; on an overflow server, the
roles there with the same names). Each with the permissions a character channel
gives. A player's Discord account is the one they linked, or a typed username a
storyteller confirmed (horatio.discord_channels.discord_of); one not on the server
is invited through the bell (horatio.discord_channels.invite), and let in once
they've joined.

**Asking.** A troupe's storytellers choose, under Settings › Between characters
(#1473), whether players can ask (`off`), have one made at once (`open`, the default), or wait for a
storyteller to approve it (`approval`); and the most characters in one conversation
and the most open conversations a character can be in, which they can raise or
lower for one character (#1509, `set_own_limits`): its player sees their limit, never
that it was set for them. They can stop one player
from asking, with a reason only staff see, which stops them sending letters too
(horatio.between_characters). Staff can always ask on behalf of any
character, whatever the setting.

**Making it.** The delivery worker makes queued conversations, a few each round,
waiting when Discord asks it to, in Horatio's categories `chat-1`, `chat-2`… on the
first of the troupe's servers with room (horatio.discord_servers.place_for), each
kept in alphabetical order. When every server is full the request waits, and the
troupe's staff hear of it once. Channels people made by hand are never touched.

**Changes later.** Adding or taking out a character changes the set: refused when
the new set is another conversation's. A conversation left with one character is
marked to close. A character renamed, moved to another player or to another troupe,
an NPC assigned or taken back, a player linking their Discord account, and the staff
roles changing each queue the conversations they touch to be brought into step
(`changed`), as #856 does for character channels; the daily check covers these
channels too (horatio.discord_channels.check).

**Closing** (#1466, horatio.conversation_closing). A conversation marked to close
(`mark_closing`: when, and why) stays on Discord until the worker closes it, saving
its history first (horatio.conversation_history) and then deleting its channel
(`closed`). One not yet made closes at once. One nobody has written in for the
troupe's idle days is marked to close in a week. Asking for it again reopens it
(`reopen`), in a new channel that starts with a link to its history.

**Ending** (#1507, horatio.conversation_ending). Any member ends one, with a summary,
and it closes as above. The troupe can have its characters wait a while after one
ends (`cooling`): until then they can't ask, and count as busy to anyone asking for
them.

**Busy** (#1508, horatio.conversation_requests). A character in as many open
conversations as it may be, or waiting after one ended, is busy. A player (or whoever
an NPC is assigned to) asking for a busy one isn't refused: the request waits
(`ASKING`) for each busy character's player to join it, keep it waiting or turn it
away, and lapses after the troupe's hours. Joining can put one of their conversations
on hold (horatio.conversation_holding), which counts against the troupe's most on hold
rather than the most open. The asker's own character must be free; staff asking on
behalf of characters are refused as before, as staff never ask.

Who can ask and the limits live on the troupe (`Troupe.conversation_rules`), and a
character's own limits on its membership of the troupe
(`TroupeMembership.conversation_limits`), so they hold without Discord; what Horatio
keeps of its categories on the servers lives in the troupe's Discord connector
settings, under `conversations`; the conversations themselves in `conversations` and
`conversation_members`.
"""

import copy
import uuid
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import HTTPException, status
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from horatio import (
    audit,
    between_characters,
    discord_channels,
    discord_servers,
    npc_archive,
    preferences,
    quick_npcs,
)
from horatio.connectors import SendError, discord
from horatio.models import (
    Character,
    Conversation,
    ConversationMember,
    NpcAssignment,
    Troupe,
    TroupeConnector,
    TroupeMembership,
    User,
)
from horatio.notifications import notify, staff_for
from horatio.permissions import TroupeAction, may, troupe_role

KEY = "conversations"
# Whether the troupe's players can ask: not at all, at once, or with a storyteller's
# approval.
OFF, OPEN, APPROVAL = "off", "open", "approval"
MODES = (OFF, OPEN, APPROVAL)
# The defaults for the most characters in one conversation, and the most open
# conversations one character can be in, and the highest a troupe can set them.
MOST_CHARACTERS, MOST_OPEN = 8, 20
MOST_CHARACTERS_LIMIT, MOST_OPEN_LIMIT = 50, 200
# The most conversations one character can have on hold (#1508), by default, and the
# highest a troupe can set it.
MOST_HELD, MOST_HELD_LIMIT = 1, 20
# Hours a request waiting for a busy character lasts before it lapses (#1508), by
# default, and the fewest and most a troupe can set.
LAPSE_HOURS, LAPSE_HOURS_LEAST, LAPSE_HOURS_MOST = 24, 1, 720
# Where a conversation stands: waiting for approval; asking, waiting for its busy
# characters to join it (#1508); queued for the worker; made; or closed.
WAITING, ASKING, QUEUED, MADE, CLOSED = "waiting", "asking", "queued", "made", "closed"
LIVE = (WAITING, ASKING, QUEUED, MADE)
# Why one is marked to close: idle and by hand are #1466's (horatio.conversation_closing).
DEPARTED, ARCHIVED, ALONE, DUPLICATE = "departed", "archived", "alone", "duplicate"
IDLE, BY_HAND = "idle", "by_hand"
# Ended by a member (#1507, horatio.conversation_ending).
ENDED = "ended"
# Why a character left one.
TAKEN_OUT, FINAL_DEATH, RETIRED = "taken_out", "final_death", "retired"
# Horatio's categories for conversations: chat-1, chat-2…
CATEGORY_PREFIX = "chat-"
# A chosen name: at most as long as a channel's, and at least one letter or digit.
NAME_LIMIT = 90
# How many the worker takes from one troupe each round; how long it waits at least
# when Discord asks it to slow down; when it tries again with every server full (or
# none connected, or the bot lacking a permission); and how often it looks again
# for someone it invited, for as long as the invite lasts.
PER_ROUND = 5
SLOW_DOWN = timedelta(seconds=60)
TRY_AGAIN = timedelta(hours=1)
LOOK_AGAIN = timedelta(minutes=30)
LOOK_FOR = timedelta(days=7)
# What staying out of the channel can be, for someone Horatio can't let in yet.
ABSENT, CONFIRM, NO_DISCORD = "absent", "confirm", "no_discord"
# What the daily check can find wrong with a conversation's channel, and its fixes.
DELETED, NAME, ACCESS = "deleted", "name", "access"
FIX, REMAKE = "fix", "remake"
TOPIC_LIMIT = 1024
# Days without a message before a conversation is idle (#1466), by default.
IDLE_DAYS = 30
# Where a conversation is held (#1510).
DISCORD, HORATIO = "discord", "horatio"
PLACES = (DISCORD, HORATIO)
# Hours a character waits after a conversation it was in ends (#1507), by default, and
# the most a troupe can set.
COOLDOWN_HOURS, COOLDOWN_HOURS_MOST = 0, 720


def now() -> datetime:
    """The current time; tests replace this."""
    return datetime.now(UTC)


def conflict(message: str) -> HTTPException:
    return HTTPException(status.HTTP_409_CONFLICT, message)


def unprocessable(message: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, message)


def forbidden(message: str) -> HTTPException:
    return HTTPException(status.HTTP_403_FORBIDDEN, message)


def listed(names: Sequence[str]) -> str:
    """Names as a sentence lists them: "Agnes, Bram and Cora"."""
    if len(names) <= 1:
        return "".join(names)
    return f"{', '.join(names[:-1])} and {names[-1]}"


# --- the troupe's settings -----------------------------------------------------------------


def settings_of(settings: Mapping[str, Any]) -> dict[str, Any]:
    """What the troupe's Discord connector keeps of its conversations, with every part
    present: Horatio's categories by server, whether staff were told that every server
    is full, and how full each was at the daily check. Who can ask and the limits are
    the troupe's own (`rules_of`)."""
    found = copy.deepcopy(dict(settings.get(KEY) or {}))
    found.setdefault("categories", {})
    found.setdefault("full_told", False)
    # How full each server was at the daily check, for the staff's list.
    found.setdefault("fullness", {})
    return found


def rules_of(troupe: Troupe) -> dict[str, Any]:
    """Who can ask (`mode`) and the limits, as the troupe sets them under Settings ›
    Between characters (#1473): kept on the troupe, so they hold without Discord."""
    found = troupe.conversation_rules or {}
    return {
        "mode": found.get("mode", OPEN),
        "most_characters": found.get("most_characters", MOST_CHARACTERS),
        "most_open": found.get("most_open", MOST_OPEN),
        # Days without a message before a conversation closes (#1466).
        "idle_days": found.get("idle_days", IDLE_DAYS),
        # Hours a character waits after a conversation it was in ends (#1507).
        "cooldown_hours": found.get("cooldown_hours", COOLDOWN_HOURS),
        # The most conversations on hold for one character, and the hours a request
        # waiting for a busy character lasts (#1508).
        "most_held": found.get("most_held", MOST_HELD),
        "lapse_hours": found.get("lapse_hours", LAPSE_HOURS),
    }


def place_of(db: Session, troupe: Troupe) -> str:
    """Where the troupe holds conversations asked for now (#1510): as its storytellers
    chose, or else on Discord with a Discord server connected, and in Horatio without."""
    chosen = (troupe.conversation_rules or {}).get("place")
    if chosen in PLACES:
        return str(chosen)
    return default_place(db, troupe)


def default_place(db: Session, troupe: Troupe) -> str:
    return DISCORD if no_server(db, troupe) is None else HORATIO


def keep_place(db: Session, troupe: Troupe) -> None:
    """Keep where the troupe holds conversations now, as if its storytellers had
    chosen it: called as its Discord server is disconnected, so conversations stay on
    Discord (waiting for a server) rather than moving to Horatio by default."""
    rules = troupe.conversation_rules or {}
    if rules.get("place") not in PLACES:
        troupe.conversation_rules = {**rules, "place": place_of(db, troupe)}


def in_horatio(conversation: Conversation) -> bool:
    return conversation.place == HORATIO


# The limits the troupe's storytellers can set for one character over the troupe's own
# (#1509), by name as `rules_of` has them: kept on its membership of the troupe, only
# those set. The most open, and the most on hold (#1508).
OWN_LIMITS = ("most_open", "most_held")
# Each, as the troupe's log says it.
LIMIT_WORDS = {"most_open": "open conversations", "most_held": "conversations on hold"}


def own_limits(
    db: Session, troupe_id: uuid.UUID, character_ids: Iterable[uuid.UUID]
) -> dict[uuid.UUID, dict[str, int]]:
    """The limits the troupe's storytellers set for these characters, of those that
    have any: each character's own over the troupe's."""
    ids = list(character_ids)
    if not ids:
        return {}
    rows = db.execute(
        select(TroupeMembership.character_id, TroupeMembership.conversation_limits).where(
            TroupeMembership.troupe_id == troupe_id,
            TroupeMembership.left_at.is_(None),
            TroupeMembership.character_id.in_(ids),
        )
    )
    return {character_id: dict(limits) for character_id, limits in rows if limits}


def limit_for(
    db: Session,
    troupe_id: uuid.UUID,
    parts: Mapping[str, Any],
    name: str,
    character_ids: Iterable[uuid.UUID],
) -> dict[uuid.UUID, int]:
    """Each character's limit `name` in the troupe: its own, or else the troupe's
    (`parts`, as `rules_of` has them)."""
    ids = list(character_ids)
    own = own_limits(db, troupe_id, ids)
    found: dict[uuid.UUID, int] = {}
    for c in ids:
        mine = own.get(c, {})
        found[c] = mine[name] if name in mine else parts[name]
    return found


def most_open_for(
    db: Session, troupe_id: uuid.UUID, parts: Mapping[str, Any], character_ids: Iterable[uuid.UUID]
) -> dict[uuid.UUID, int]:
    """The most open conversations each character can be in, in the troupe."""
    return limit_for(db, troupe_id, parts, "most_open", character_ids)


def most_held_for(
    db: Session, troupe_id: uuid.UUID, parts: Mapping[str, Any], character_ids: Iterable[uuid.UUID]
) -> dict[uuid.UUID, int]:
    """The most conversations each character can have on hold, in the troupe (#1508)."""
    return limit_for(db, troupe_id, parts, "most_held", character_ids)


def at_most_open(troupe: Troupe, full: Sequence[tuple[str, int]]) -> HTTPException:
    """Refuse characters in as many open conversations as each can be: with each one's
    limit, never saying whether it is the troupe's or its own."""
    names = listed([name for name, _ in full])
    limits = {most for _, most in full}
    if limits == {0}:
        return conflict(f"{names} can't be in a conversation in {troupe.name} now.")
    if len(limits) > 1:
        return conflict(
            f"{listed([f'{name} ({most})' for name, most in full])} are in as many open"
            f" conversations as {troupe.name} allows."
        )
    return conflict(
        f"{names} {'is' if len(full) == 1 else 'are'} in as many open conversations"
        f" as {troupe.name} allows ({limits.pop()})."
    )


def save(row: TroupeConnector, parts: Mapping[str, Any]) -> None:
    kept = {k: v for k, v in parts.items() if k in ("categories", "full_told", "fullness")}
    row.settings = {**row.settings, KEY: kept}


def connector(db: Session, troupe_id: uuid.UUID) -> TroupeConnector | None:
    return db.scalar(
        select(TroupeConnector).where(
            TroupeConnector.troupe_id == troupe_id, TroupeConnector.kind == "discord"
        )
    )


def settings_for(db: Session, troupe_id: uuid.UUID) -> dict[str, Any]:
    """Every part: the connector's, the troupe's rules, and the players stopped from
    asking (horatio.between_characters)."""
    from horatio import between_characters

    row = connector(db, troupe_id)
    troupe = db.get_one(Troupe, troupe_id)
    return {
        **settings_of(row.settings if row is not None else {}),
        **rules_of(troupe),
        "stopped": between_characters.stopped_of(troupe),
    }


def kept_on_disconnect(settings: Mapping[str, Any]) -> dict[str, Any]:
    """What disconnecting the troupe's server keeps of its connector settings: nothing,
    as the categories were on that server. Who can ask, the limits and the players
    stopped are the troupe's own, and stay."""
    return {}


def categories(settings: Mapping[str, Any]) -> dict[str, list[str]]:
    """Horatio's conversation categories, by server (horatio.discord_servers)."""
    found = (settings.get(KEY) or {}).get("categories") or {}
    return {str(g): [str(c) for c in ids] for g, ids in found.items() if ids}


def server_ready(settings: Mapping[str, Any]) -> bool:
    return bool(settings.get("guild_id")) and discord.configured()


def unavailable(db: Session, troupe: Troupe) -> str | None:
    """Why nobody can ask for a conversation in the troupe from Horatio's pages, or
    None when they can: Discord set up on this site, the troupe's server connected,
    and the troupe not having turned them off."""
    if troupe.archived_at is not None:
        return f"{troupe.name} is archived."
    if rules_of(troupe)["mode"] == OFF:
        return f"{troupe.name}'s storytellers have turned conversations off."
    if place_of(db, troupe) == HORATIO:
        return None
    return no_server(db, troupe)


def no_server(db: Session, troupe: Troupe) -> str | None:
    """Why conversations can't be had in the troupe for want of Discord, or None."""
    row = connector(db, troupe.id)
    settings = row.settings if row is not None else {}
    if not discord.configured():
        return "Discord isn't set up on this server."
    if not settings.get("guild_id"):
        return f"{troupe.name} has no Discord server connected."
    return None


def stopped_reason(parts: Mapping[str, Any], user: User) -> dict[str, Any] | None:
    return parts["stopped"].get(str(user.id))


# --- who is who ----------------------------------------------------------------------------


def running(db: Session, user: User, troupe: Troupe) -> bool:
    """The troupe's running staff, who ask on behalf of any character, see every
    conversation, and change any."""
    return may(user, troupe_role(db, user, troupe), TroupeAction.VIEW_MEMBER_CHARACTERS, troupe)


def deciding(db: Session, user: User, troupe: Troupe) -> bool:
    """Its lead and storytellers, who change the settings, approve and refuse requests,
    and stop players from asking."""
    return may(user, troupe_role(db, user, troupe), TroupeAction.MANAGE_CONVERSATIONS, troupe)


def in_troupe(
    db: Session, troupe_id: uuid.UUID, character_ids: Iterable[uuid.UUID]
) -> set[uuid.UUID]:
    """Of these characters, those in the troupe now."""
    ids = list(character_ids)
    if not ids:
        return set()
    return set(
        db.scalars(
            select(TroupeMembership.character_id).where(
                TroupeMembership.troupe_id == troupe_id,
                TroupeMembership.left_at.is_(None),
                TroupeMembership.character_id.in_(ids),
            )
        )
    )


def own_characters(db: Session, user: User, troupe: Troupe) -> list[Character]:
    """The characters `user` can ask as in the troupe: their own player characters in
    it, and the NPCs of the troupe assigned to them, not retired, by name."""
    mine = db.scalars(
        select(Character)
        .join(TroupeMembership, TroupeMembership.character_id == Character.id)
        .where(
            TroupeMembership.troupe_id == troupe.id,
            TroupeMembership.left_at.is_(None),
            Character.status == "active",
            Character.kind == "pc",
            Character.player_id == user.id,
        )
    )
    assigned = db.scalars(
        select(Character)
        .join(NpcAssignment, NpcAssignment.character_id == Character.id)
        .where(
            NpcAssignment.troupe_id == troupe.id,
            NpcAssignment.user_id == user.id,
            Character.status == "active",
        )
    )
    found = {c.id: c for c in [*mine, *assigned]}
    return sorted(found.values(), key=lambda c: (c.name.casefold(), str(c.id)))


def choices(db: Session, troupe: Troupe, as_staff: bool) -> list[Character]:
    """The characters that can be in a conversation, by name, as the troupe's other
    pickers offer them: none retired, archived, or a Quick NPC still in its scene.
    For a player, its player characters and the NPCs its Who's Who shows players
    (horatio.targets.choices), so the list gives none away; for staff, every one."""
    from horatio import whos_who

    if as_staff:
        found = db.scalars(
            select(Character)
            .join(TroupeMembership, TroupeMembership.character_id == Character.id)
            .where(
                TroupeMembership.troupe_id == troupe.id,
                TroupeMembership.left_at.is_(None),
                Character.status == "active",
                quick_npcs.listed(),
                npc_archive.shown(),
            )
            .order_by(Character.name, Character.id)
        )
        return list(found)
    shown = whos_who.members(db, troupe, whos_who.titles_held(db, troupe))
    return [c for c in shown if c.archived_at is None]


def members(
    db: Session, conversation: Conversation, *, left: bool = False
) -> list[ConversationMember]:
    """Who is in a conversation (with `left`, those who left it too), by name."""
    query = select(ConversationMember).where(ConversationMember.conversation_id == conversation.id)
    if not left:
        query = query.where(ConversationMember.left_at.is_(None))
    return sorted(
        db.scalars(query),
        key=lambda m: (m.character_name.casefold(), str(m.character_id)),
    )


def characters_of(db: Session, conversation: Conversation) -> list[Character]:
    """Its characters now, alphabetical by name."""
    ids = [m.character_id for m in members(db, conversation) if m.character_id]
    if not ids:
        return []
    found = db.scalars(select(Character).where(Character.id.in_(ids)))
    return sorted(found, key=lambda c: (c.name.casefold(), str(c.id)))


def people(db: Session, conversation: Conversation) -> dict[uuid.UUID, list[Character]]:
    """The people let into its channel, by user id, each with their characters in it:
    the players of its player characters still in the troupe, and those its NPCs are
    assigned to."""
    found: dict[uuid.UUID, list[Character]] = {}
    characters = characters_of(db, conversation)
    still = in_troupe(db, conversation.troupe_id, [c.id for c in characters if c.kind == "pc"])
    npcs = [c.id for c in characters if c.kind == "npc"]
    assigned: dict[uuid.UUID, list[uuid.UUID]] = {}
    if npcs:
        for character_id, user_id in db.execute(
            select(NpcAssignment.character_id, NpcAssignment.user_id).where(
                NpcAssignment.character_id.in_(npcs)
            )
        ):
            assigned.setdefault(character_id, []).append(user_id)
    for character in characters:
        if character.kind == "pc":
            if character.id in still:
                found.setdefault(character.player_id, []).append(character)
        else:
            for user_id in assigned.get(character.id, []):
                found.setdefault(user_id, []).append(character)
    return found


def players_of(db: Session, conversation: Conversation) -> set[uuid.UUID]:
    return set(people(db, conversation))


def still_asker(
    db: Session, user: User, asked_by_id: uuid.UUID, asked_as_id: uuid.UUID | None
) -> bool:
    """Whether `user` asked for it, and still speaks for the character they asked as:
    its player, or someone the NPC is assigned to. Not once it is another's (#1711); one
    gone, or none (staff asking), leaves them its asker."""
    if asked_by_id != user.id:
        return False
    character = db.get(Character, asked_as_id) if asked_as_id else None
    if character is None or (character.kind == "pc" and character.player_id == user.id):
        return True
    return character.kind == "npc" and bool(
        db.scalar(
            select(NpcAssignment.id).where(
                NpcAssignment.character_id == character.id, NpcAssignment.user_id == user.id
            )
        )
    )


def is_asker(db: Session, user: User, conversation: Conversation) -> bool:
    return still_asker(db, user, conversation.asked_by_id, conversation.asked_as_id)


def may_see(db: Session, user: User, conversation: Conversation) -> bool:
    """Its asker, the people let in, and the troupe's running staff."""
    if is_asker(db, user, conversation) or user.id in players_of(db, conversation):
        return True
    troupe = db.get_one(Troupe, conversation.troupe_id)
    return running(db, user, troupe)


def open_count(db: Session, character_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, int]:
    """How many conversations not closed nor marked to close each character is in. One
    on hold counts against the most on hold instead (#1508); a request waiting for
    busy characters counts only for the character it was asked as."""
    if not character_ids:
        return {}
    rows = db.execute(
        select(ConversationMember.character_id, func.count())
        .join(Conversation, Conversation.id == ConversationMember.conversation_id)
        .where(
            ConversationMember.character_id.in_(character_ids),
            ConversationMember.left_at.is_(None),
            Conversation.state.in_(LIVE),
            Conversation.closing_at.is_(None),
            Conversation.held_at.is_(None),
            or_(
                Conversation.state != ASKING,
                Conversation.asked_as_id == ConversationMember.character_id,
            ),
        )
        .group_by(ConversationMember.character_id)
    )
    return {character_id: count for character_id, count in rows if character_id}


def held_count(db: Session, character_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, int]:
    """How many conversations not closed each character put on hold (#1508)."""
    if not character_ids:
        return {}
    rows = db.execute(
        select(Conversation.held_as_id, func.count())
        .where(
            Conversation.held_as_id.in_(character_ids),
            Conversation.held_at.is_not(None),
            Conversation.state == MADE,
        )
        .group_by(Conversation.held_as_id)
    )
    return {character_id: count for character_id, count in rows if character_id}


def held(conversation: Conversation) -> bool:
    """On hold (#1508): nobody writes in it until whoever held it takes it off hold."""
    return conversation.state == MADE and conversation.held_at is not None


# --- names -------------------------------------------------------------------------------


def key_of(troupe_id: uuid.UUID, character_ids: Iterable[uuid.UUID]) -> str:
    """A set of characters in a troupe, as the unique key says it."""
    return f"{troupe_id}:{','.join(sorted(str(c) for c in set(character_ids)))}"


def chosen_slug(name: str) -> str:
    """A chosen name as a channel's: lower case, no accents or punctuation, words
    joined by hyphens, at most 90 characters (horatio.connectors.discord.channel_slug).
    Empty when it has no letter or digit."""
    if not any(c.isalnum() for c in name):
        return ""
    return discord.channel_slug(name)


def slug_for(conversation: Conversation, characters: Sequence[Character | str]) -> str:
    """Its channel's name as Horatio wants it: the chosen name, or with none its
    characters' names in alphabetical order."""
    if conversation.chosen_name:
        return conversation.chosen_name
    names = sorted((c if isinstance(c, str) else c.name for c in characters), key=str.casefold)
    return discord.channel_slug(" ".join(names))


def title_of(db: Session, conversation: Conversation) -> str:
    """How Horatio's pages name it: its channel, as it is or will be; held in Horatio,
    its chosen name, or its characters' names."""
    if in_horatio(conversation):
        if conversation.chosen_name:
            return conversation.chosen_name
        names = sorted((m.character_name for m in members(db, conversation)), key=str.casefold)
        return listed(names) or "A conversation"
    if conversation.channel_name:
        return f"#{conversation.channel_name}"
    return f"#{slug_for(conversation, [m.character_name for m in members(db, conversation)])}"


def topic_for(characters: Sequence[Character | str]) -> str:
    names = [c if isinstance(c, str) else c.name for c in characters]
    return f"A private conversation between {listed(names)}, from Horatio."[:TOPIC_LIMIT]


def link_of(conversation: Conversation) -> str | None:
    if conversation.state != MADE or not conversation.channel_id:
        return None
    return f"https://discord.com/channels/{conversation.guild_id}/{conversation.channel_id}"


def page_of(conversation: Conversation) -> str:
    return f"/conversations/{conversation.id}"


# --- asking --------------------------------------------------------------------------------


@dataclass(frozen=True)
class Asked:
    """What asking came to: the conversation, and whether it was there already (made,
    queued or waiting), so the asker is taken to it."""

    conversation: Conversation
    existing: bool


def check_name(name: str | None, place: str = DISCORD) -> str:
    """A chosen name as it is kept: as a channel's on Discord, and as written, its
    spaces tidied, in Horatio (#1510)."""
    slug = chosen_slug((name or "").strip())
    if not slug:
        raise unprocessable(
            "A conversation between three or more characters needs a name, with a letter"
            " or a number in it."
        )
    if place == HORATIO:
        return " ".join((name or "").split())[:NAME_LIMIT]
    return slug


def check_set(
    db: Session,
    troupe: Troupe,
    parts: Mapping[str, Any],
    characters: Sequence[Character],
    allowed: Sequence[Character],
) -> None:
    """Refuse a set of characters that can't be a conversation: fewer than two, more
    than the troupe allows, or one that can't be picked. Whether each is free is
    `check_free`'s (#1508)."""
    if len({c.id for c in characters}) < 2:
        raise unprocessable("Pick at least one other character.")
    if len(characters) > parts["most_characters"]:
        raise unprocessable(
            f"{troupe.name} allows at most {parts['most_characters']} characters in one"
            " conversation."
        )
    can = {c.id for c in allowed}
    outside = [c.name for c in characters if c.id not in can]
    if outside:
        raise unprocessable(f"{listed(outside)} can't be in a conversation in {troupe.name}.")


def cooling(
    db: Session, troupe: Troupe, character_ids: Sequence[uuid.UUID], at: datetime | None = None
) -> dict[uuid.UUID, datetime]:
    """Of these characters, those waiting after a conversation they were in ended
    (#1507), each with when its wait is over. None with the troupe's wait at 0."""
    hours = int(rules_of(troupe)["cooldown_hours"] or 0)
    if not hours or not character_ids:
        return {}
    wait = timedelta(hours=hours)
    rows = db.execute(
        select(ConversationMember.character_id, func.max(Conversation.ended_at))
        .join(Conversation, Conversation.id == ConversationMember.conversation_id)
        .where(
            ConversationMember.character_id.in_(character_ids),
            ConversationMember.left_at.is_(None),
            Conversation.ended_at > (at or now()) - wait,
        )
        .group_by(ConversationMember.character_id)
    )
    return {c: last + wait for c, last in rows if c is not None and last is not None}


def when(user: User, at: datetime) -> str:
    """`at` for a sentence to `user`, in their time zone."""
    zone = preferences.read(user).time_zone or "UTC"
    local = at.astimezone(ZoneInfo(zone))
    return f"{local.day} {local:%b %Y, %H:%M} ({zone.replace('_', ' ')})"


def busy_words(
    user: User, characters: Sequence[Character], until: Mapping[uuid.UUID, datetime]
) -> str:
    """Why these characters are busy, waiting after a conversation ended, for `user`."""
    if len(characters) == 1:
        return (
            f"{characters[0].name} is busy: in a cooldown after a conversation ended, until"
            f" {when(user, until[characters[0].id])}."
        )
    each = [f"{c.name} (until {when(user, until[c.id])})" for c in characters]
    return f"{listed(each)} are busy: in a cooldown after a conversation ended."


def full_of(
    db: Session, troupe: Troupe, parts: Mapping[str, Any], characters: Sequence[Character]
) -> list[tuple[Character, int]]:
    """Of these characters, those in as many open conversations as each can be, each
    with its limit."""
    ids = [c.id for c in characters]
    counts = open_count(db, ids)
    most = most_open_for(db, troupe.id, parts, ids)
    return [(c, most[c.id]) for c in characters if counts.get(c.id, 0) >= most[c.id]]


def check_free(
    db: Session,
    actor: User,
    troupe: Troupe,
    parts: Mapping[str, Any],
    characters: Sequence[Character],
    asked_as: Character | None,
) -> list[Character]:
    """Who of `characters` is busy (#1508): in as many open conversations as it can be,
    or waiting after one ended. Staff asking on their behalf are refused, as before. A
    player's (or an NPC's) own character must be free, and one kept out of
    conversations (its limit 0) is refused; the others busy are returned, for the
    request to wait for them."""
    full = full_of(db, troupe, parts, characters)
    if asked_as is None:
        if full:
            raise at_most_open(troupe, [(c.name, most) for c, most in full])
        check_cooling(db, actor, troupe, characters)
        return []
    mine = [most for c, most in full if c.id == asked_as.id]
    if mine:
        raise at_most_open(troupe, [(asked_as.name, mine[0])])
    until = cooling(db, troupe, [c.id for c in characters])
    if asked_as.id in until:
        raise conflict(busy_words(actor, [asked_as], until))
    barred = [(c.name, 0) for c, most in full if most == 0]
    if barred:
        raise at_most_open(troupe, barred)
    busy = {c.id for c, _ in full} | set(until)
    return [c for c in characters if c.id in busy and c.id != asked_as.id]


def busy_among(
    db: Session, troupe: Troupe, characters: Sequence[Character], but: uuid.UUID | None
) -> list[Character]:
    """Who of `characters` but `but` is busy now, as a storyteller approves a request
    (#1508): refusing nobody."""
    parts = rules_of(troupe)
    full = {c.id for c, _ in full_of(db, troupe, parts, characters)}
    full |= set(cooling(db, troupe, [c.id for c in characters]))
    return [c for c in characters if c.id in full and c.id != but]


def check_cooling(
    db: Session, actor: User, troupe: Troupe, characters: Sequence[Character]
) -> None:
    """Refuse characters still waiting after a conversation they were in ended
    (#1507): they can't ask, and are busy to anyone asking for them."""
    until = cooling(db, troupe, [c.id for c in characters])
    waiting = [c for c in characters if c.id in until]
    if waiting:
        raise conflict(busy_words(actor, waiting, until))


def ask(
    db: Session,
    actor: User,
    troupe: Troupe,
    characters: Sequence[Character],
    name: str | None,
    asked_as: Character | None,
) -> Asked:
    """Ask for a conversation between `characters`: as `asked_as`, one of the actor's
    own characters among them, or with None as staff on behalf of them. Writes its key
    before anything else, so a second request for the same set finds this one. Commits
    nothing; raises HTTPException when it can't be asked for."""
    as_staff = asked_as is None
    if as_staff and not running(db, actor, troupe):
        raise forbidden("Only the troupe's staff ask on behalf of characters.")
    parts = settings_for(db, troupe.id)
    if troupe.archived_at is not None:
        raise conflict(f"{troupe.name} is archived.")
    if not as_staff:
        assert asked_as is not None
        if parts["mode"] == OFF:
            raise conflict(f"{troupe.name}'s storytellers have turned conversations off.")
        if stopped_reason(parts, actor) is not None:
            raise forbidden(between_characters.stopped_words(troupe))
        if asked_as.id not in {c.id for c in own_characters(db, actor, troupe)}:
            raise forbidden("Ask as one of your own characters in the troupe.")
        if asked_as.id not in {c.id for c in characters}:
            raise unprocessable(f"{asked_as.name} must be in the conversation.")
    characters = sorted({c.id: c for c in characters}.values(), key=lambda c: c.name.casefold())
    allowed = choices(db, troupe, as_staff) + ([asked_as] if asked_as is not None else [])
    key = key_of(troupe.id, [c.id for c in characters])
    found = db.scalar(select(Conversation).where(Conversation.members_key == key).with_for_update())
    if found is not None and found.state in LIVE:
        return Asked(found, existing=True)
    check_set(db, troupe, parts, characters, allowed)
    # Busy characters (#1508): the request waits for them, once approved.
    busy = check_free(db, actor, troupe, parts, characters, asked_as)
    place = place_of(db, troupe)
    chosen = check_name(name, place) if len(characters) > 2 else None
    wait = parts["mode"] == APPROVAL and not as_staff
    if wait:
        busy = []
    if found is not None:
        reopen(db, actor, found, asked_as, wait=wait, busy=busy)
        return Asked(found, existing=False)
    here = place == HORATIO
    opens = not wait and not busy
    conversation = Conversation(
        troupe_id=troupe.id,
        members_key=key,
        place=place,
        state=WAITING if wait else ASKING if busy else MADE if here else QUEUED,
        chosen_name=chosen,
        asked_by_id=actor.id,
        asked_as_id=asked_as.id if asked_as else None,
        asked_at=now(),
        made_at=now() if here and opens else None,
        due_at=None if not opens or here else now(),
        given={},
        waiting={},
        problems={},
    )
    try:
        with db.begin_nested():
            db.add(conversation)
            db.flush()
    except IntegrityError:
        # Someone asked for the same set a moment ago: theirs is the one.
        found = db.scalar(
            select(Conversation).where(Conversation.members_key == key).with_for_update()
        )
        if found is None:
            raise
        return Asked(found, existing=True)
    for character in characters:
        db.add(
            ConversationMember(
                conversation_id=conversation.id,
                character_id=character.id,
                character_name=character.name,
                added_by_id=actor.id,
            )
        )
    db.flush()
    audit.record(
        db,
        actor,
        "conversation.asked",
        troupe_id=troupe.id,
        character_id=asked_as.id if asked_as else None,
        names=listed([c.name for c in characters]),
        how="for approval"
        if wait
        else "waiting for busy characters"
        if busy
        else "made at once"
        if not as_staff
        else "on their behalf",
    )
    if wait:
        tell_deciders(db, troupe, conversation, actor, characters)
    elif busy:
        assert asked_as is not None
        from horatio import conversation_requests

        conversation_requests.start(db, actor, conversation, asked_as, busy)
    elif here:
        opened_in_horatio(db, conversation, actor)
    return Asked(conversation, existing=False)


def opened_in_horatio(
    db: Session,
    conversation: Conversation,
    actor: User | None,
    told: Iterable[uuid.UUID] = (),
) -> None:
    """A conversation held in Horatio is open (#1510): the people let in, but whoever
    opened it (and those `told` already), are told, with its page."""
    troupe = db.get_one(Troupe, conversation.troupe_id)
    others = [m.character_name for m in members(db, conversation)]
    skip = set(told)
    for user_id, characters in people(db, conversation).items():
        if (actor is not None and user_id == actor.id) or user_id in skip:
            continue
        mine = {c.name for c in characters}
        with_whom = listed([n for n in others if n not in mine]) or listed(others)
        notify(
            db,
            [user_id],
            "conversation.ready",
            f"{listed(sorted(mine, key=str.casefold))}'s private conversation with {with_whom}"
            " is open in Horatio.",
            page_of(conversation),
            troupe_id=troupe.id,
            character_id=characters[0].id,
        )


def tell_deciders(
    db: Session,
    troupe: Troupe,
    conversation: Conversation,
    actor: User,
    characters: Sequence[Character],
) -> None:
    where = "private conversation" if in_horatio(conversation) else "private Discord conversation"
    notify(
        db,
        [u for u in staff_for(db, troupe, TroupeAction.MANAGE_CONVERSATIONS) if u != actor.id],
        "conversation.asked",
        f"{actor.display_name} asks for a {where} between {listed([c.name for c in characters])}.",
        f"/troupes/{troupe.id}/conversations",
        troupe_id=troupe.id,
    )


def reopen(
    db: Session,
    actor: User,
    conversation: Conversation,
    asked_as: Character | None,
    wait: bool,
    busy: Sequence[Character] = (),
) -> None:
    """Reopen a closed conversation for its set of characters, asked for again: it
    waits for approval, or for its busy characters to join (#1508), or is made again by
    the worker, as a new channel (#1466 starts it with a link to the history it kept).
    It is held where the troupe holds conversations now (#1510): held in Horatio, it is
    open at once once approved."""
    troupe = db.get_one(Troupe, conversation.troupe_id)
    place = place_of(db, troupe)
    if place != conversation.place and conversation.chosen_name:
        # A chosen name kept as the new place keeps one.
        conversation.chosen_name = check_name(conversation.chosen_name, place)
    conversation.place = place
    here = place == HORATIO
    opens = not wait and not busy
    conversation.state = WAITING if wait else ASKING if busy else MADE if here else QUEUED
    conversation.asked_by_id = actor.id
    conversation.asked_as_id = asked_as.id if asked_as else None
    conversation.asked_at = now()
    conversation.decided_by_id = None
    conversation.decided_at = None
    conversation.channel_id = None
    conversation.channel_name = None
    conversation.category_id = None
    conversation.given = {}
    conversation.waiting = {}
    conversation.problems = {}
    conversation.note = None
    conversation.closing_at = None
    conversation.closing_reason = None
    conversation.closing_by_id = None
    conversation.closed_at = None
    conversation.last_active_at = None
    conversation.closing_try_at = None
    unheld(conversation)
    conversation.saved_through = None
    conversation.due_at = None if not opens or here else now()
    conversation.made_at = now() if here and opens else conversation.made_at
    characters = characters_of(db, conversation)
    audit.record(
        db,
        actor,
        "conversation.reopened",
        troupe_id=troupe.id,
        character_id=asked_as.id if asked_as else None,
        names=listed([c.name for c in characters]),
    )
    if wait:
        tell_deciders(db, troupe, conversation, actor, characters)
    elif busy:
        assert asked_as is not None
        from horatio import conversation_requests

        conversation_requests.start(db, actor, conversation, asked_as, busy)
    elif here:
        opened_in_horatio(db, conversation, actor)


def unheld(conversation: Conversation) -> None:
    """No longer on hold (#1508)."""
    conversation.held_at = None
    conversation.held_by_id = None
    conversation.held_as_id = None
    conversation.held_try_at = None


# --- approving -------------------------------------------------------------------------------


def waiting_in(db: Session, troupe: Troupe) -> list[Conversation]:
    """The requests waiting for the troupe's storytellers, oldest first."""
    return list(
        db.scalars(
            select(Conversation)
            .where(Conversation.troupe_id == troupe.id, Conversation.state == WAITING)
            .order_by(Conversation.asked_at, Conversation.id)
        )
    )


def approve(db: Session, actor: User, conversation: Conversation) -> None:
    """A storyteller approves a request: the worker makes it, and its asker is told.
    With a character in it busy now (#1508), it waits for them to join it first."""
    if conversation.state != WAITING:
        raise conflict("This request isn't waiting for approval.")
    troupe = db.get_one(Troupe, conversation.troupe_id)
    characters = characters_of(db, conversation)
    asked_as = db.get(Character, conversation.asked_as_id) if conversation.asked_as_id else None
    busy = (
        busy_among(db, troupe, characters, asked_as.id)
        if asked_as is not None and any(c.id == asked_as.id for c in characters)
        else []
    )
    here = in_horatio(conversation)
    conversation.decided_by_id = actor.id
    conversation.decided_at = now()
    names = listed([c.name for c in characters])
    if busy:
        assert asked_as is not None
        conversation.state = ASKING
        audit.record(
            db,
            actor,
            "conversation.approved",
            troupe_id=conversation.troupe_id,
            character_id=conversation.asked_as_id,
            names=names,
        )
        from horatio import conversation_requests

        asker = db.get_one(User, conversation.asked_by_id)
        conversation_requests.start(db, asker, conversation, asked_as, busy, approved=True)
        return
    conversation.state = MADE if here else QUEUED
    conversation.due_at = None if here else now()
    if here:
        conversation.made_at = now()
    audit.record(
        db,
        actor,
        "conversation.approved",
        troupe_id=conversation.troupe_id,
        character_id=conversation.asked_as_id,
        names=names,
    )
    notify(
        db,
        [conversation.asked_by_id],
        "conversation.approved",
        f"The storytellers approved your conversation between {names}: "
        + ("it is open in Horatio." if here else "Horatio makes its Discord channel shortly."),
        page_of(conversation),
        troupe_id=conversation.troupe_id,
        character_id=conversation.asked_as_id,
    )
    if here:
        opened_in_horatio(db, conversation, db.get(User, conversation.asked_by_id))


def refuse(db: Session, actor: User, conversation: Conversation, reason: str) -> None:
    """A storyteller refuses a request, with an optional reason its asker reads. A
    request for a conversation never made is gone, so its characters can be asked for
    again; one asking to reopen a closed conversation leaves it closed."""
    if conversation.state != WAITING:
        raise conflict("This request isn't waiting for approval.")
    names = listed([c.name for c in characters_of(db, conversation)])
    reason = reason.strip()
    audit.record(
        db,
        actor,
        "conversation.refused",
        troupe_id=conversation.troupe_id,
        character_id=conversation.asked_as_id,
        names=names,
        reason=reason or "No reason given.",
    )
    notify(
        db,
        [conversation.asked_by_id],
        "conversation.refused",
        f"The storytellers refused your conversation between {names}."
        + (f" They said: {reason}" if reason else ""),
        f"/characters/{conversation.asked_as_id}/conversations"
        if conversation.asked_as_id
        else "/characters",
        troupe_id=conversation.troupe_id,
        character_id=conversation.asked_as_id,
    )
    if conversation.made_at is None:
        db.delete(conversation)
    else:
        conversation.state = CLOSED
        conversation.closed_at = conversation.closed_at or now()
        conversation.due_at = None
    db.flush()


# --- the settings ------------------------------------------------------------------------


def change_settings(
    db: Session,
    actor: User,
    troupe: Troupe,
    mode: str,
    most_characters: int,
    most_open: int,
    idle_days: int = IDLE_DAYS,
    cooldown_hours: int = COOLDOWN_HOURS,
    place: str | None = None,
    most_held: int = MOST_HELD,
    lapse_hours: int = LAPSE_HOURS,
) -> None:
    """Change who can ask, the limits, the days without a message before one closes,
    the hours a character waits after one ends, and where conversations are held
    (#1510; None leaves it); the most on hold for each character and the hours a
    request waiting for a busy one lasts (#1508). Turned off, existing conversations
    stay as they are; requests waiting for approval still wait. Moved, each open
    conversation stays where it is until it closes."""
    if mode not in MODES:
        raise unprocessable("Choose off, open or needs approval.")
    if place is not None and place not in PLACES:
        raise unprocessable("Choose Discord or Horatio.")
    was_place = place_of(db, troupe)
    chosen_place = (troupe.conversation_rules or {}).get("place")
    if place is not None and place != was_place:
        chosen_place = place
    was = rules_of(troupe)
    wanted = {
        "mode": mode,
        "most_characters": most_characters,
        "most_open": most_open,
        "idle_days": idle_days,
        "cooldown_hours": cooldown_hours,
        "most_held": most_held,
        "lapse_hours": lapse_hours,
    }
    changed = was != wanted
    defaults = {
        "mode": OPEN,
        "most_characters": MOST_CHARACTERS,
        "most_open": MOST_OPEN,
        "idle_days": IDLE_DAYS,
        "cooldown_hours": COOLDOWN_HOURS,
        "most_held": MOST_HELD,
        "lapse_hours": LAPSE_HOURS,
    }
    # Only what differs from the default is kept, as the settings export reads it. The
    # place is kept once chosen: its default follows whether Discord is connected.
    troupe.conversation_rules = {k: v for k, v in wanted.items() if v != defaults[k]} | (
        {"place": chosen_place} if chosen_place in PLACES else {}
    )
    if chosen_place in PLACES and chosen_place != was_place:
        audit.record(
            db,
            actor,
            "conversation.place",
            troupe_id=troupe.id,
            place=PLACE_WORDS[chosen_place],
            still=open_in(db, troupe, was_place),
        )
    if changed:
        audit.record(
            db,
            actor,
            "conversation.settings",
            troupe_id=troupe.id,
            mode=MODE_WORDS[mode],
            most_characters=most_characters,
            most_open=most_open,
            idle_days=idle_days,
            cooldown_hours=cooldown_hours,
            most_held=most_held,
            lapse_hours=lapse_hours,
        )


def set_own_limits(
    db: Session,
    actor: User,
    troupe: Troupe,
    character: Character,
    changes: Mapping[str, int | None],
) -> None:
    """Set the character's own limits in the troupe (`OWN_LIMITS`), over the troupe's,
    each on its own; None goes back to the troupe's. Its storytellers. Lowering one
    closes nothing: the character just can't open more until it is under. Each change
    goes in the troupe's log, not the character's, which its player reads: they see
    their limit, never that it was set for them."""
    if not deciding(db, actor, troupe):
        raise forbidden("Only the troupe's storytellers set a character's own limits.")
    membership = db.scalar(
        select(TroupeMembership)
        .where(
            TroupeMembership.troupe_id == troupe.id,
            TroupeMembership.character_id == character.id,
            TroupeMembership.left_at.is_(None),
        )
        .with_for_update()
    )
    if membership is None:
        raise unprocessable(f"{character.name} isn't in {troupe.name}.")
    parts = rules_of(troupe)
    limits = dict(membership.conversation_limits or {})
    for name, value in changes.items():
        if name not in OWN_LIMITS:
            raise unprocessable(f"There is no limit called {name}.")
        if limits.get(name) == value:
            continue
        if value is None:
            del limits[name]
        else:
            limits[name] = value
        audit.record(
            db,
            actor,
            "conversation.character_limit" if value is not None else "conversation.limit_cleared",
            troupe_id=troupe.id,
            # Not `character_id`: the character's log is its player's to read.
            who=character.name,
            limit=LIMIT_WORDS[name],
            value=value,
            troupe_value=parts[name],
        )
    membership.conversation_limits = limits


MODE_WORDS = {
    OFF: "off",
    OPEN: "made at once",
    APPROVAL: "needing a storyteller's approval",
}
PLACE_WORDS = {DISCORD: "on Discord", HORATIO: "in Horatio"}


def open_in(db: Session, troupe: Troupe, place: str) -> int:
    """How many of the troupe's conversations not closed are held in `place`."""
    return (
        db.scalar(
            select(func.count()).where(
                Conversation.troupe_id == troupe.id,
                Conversation.place == place,
                Conversation.state.in_(LIVE),
            )
        )
        or 0
    )


# --- changing the set ----------------------------------------------------------------------


def ended(conversation: Conversation) -> bool:
    """Ended by a member (#1507), and closing as it is: nothing changes it now."""
    return conversation.state == MADE and conversation.closing_reason == ENDED


def changing(db: Session, user: User, conversation: Conversation) -> bool:
    """Who can add characters: the people in it, and the troupe's running staff. Not
    to a request waiting for busy characters (#1508), which its asker withdraws."""
    if conversation.state in (CLOSED, ASKING) or ended(conversation):
        return False
    troupe = db.get_one(Troupe, conversation.troupe_id)
    return user.id in players_of(db, conversation) or running(db, user, troupe)


def renaming(db: Session, user: User, conversation: Conversation) -> bool:
    """Who can rename one of three or more: its asker and the troupe's running staff."""
    if (
        conversation.state in (CLOSED, ASKING)
        or ended(conversation)
        or len(members(db, conversation)) < 3
    ):
        return False
    troupe = db.get_one(Troupe, conversation.troupe_id)
    return is_asker(db, user, conversation) or running(db, user, troupe)


def taking_out(db: Session, user: User, conversation: Conversation) -> set[uuid.UUID]:
    """The characters `user` can take out: their own, or as running staff any."""
    if conversation.state in (CLOSED, ASKING) or ended(conversation):
        return set()
    troupe = db.get_one(Troupe, conversation.troupe_id)
    found = members(db, conversation)
    if running(db, user, troupe):
        return {m.character_id for m in found if m.character_id}
    mine = {c.id for c in people(db, conversation).get(user.id, [])}
    return {m.character_id for m in found if m.character_id and m.character_id in mine}


def other_with(db: Session, conversation: Conversation, key: str) -> Conversation | None:
    return db.scalar(
        select(Conversation).where(
            Conversation.members_key == key, Conversation.id != conversation.id
        )
    )


def refuse_duplicate(other: Conversation, db: Session) -> HTTPException:
    return HTTPException(
        status.HTTP_409_CONFLICT,
        {
            "message": f"Those characters have a conversation already: {title_of(db, other)}.",
            "conversation_id": str(other.id),
        },
    )


def add(
    db: Session, actor: User, conversation: Conversation, character: Character, name: str | None
) -> None:
    """Add a character to a conversation, refused when the new set is another
    conversation's. A conversation of two that becomes three needs a chosen name.
    The worker lets its player in."""
    troupe = db.get_one(Troupe, conversation.troupe_id)
    if not changing(db, actor, conversation):
        raise forbidden("Only the people in a conversation, and its troupe's staff, add to it.")
    found = members(db, conversation, left=True)
    current = [m for m in found if m.left_at is None]
    if any(m.character_id == character.id for m in current):
        raise conflict(f"{character.name} is in the conversation already.")
    parts = settings_for(db, troupe.id)
    allowed = choices(db, troupe, running(db, actor, troupe))
    ids = [m.character_id for m in current if m.character_id] + [character.id]
    if len(ids) > parts["most_characters"]:
        raise unprocessable(
            f"{troupe.name} allows at most {parts['most_characters']} characters in one"
            " conversation."
        )
    if character.id not in {c.id for c in allowed}:
        raise unprocessable(f"{character.name} can't be in a conversation in {troupe.name}.")
    most = most_open_for(db, troupe.id, parts, [character.id])[character.id]
    if open_count(db, [character.id]).get(character.id, 0) >= most:
        raise at_most_open(troupe, [(character.name, most)])
    check_cooling(db, actor, troupe, [character])
    key = key_of(troupe.id, ids)
    other = other_with(db, conversation, key)
    if other is not None:
        raise refuse_duplicate(other, db)
    if len(ids) > 2 and not conversation.chosen_name:
        conversation.chosen_name = check_name(name, conversation.place)
    left = next((m for m in found if m.character_id == character.id), None)
    if left is not None:
        left.left_at = None
        left.left_why = None
        left.character_name = character.name
        left.added_by_id = actor.id
    else:
        db.add(
            ConversationMember(
                conversation_id=conversation.id,
                character_id=character.id,
                character_name=character.name,
                added_by_id=actor.id,
            )
        )
    conversation.members_key = key
    queue(conversation)
    db.flush()
    audit.record(
        db,
        actor,
        "conversation.character_added",
        troupe_id=troupe.id,
        character_id=character.id,
        conversation=title_of(db, conversation),
    )


def take_out(
    db: Session,
    actor: User | None,
    conversation: Conversation,
    character_id: uuid.UUID,
    why: str = TAKEN_OUT,
) -> None:
    """Take a character out of a conversation: its player is let out of the channel,
    its past messages stay. Refused when the new set is another conversation's; a
    conversation left with one character is marked to close at once."""
    member = next((m for m in members(db, conversation) if m.character_id == character_id), None)
    if member is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That character isn't in it.")
    rest = [m.character_id for m in members(db, conversation) if m.character_id != character_id]
    key = key_of(conversation.troupe_id, [c for c in rest if c])
    if len(rest) >= 2:
        other = other_with(db, conversation, key)
        if other is not None:
            raise refuse_duplicate(other, db)
    theirs = [
        u for u, mine in people(db, conversation).items() if character_id in {c.id for c in mine}
    ]
    member.left_at = now()
    member.left_why = why
    if len(rest) >= 2:
        conversation.members_key = key
    queue(conversation)
    db.flush()
    title = title_of(db, conversation)
    audit.record(
        db,
        actor,
        "conversation.character_taken_out",
        troupe_id=conversation.troupe_id,
        character_id=character_id,
        conversation=title,
    )
    told = [u for u in theirs if actor is None or u != actor.id]
    if why == TAKEN_OUT and told:
        notify(
            db,
            told,
            "conversation.taken_out",
            f"{actor.display_name if actor else 'Horatio'} took {member.character_name} out of"
            f" the private conversation {title}.",
            f"/characters/{character_id}/conversations",
            troupe_id=conversation.troupe_id,
            character_id=character_id,
        )
    if len(rest) < 2:
        mark_closing(db, conversation, ALONE, now(), by=actor)


def rename(db: Session, actor: User, conversation: Conversation, name: str) -> None:
    """Rename a conversation of three or more characters: its asker or the troupe's
    staff. The worker renames its channel."""
    if not renaming(db, actor, conversation):
        raise forbidden(
            "Only its asker and the troupe's staff rename a conversation of three or more."
        )
    slug = check_name(name, conversation.place)
    if slug == conversation.chosen_name:
        return
    was = title_of(db, conversation)
    conversation.chosen_name = slug
    queue(conversation)
    audit.record(
        db,
        actor,
        "conversation.renamed",
        troupe_id=conversation.troupe_id,
        was=was,
        name=slug if in_horatio(conversation) else f"#{slug}",
    )


# --- closing (#1466) -----------------------------------------------------------------------


def mark_closing(
    db: Session,
    conversation: Conversation,
    reason: str,
    at: datetime,
    by: User | None = None,
    merged_into: Conversation | None = None,
) -> None:
    """Mark a conversation to close at `at`, for `reason`. One not yet made has no
    channel to keep, and closes at once. One left with one character, or the same set
    as another, no longer stands for a set of characters. #1466 closes those due,
    saving their history, and calls `closed`. One a member ended (#1507) closes as it
    is, whatever else happens to it meanwhile."""
    if ended(conversation):
        return
    if reason in (ALONE, DUPLICATE):
        conversation.members_key = None
    conversation.merged_into_id = merged_into.id if merged_into else None
    if conversation.state in (WAITING, ASKING, QUEUED):
        closed(db, conversation)
        return
    conversation.closing_at = at
    conversation.closing_reason = reason
    conversation.closing_by_id = by.id if by else None
    audit.record(
        db,
        by,
        "conversation.closing",
        troupe_id=conversation.troupe_id,
        conversation=title_of(db, conversation),
        why=CLOSING_WORDS[reason],
    )


CLOSING_WORDS = {
    DEPARTED: "a character in it has died or retired",
    ARCHIVED: "someone in it chose to archive it",
    ALONE: "it has one character left",
    DUPLICATE: "its characters have another conversation",
    IDLE: "nobody has written in it for a while",
    BY_HAND: "the troupe's staff closed it",
    ENDED: "a member ended it",
}


def keep_open(db: Session, conversation: Conversation, *reasons: str) -> bool:
    """Lift the mark to close, if it was for one of `reasons` (any, with none).
    Returns whether it was lifted."""
    if conversation.closing_at is None or (reasons and conversation.closing_reason not in reasons):
        return False
    conversation.closing_at = None
    conversation.closing_reason = None
    conversation.closing_by_id = None
    return True


def closing_due(db: Session, at: datetime | None = None) -> list[Conversation]:
    """The conversations whose time to close has come, for #1466 to close."""
    return list(
        db.scalars(
            select(Conversation)
            .where(
                Conversation.state == MADE,
                Conversation.closing_at.is_not(None),
                Conversation.closing_at <= (at or now()),
            )
            .order_by(Conversation.closing_at, Conversation.id)
        )
    )


def closed(db: Session, conversation: Conversation) -> None:
    """The conversation is closed: its channel is gone (#1466 deletes it once its
    history is saved), or it never had one. Asking for its set again reopens it."""
    was = conversation.state
    conversation.state = CLOSED
    conversation.closed_at = now()
    conversation.closing_at = None
    conversation.closing_try_at = None
    conversation.due_at = None
    conversation.waiting = {}
    unheld(conversation)
    if was == ASKING:
        # Its request waiting for busy characters ends with it (#1508).
        from horatio import conversation_requests

        conversation_requests.ended_with(db, conversation)
    audit.record(
        db,
        None,
        "conversation.closed",
        troupe_id=conversation.troupe_id,
        conversation=title_of(db, conversation),
    )


# --- making it, through the worker ---------------------------------------------------------


def queue(conversation: Conversation, at: datetime | None = None) -> None:
    """Have the worker make it, or bring its channel into step, now. One held in
    Horatio has no channel (#1510)."""
    if conversation.state in (QUEUED, MADE) and not in_horatio(conversation):
        conversation.due_at = at or now()


def changed(db: Session, character: Character) -> int:
    """Call when a character is renamed, moved to another player or another troupe,
    or an NPC is assigned or taken back: the conversations it is in are brought into
    step. Returns how many; commits nothing."""
    found = list(
        db.scalars(
            select(Conversation)
            .join(ConversationMember, ConversationMember.conversation_id == Conversation.id)
            .where(
                ConversationMember.character_id == character.id,
                ConversationMember.left_at.is_(None),
                Conversation.state.in_((QUEUED, MADE)),
            )
        )
    )
    for conversation in found:
        queue(conversation)
    for member in db.scalars(
        select(ConversationMember).where(
            ConversationMember.character_id == character.id,
            ConversationMember.left_at.is_(None),
        )
    ):
        member.character_name = character.name
    return len(found)


def player_changed(db: Session, user: User) -> int:
    """Call when a player links their Discord account, or a storyteller confirms the
    one their typed username found: the conversations they are waiting on let them in.
    Returns how many; commits nothing."""
    count = 0
    for conversation in db.scalars(
        select(Conversation).where(
            Conversation.state == MADE, Conversation.waiting.has_key(str(user.id))
        )
    ):
        queue(conversation)
        count += 1
    return count


def staff_roles_changed(db: Session, troupe_id: uuid.UUID) -> None:
    """The troupe's staff roles changed: every channel lets the new ones in and the old
    ones out."""
    for conversation in db.scalars(
        select(Conversation).where(Conversation.troupe_id == troupe_id, Conversation.state == MADE)
    ):
        queue(conversation)


def work_due(db: Session, at: datetime | None = None) -> int:
    """Make the queued conversations, and bring those changed into step, `PER_ROUND` a
    troupe each round, each in its own transaction. Discord asking Horatio to slow down
    stops that troupe's round and waits. Returns how many were tried."""
    at = at or now()
    found = db.execute(
        select(Conversation.troupe_id, Conversation.id)
        .where(
            Conversation.place == DISCORD,
            Conversation.state.in_((QUEUED, MADE)),
            Conversation.due_at.is_not(None),
            Conversation.due_at <= at,
        )
        .order_by(Conversation.due_at, Conversation.id)
    ).all()
    by_troupe: dict[uuid.UUID, list[uuid.UUID]] = {}
    for troupe_id, conversation_id in found:
        by_troupe.setdefault(troupe_id, []).append(conversation_id)
    tried = 0
    for troupe_id, ids in by_troupe.items():
        for conversation_id in ids[:PER_ROUND]:
            row = discord_channels.locked(db, troupe_id)
            conversation = db.scalar(
                select(Conversation).where(Conversation.id == conversation_id).with_for_update()
            )
            if (
                conversation is None
                or conversation.state not in (QUEUED, MADE)
                or conversation.due_at is None
                or conversation.due_at > at
            ):
                db.commit()
                continue
            tried += 1
            try:
                work(db, row, conversation, at)
            except SendError as error:
                # Discord asked Horatio to wait: the troupe's round stops, and its due
                # conversations wait as long.
                db.rollback()
                wait = max(SLOW_DOWN, timedelta(seconds=error.retry_after or 0))
                for each in db.scalars(
                    select(Conversation).where(Conversation.id.in_(ids)).with_for_update()
                ):
                    if each.due_at is not None and each.due_at <= at:
                        each.due_at = at + wait
                db.commit()
                break
            db.commit()
    return tried


def work_due_now() -> int:
    """`work_due` in a session of its own, for the delivery worker."""
    from horatio.db import get_sessionmaker

    if not discord.configured():
        return 0
    with get_sessionmaker()() as db:
        return work_due(db)


def player_rule(conversation: Conversation, access: discord.BotAccess) -> tuple[int, int]:
    """What a member of the conversation is allowed and denied in its channel: read and
    write, or on hold (#1508) read only, denied what the bot may deny of writing."""
    if conversation.held_at is None:
        return discord_channels.PLAYER_ALLOW, 0
    deny = discord.WRITING & access.server_permissions()
    return discord_channels.PLAYER_ALLOW & ~deny, deny


def fits_rule(rule: Mapping[str, Any] | None, allow: int, deny: int) -> bool:
    """Whether a channel's overwrite allows `allow` and denies `deny`."""
    return discord_channels.allows(rule, allow) and (
        rule is not None and int(rule.get("deny", 0)) & deny == deny
    )


def work(
    db: Session, row: TroupeConnector | None, conversation: Conversation, at: datetime
) -> None:
    """Make a queued conversation's channel, or bring a made one's into step. Records
    what holds it up. Commits nothing; raises SendError when Discord asks Horatio to
    wait (nothing is changed then)."""
    conversation.due_at = None
    if row is None or not row.settings.get("guild_id"):
        conversation.note = "Waiting for the troupe's Discord server to be connected."
        conversation.due_at = at + TRY_AGAIN
        return
    from horatio import conversation_departures

    try:
        if conversation.state == QUEUED:
            build(db, row, conversation, at)
        else:
            step(db, row, conversation, at, full=False)
        if conversation.state == MADE:
            # What Horatio says once a character in it dies or retires.
            conversation_departures.post_due(db, conversation)
    except SendError as error:
        if error.retry:
            raise
        conversation.note = f"Horatio couldn't reach its channel: {error.reason}"
        conversation.due_at = at + TRY_AGAIN


@dataclass(frozen=True)
class Seat:
    """One person let into a conversation's channel, or waiting to be."""

    user: User
    characters: tuple[Character, ...]
    # Their Discord id, when Horatio knows it.
    discord_id: str | None
    kind: str


def seats(db: Session, conversation: Conversation, managed: dict[str, Any]) -> list[Seat]:
    found: list[Seat] = []
    for user_id, characters in people(db, conversation).items():
        user = db.get(User, user_id)
        if user is None:
            continue
        kind, discord_id = discord_channels.discord_of(managed, user)
        found.append(Seat(user, tuple(characters), discord_id, kind))
    return found


def server_of(settings: Mapping[str, Any], guild_id: str) -> discord_servers.Server | None:
    return next((s for s in discord_servers.servers(settings) if s.guild_id == guild_id), None)


def staff_roles_on(
    settings: Mapping[str, Any], managed: Mapping[str, Any], access: discord.BotAccess
) -> list[str]:
    """The troupe's staff roles on this server: on the main server, those chosen; on an
    overflow server, its roles with the same names. Raises SendError."""
    chosen = [str(r) for r in managed.get("staff_roles") or []]
    if not chosen:
        return []
    guild = access.guild_id
    if guild == str(settings.get("guild_id")):
        return [r for r in chosen if r in access.roles and r != guild]
    main = discord.bot_access(str(settings["guild_id"]))
    names = {r.name for r in main.named_roles if r.id in chosen}
    return [r.id for r in access.named_roles if r.name in names]


def tell_staff(db: Session, troupe: Troupe, kind: str, text: str) -> None:
    notify(
        db,
        staff_for(db, troupe, TroupeAction.MANAGE_CONVERSATIONS),
        kind,
        text,
        f"/troupes/{troupe.id}/conversations",
        troupe_id=troupe.id,
    )


def build(db: Session, row: TroupeConnector, conversation: Conversation, at: datetime) -> None:
    """Make a queued conversation's channel on the first server with room. Raises
    SendError."""
    troupe = db.get_one(Troupe, conversation.troupe_id)
    settings = row.settings
    parts = settings_of(settings)
    managed = discord_channels.managed(settings)
    characters = characters_of(db, conversation)
    if len(characters) < 2:
        closed(db, conversation)
        return
    place = discord_servers.place_for(settings, categories(settings))
    if place is None:
        conversation.note = (
            "Every one of the troupe's Discord servers is full: Horatio makes it once one"
            " has room, or another server is added."
        )
        conversation.due_at = at + TRY_AGAIN
        if not parts["full_told"]:
            parts["full_told"] = True
            save(row, parts)
            tell_staff(
                db,
                troupe,
                "conversation.full",
                f"Every one of {troupe.name}'s Discord servers is full, so conversations wait."
                " Add another server, or make room on one.",
            )
        return
    if parts["full_told"]:
        parts["full_told"] = False
    guild = place.guild_id
    server = server_of(settings, guild)
    assert server is not None
    access = discord.bot_access(guild)
    lacks = discord.missing(access.server_permissions(), discord.FOR_CHANNELS)
    if lacks:
        conversation.note = (
            f"The Horatio bot needs {discord.listed(lacks)} on {server.name} to make it."
        )
        conversation.due_at = at + TRY_AGAIN
        return
    roles = staff_roles_on(settings, managed, access)
    category = place.category or new_category(parts, place, access, roles)
    taken = {str(c.get("name", "")) for c in place.channels}
    slug = slug_for(conversation, characters)
    name = discord_channels.unique_name(slug, taken)
    seated, waiting = placed(
        db, troupe, conversation, seats(db, conversation, managed), managed, access, server
    )
    topic = topic_for(characters)
    allow, deny = player_rule(conversation, access)
    rules = discord_channels.overwrites(guild, access.bot_id, roles, None) + [
        {
            "id": s.discord_id,
            "type": discord_channels.MEMBER,
            "allow": str(allow),
            "deny": str(deny),
        }
        for s in seated
    ]
    made = discord.create_channel(
        guild,
        {
            "name": name,
            "type": 0,
            "parent_id": category,
            "topic": topic,
            "permission_overwrites": rules,
        },
    )
    channel = str(made["id"])
    discord_servers.queue_sort(row, guild, [category])
    discord_channels.save(row, managed)
    save(row, {**settings_of(row.settings), "categories": parts["categories"], "full_told": False})
    conversation.state = MADE
    conversation.guild_id = guild
    conversation.category_id = category
    conversation.channel_id = channel
    conversation.channel_name = name
    conversation.made_at = at
    conversation.note = None
    # A new channel: none of its history is saved yet (#1508).
    conversation.saved_through = None
    conversation.given = {
        "slug": slug,
        "topic": topic,
        "people": [s.discord_id for s in seated],
        "roles": roles,
        "held": conversation.held_at is not None,
    }
    conversation.waiting = waiting
    if any(w["status"] == ABSENT for w in waiting.values()):
        conversation.due_at = at + LOOK_AGAIN
    # Reopened: the new channel starts with a link to its history (#1466).
    from horatio import conversation_closing

    conversation_closing.history_said(db, conversation, channel)
    # And with the End the conversation button (#1507).
    from horatio import conversation_ending

    conversation_ending.button_said(db, conversation, channel)
    audit.record(
        db,
        None,
        "conversation.made",
        troupe_id=troupe.id,
        conversation=f"#{name}",
        server=server.name,
    )
    for seat in seated:
        tell_ready(db, troupe, conversation, seat)


def tell_ready(db: Session, troupe: Troupe, conversation: Conversation, seat: Seat) -> None:
    others = [m.character_name for m in members(db, conversation)]
    mine = {c.name for c in seat.characters}
    with_whom = listed([n for n in others if n not in mine]) or listed(others)
    notify(
        db,
        [seat.user.id],
        "conversation.ready",
        f"{listed(sorted(mine, key=str.casefold))}'s private conversation with {with_whom} is"
        f" ready on Discord: #{conversation.channel_name}.",
        link_of(conversation) or page_of(conversation),
        troupe_id=troupe.id,
        character_id=seat.characters[0].id,
    )


def new_category(
    parts: dict[str, Any],
    place: discord_servers.Place,
    access: discord.BotAccess,
    roles: Sequence[str],
) -> str:
    """Make another of Horatio's conversation categories on the server: chat-1, chat-2…,
    the first name not taken there. Raises SendError."""
    guild = place.guild_id
    names = {
        str(c.get("name", "")).casefold()
        for c in place.channels
        if c.get("type") == discord_servers.CATEGORY
    }
    n = 1
    while f"{CATEGORY_PREFIX}{n}" in names:
        n += 1
    made = discord.create_channel(
        guild,
        {
            "name": f"{CATEGORY_PREFIX}{n}",
            "type": discord_servers.CATEGORY,
            "permission_overwrites": discord_channels.overwrites(guild, access.bot_id, roles, None),
        },
    )
    present = {
        str(c.get("id")) for c in place.channels if c.get("type") == discord_servers.CATEGORY
    }
    mine = [c for c in parts["categories"].get(guild, []) if c in present]
    parts["categories"][guild] = [*mine, str(made["id"])]
    return str(made["id"])


def placed(
    db: Session,
    troupe: Troupe,
    conversation: Conversation,
    found: Sequence[Seat],
    managed: dict[str, Any],
    access: discord.BotAccess,
    server: discord_servers.Server,
) -> tuple[list[Seat], dict[str, Any]]:
    """Of the people to let in, those on the server, and what the others wait for:
    an invite (sent through the bell), a storyteller to confirm their typed username,
    or a Discord account. Raises SendError."""
    seated: list[Seat] = []
    waiting: dict[str, Any] = {}
    before = conversation.waiting or {}
    for seat in found:
        key = str(seat.user.id)
        since = (before.get(key) or {}).get("since") or now().isoformat()
        if seat.discord_id is None:
            if seat.kind == "typed" and key not in managed["pending"]:
                discord_channels.typed_match(
                    managed, access.guild_id, seat.user, seat.characters[0]
                )
            waiting[key] = {
                "status": CONFIRM if seat.kind == "typed" else NO_DISCORD,
                "name": seat.user.display_name,
                "since": since,
            }
            continue
        if discord.find_member(access.guild_id, seat.discord_id) is None:
            shown = conversation.channel_name or slug_for(
                conversation, characters_of(db, conversation)
            )
            asker = db.get(User, conversation.asked_by_id)
            assert asker is not None
            discord_channels.invite(
                db,
                managed,
                access,
                access.guild_id,
                troupe,
                seat.characters[0],
                seat.user,
                asker,
                overflow=None if server.main else server,
                where=f"where {seat.characters[0].name}'s private conversation #{shown} is",
            )
            waiting[key] = {"status": ABSENT, "name": seat.user.display_name, "since": since}
            continue
        seated.append(seat)
    return seated, waiting


def step(
    db: Session, row: TroupeConnector, conversation: Conversation, at: datetime, *, full: bool
) -> list[str]:
    """Bring a made conversation's channel into step: its name (one of two characters
    follows their names; a chosen name changes only when chosen again), its topic, the
    staff roles and the people let in. Changes only what Horatio set itself, or with
    `full` everything Horatio sets, as when staff ask it to fix the channel. Returns
    what changed, in words. Raises SendError."""
    troupe = db.get_one(Troupe, conversation.troupe_id)
    settings = row.settings
    managed = discord_channels.managed(settings)
    guild = str(conversation.guild_id)
    server = server_of(settings, guild)
    channel_id = str(conversation.channel_id)
    if server is None:
        conversation.note = "Its Discord server is no longer one of the troupe's."
        return []
    found = discord.guild_channels(guild)
    channel = next((c for c in found if str(c.get("id")) == channel_id), None)
    if channel is None:
        problem(db, troupe, conversation, DELETED, "Its channel was deleted on Discord.", REMAKE)
        return []
    access = discord.bot_access(guild)
    characters = characters_of(db, conversation)
    given = dict(conversation.given or {})
    rules = discord_channels.rules_of(channel)
    done: list[str] = []

    slug = slug_for(conversation, characters)
    name = str(channel.get("name", ""))
    if not discord_channels.fits(name, slug) and (full or slug != given.get("slug")):
        taken = {str(c.get("name", "")) for c in found if str(c.get("id")) != channel_id}
        new = discord_channels.unique_name(slug, taken)
        discord.rename_channel(channel_id, new)
        done.append(f"renamed #{name} to #{new}")
        name = new
        parent = str(channel.get("parent_id") or "")
        if parent in categories(settings).get(guild, []):
            discord_servers.queue_sort(row, guild, [parent])
    conversation.channel_name = name
    topic = topic_for(characters)
    if topic != given.get("topic") or (full and channel.get("topic") != topic):
        discord.edit_channel(channel_id, {"topic": topic})
        done.append("updated its topic")

    if full:
        everyone = rules.get(guild)
        if everyone is None or not int(everyone.get("deny", 0)) & discord.VIEW_CHANNEL:
            allow = int((everyone or {}).get("allow", 0)) & ~discord.VIEW_CHANNEL
            deny = int((everyone or {}).get("deny", 0)) | discord.VIEW_CHANNEL
            discord.set_permission(channel_id, guild, discord_channels.ROLE, allow, deny)
            done.append("kept everyone else out")
        if not discord_channels.allows(rules.get(access.bot_id), discord_channels.BOT_ALLOW):
            discord.set_permission(
                channel_id, access.bot_id, discord_channels.MEMBER, discord_channels.BOT_ALLOW, 0
            )
            done.append("let the Horatio bot in")

    roles = staff_roles_on(settings, managed, access)
    given_roles = [str(r) for r in given.get("roles") or []]
    for role in given_roles:
        if role not in roles and role in rules:
            discord.remove_permission(channel_id, role)
            done.append("took a staff role out")
    for role in roles:
        if not discord_channels.allows(rules.get(role), discord_channels.STAFF_ALLOW) and (
            full or role not in given_roles
        ):
            discord.set_permission(
                channel_id, role, discord_channels.ROLE, discord_channels.STAFF_ALLOW, 0
            )
            done.append("let a staff role in")

    seated, waiting = placed(
        db, troupe, conversation, seats(db, conversation, managed), managed, access, server
    )
    wanted = {s.discord_id for s in seated if s.discord_id}
    given_people = {str(p) for p in given.get("people") or []}
    for person in given_people - wanted:
        if person in rules:
            discord.remove_permission(channel_id, person)
            done.append("took someone out")
    newly: list[Seat] = []
    # On hold (#1508): every member reads it and writes nothing, until it is taken off.
    held_now = conversation.held_at is not None
    flipped = bool(given.get("held")) != held_now
    allow, deny = player_rule(conversation, access)
    for seat in seated:
        assert seat.discord_id is not None
        if not fits_rule(rules.get(seat.discord_id), allow, deny) and (
            full or seat.discord_id not in given_people or flipped
        ):
            discord.set_permission(
                channel_id, seat.discord_id, discord_channels.MEMBER, allow, deny
            )
            if seat.discord_id not in given_people:
                done.append(f"let {seat.user.display_name} in")
                newly.append(seat)
            elif flipped:
                done.append(
                    f"{'made it read-only' if held_now else 'let them write again'} for"
                    f" {seat.user.display_name}"
                )
            else:
                done.append(f"let {seat.user.display_name} in")
    discord_channels.save(row, managed)
    conversation.given = {
        "slug": slug,
        "topic": topic,
        "people": sorted(wanted),
        "roles": roles,
        "held": held_now,
    }
    conversation.waiting = waiting
    conversation.note = None
    if full:
        conversation.problems = {}
    else:
        conversation.problems = {
            k: v for k, v in (conversation.problems or {}).items() if k not in (NAME, ACCESS)
        }
    absent_since = [
        datetime.fromisoformat(w["since"]) for w in waiting.values() if w["status"] == ABSENT
    ]
    if absent_since and at - min(absent_since) < LOOK_FOR:
        conversation.due_at = at + LOOK_AGAIN
    for seat in newly:
        tell_ready(db, troupe, conversation, seat)
    if done:
        audit.record(
            db,
            None,
            "conversation.kept",
            troupe_id=troupe.id,
            conversation=f"#{name}",
            changes="; ".join(done),
        )
    return done


# --- the daily check ------------------------------------------------------------------------


def problem(
    db: Session, troupe: Troupe, conversation: Conversation, kind: str, note: str, fix: str | None
) -> None:
    """Record what is wrong with a conversation's channel. The troupe's staff hear of
    it the first time it's found; never again while it lasts."""
    problems = dict(conversation.problems or {})
    if kind in problems:
        problems[kind] = {**problems[kind], "note": note, "fix": fix}
        conversation.problems = problems
        return
    problems[kind] = {"note": note, "fix": fix, "since": now().isoformat()}
    conversation.problems = problems
    tell_staff(db, troupe, "conversation.problem", f"{title_of(db, conversation)}: {note}")


def check(
    db: Session,
    row: TroupeConnector,
    looked: Mapping[str, tuple[discord.BotAccess, list[dict[str, Any]]]],
    at: datetime,
) -> None:
    """The daily check, for the troupe's conversation channels on the servers Discord
    listed (`looked`, by server): one deleted, renamed or opened up by hand is recorded
    for staff, and one Horatio should have changed, or with someone it is waiting for,
    is queued to be brought into step. Commits nothing."""
    troupe = db.get_one(Troupe, row.troupe_id)
    for conversation in db.scalars(
        select(Conversation).where(
            Conversation.troupe_id == row.troupe_id,
            Conversation.state == MADE,
            Conversation.place == DISCORD,
        )
    ):
        server = looked.get(str(conversation.guild_id))
        if server is None:
            continue
        access, found = server
        by_id = {str(c.get("id")): c for c in found}
        channel = by_id.get(str(conversation.channel_id))
        seen: set[str] = set()
        if channel is None:
            problem(
                db, troupe, conversation, DELETED, "Its channel was deleted on Discord.", REMAKE
            )
            seen.add(DELETED)
        else:
            given = conversation.given or {}
            name = str(channel.get("name", ""))
            characters = characters_of(db, conversation)
            if not discord_channels.fits(name, str(given.get("slug") or "")):
                problem(
                    db,
                    troupe,
                    conversation,
                    NAME,
                    f"Its channel #{name} was renamed on Discord.",
                    FIX,
                )
                seen.add(NAME)
            rules = discord_channels.rules_of(channel)
            shut: list[str] = []
            everyone = rules.get(access.guild_id)
            if everyone is None or not int(everyone.get("deny", 0)) & discord.VIEW_CHANNEL:
                shut.append("everyone can see it")
            if not discord_channels.allows(rules.get(access.bot_id), discord_channels.BOT_ALLOW):
                shut.append("the Horatio bot isn't let in")
            needs = player_rule(conversation, access)[0]
            if any(
                not discord_channels.allows(rules.get(str(p)), needs)
                for p in given.get("people") or []
            ):
                shut.append("someone in it isn't let in")
            if shut:
                problem(
                    db,
                    troupe,
                    conversation,
                    ACCESS,
                    f"#{name} was changed on Discord: {'; '.join(shut)}.",
                    FIX,
                )
                seen.add(ACCESS)
            behind = (
                slug_for(conversation, characters) != given.get("slug")
                or topic_for(characters) != given.get("topic")
                or bool(given.get("held")) != (conversation.held_at is not None)
            )
            if behind or conversation.waiting:
                queue(conversation, at)
        conversation.problems = {
            k: v for k, v in (conversation.problems or {}).items() if k in seen
        }
    # How full each server is, and which conversations have gone quiet (#1466).
    from horatio import conversation_closing

    conversation_closing.fullness(row, looked)
    conversation_closing.check_idle(db, row, looked, at)


FIX_WORDS = {FIX: "put its channel right", REMAKE: "made its channel again"}


def fix(db: Session, actor: User, conversation: Conversation, how: str) -> list[str]:
    """Put a conversation's channel right, as staff ask: `fix` sets everything Horatio
    sets on it again; `remake` makes a channel deleted on Discord again. Commits
    nothing. Raises SendError when Discord could not be asked."""
    if how not in FIX_WORDS:
        raise unprocessable("Horatio has no such fix.")
    if conversation.state != MADE:
        raise conflict("Only a conversation made on Discord can be put right.")
    row = discord_channels.locked(db, conversation.troupe_id)
    if row is None or not row.settings.get("guild_id"):
        raise conflict("Connect a Discord server first.")
    if how == REMAKE:
        conversation.state = QUEUED
        conversation.channel_id = None
        conversation.channel_name = None
        conversation.category_id = None
        conversation.given = {}
        conversation.problems = {}
        conversation.due_at = now()
        done = ["queued its channel to be made again"]
    else:
        done = step(db, row, conversation, now(), full=True)
    audit.record(
        db,
        actor,
        "conversation.fixed",
        troupe_id=conversation.troupe_id,
        conversation=title_of(db, conversation),
        what=FIX_WORDS[how],
    )
    return done


def counts_by_state(db: Session, troupe_id: uuid.UUID) -> dict[str, int]:
    return {
        state: count
        for state, count in db.execute(
            select(Conversation.state, func.count())
            .where(Conversation.troupe_id == troupe_id)
            .group_by(Conversation.state)
        )
    }


def of_character(db: Session, character: Character) -> list[Conversation]:
    """The conversations a character is in, or was asked for as, not closed long ago:
    the live ones, and the closed ones it is still in, newest first."""
    in_it = select(ConversationMember.conversation_id).where(
        ConversationMember.character_id == character.id,
        ConversationMember.left_at.is_(None),
    )
    return list(
        db.scalars(
            select(Conversation)
            .where(Conversation.id.in_(in_it))
            .order_by(Conversation.asked_at.desc(), Conversation.id)
        )
    )
