"""A troupe's Discord servers: its main server and its overflow servers (#1464).

Discord allows 500 channels in a server, categories included, and 50 in a category.
A troupe with many players can outgrow one server, so as well as its main server
(the one it connected first, `guild_id`) it can add overflow servers, in order,
through the same "add the Horatio bot" flow (horatio.api.discord). Every player
joins every server; Horatio invites anyone missing from a server it needs them on
through the bell (horatio.discord_channels.invite).

Results, posts, the In-Character channel and the character channels (#855) stay on
the main server. Only new channels that may go anywhere, such as player
conversations (#1465), use the overflow servers: `place_for` says where one can go,
counting what is really on Discord, so channels made by hand, or by another bot,
count too.

Horatio keeps every category it made in alphabetical order, each on its own: a
channel never moves to another category or server to keep order. Discord puts a new
channel at the bottom of its category, so after a channel is made, reopened or
renamed its category is queued (`queue_sort`), and the daily check queues any
someone dragged out of order by hand. The delivery worker sorts them (`sort_due`),
one call per server, waiting when Discord asks it to.

Kept in the troupe's Discord connector settings: the overflow servers, in order,
under `servers`, and the categories waiting to be sorted under `sorting`.
"""

import copy
import uuid
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio.connectors import SendError, discord
from horatio.models import TroupeConnector

SERVERS = "servers"
SORTING = "sorting"
# Discord's limits: channels in one server, categories included, and in one category.
SERVER_LIMIT = 500
CATEGORY_LIMIT = 50
# Discord's channel type for a category.
CATEGORY = 4
# How long the worker waits at least when Discord asks it to slow down.
SLOW_DOWN = timedelta(seconds=60)


def now() -> datetime:
    """The current time; tests replace this."""
    return datetime.now(UTC)


@dataclass(frozen=True)
class Server:
    """One of a troupe's Discord servers: the main one, or an overflow one."""

    guild_id: str
    name: str
    main: bool


def overflow(settings: Mapping[str, Any]) -> list[dict[str, str]]:
    """The troupe's overflow servers, in order, as stored: {"guild_id", "guild_name"}."""
    return [
        {"guild_id": str(s["guild_id"]), "guild_name": str(s.get("guild_name") or s["guild_id"])}
        for s in settings.get(SERVERS) or []
        if s.get("guild_id")
    ]


def servers(settings: Mapping[str, Any]) -> list[Server]:
    """Every server the troupe has connected: the main server first, then its
    overflow servers in order. Empty with none connected."""
    main = settings.get("guild_id")
    if not main:
        return []
    return [
        Server(str(main), str(settings.get("guild_name") or main), True),
        *(Server(s["guild_id"], s["guild_name"], False) for s in overflow(settings)),
    ]


def horatio_categories(settings: Mapping[str, Any]) -> dict[str, list[str]]:
    """Every category Horatio made, by server, which it keeps in alphabetical order:
    the character channels' categories (#855), on the main server, and the
    conversations' (#1465, `chat-1`, `chat-2`…) on any."""
    found: dict[str, list[str]] = {}
    main = settings.get("guild_id")
    characters = (settings.get("managed") or {}).get("categories") or []
    if main and characters:
        found[str(main)] = [str(c) for c in characters]
    talks = (settings.get("conversations") or {}).get("categories") or {}
    for guild, ids in talks.items():
        if ids:
            found[str(guild)] = [*found.get(str(guild), []), *(str(c) for c in ids)]
    return found


# --- room ----------------------------------------------------------------------------


def children(found: Sequence[Mapping[str, Any]]) -> Counter[str]:
    """How many channels each category holds, by its id."""
    return Counter(str(c.get("parent_id") or "") for c in found if c.get("type") != CATEGORY)


def free(found: Sequence[Mapping[str, Any]]) -> int:
    """How many more channels, categories included, the server can take."""
    return max(SERVER_LIMIT - len(found), 0)


def category_with_room(found: Sequence[Mapping[str, Any]], categories: Sequence[str]) -> str | None:
    """The first of these categories that is still on the server and has room for
    another channel, while the server has room for one; None when none has."""
    if free(found) < 1:
        return None
    present = {str(c.get("id")) for c in found if c.get("type") == CATEGORY}
    counts = children(found)
    return next(
        (c for c in categories if c in present and counts[c] < CATEGORY_LIMIT),
        None,
    )


@dataclass(frozen=True)
class Place:
    """Where a new channel can go: a server, and one of the given categories there
    with room, or None when a new category is to be made on that server first (it
    has room for both). With the server's channels as Discord listed them just now,
    to find a name not taken."""

    guild_id: str
    category: str | None
    channels: list[dict[str, Any]]


def place_for(settings: Mapping[str, Any], categories: Mapping[str, Sequence[str]]) -> Place | None:
    """Where a new channel can go: the first of the troupe's servers (the main
    server, then its overflow servers in order) with room, in the first of its
    `categories` (Horatio's own, of the kind wanted, by server id) with room; or,
    on the first server with room for a category and a channel, a new category.
    None when every server is full. Counts what is really on Discord, one call per
    server, stopping at the first with room. A server Discord won't list (the bot
    was removed, say) is passed over; the daily check says so. Raises SendError when
    Discord asks Horatio to wait, or can't be reached."""
    for server in servers(settings):
        try:
            found = discord.guild_channels(server.guild_id)
        except SendError as error:
            if error.retry:
                raise
            continue
        category = category_with_room(found, categories.get(server.guild_id) or ())
        if category is not None:
            return Place(server.guild_id, category, found)
        if free(found) >= 2:
            return Place(server.guild_id, None, found)
    return None


@dataclass(frozen=True)
class CategoryCount:
    id: str
    name: str
    channels: int


def counts(
    found: Sequence[Mapping[str, Any]], categories: Sequence[str]
) -> tuple[int, list[CategoryCount]]:
    """How many channels the server has, categories included, and how many each of
    these categories (those still on the server) holds, for staff to see how full
    they are."""
    by_id = {str(c.get("id")): c for c in found if c.get("type") == CATEGORY}
    inside = children(found)
    return len(found), [
        CategoryCount(c, str(by_id[c].get("name") or ""), inside[c])
        for c in categories
        if c in by_id
    ]


# --- alphabetical order --------------------------------------------------------------


def in_order(found: Sequence[Mapping[str, Any]], category: str) -> list[Mapping[str, Any]]:
    """A category's channels in the order Horatio keeps them: by name, alphabetical."""
    return sorted(
        (
            c
            for c in found
            if str(c.get("parent_id") or "") == category and c.get("type") != CATEGORY
        ),
        key=lambda c: (str(c.get("name") or "").casefold(), str(c.get("id"))),
    )


def shown(found: Sequence[Mapping[str, Any]], category: str) -> list[str]:
    """A category's channels in the order Discord shows them now, by id."""
    inside = [
        c for c in found if str(c.get("parent_id") or "") == category and c.get("type") != CATEGORY
    ]
    inside.sort(key=lambda c: (int(c.get("position") or 0), str(c.get("id"))))
    return [str(c.get("id")) for c in inside]


def out_of_order(found: Sequence[Mapping[str, Any]], categories: Iterable[str]) -> list[str]:
    """Those of these categories whose channels aren't in alphabetical order."""
    return [
        c for c in categories if shown(found, c) != [str(x.get("id")) for x in in_order(found, c)]
    ]


def positions(
    found: Sequence[Mapping[str, Any]], categories: Iterable[str]
) -> list[dict[str, Any]]:
    """A complete order for every channel in each of these categories, counted from
    0 in each. Discord's positions can have gaps and repeats, so Horatio never puts
    one channel among the rest: it sends them all."""
    return [
        {"id": str(c.get("id")), "position": n}
        for category in dict.fromkeys(categories)
        for n, c in enumerate(in_order(found, category))
    ]


def sort_server(guild_id: str, categories: Sequence[str]) -> bool:
    """Put these categories of the server in alphabetical order, in one call, if
    any is out of order. Returns whether Discord was asked. Raises SendError."""
    found = discord.guild_channels(guild_id)
    present = {str(c.get("id")) for c in found if c.get("type") == CATEGORY}
    wanted = out_of_order(found, [c for c in categories if c in present])
    if not wanted:
        return False
    discord.sort_channels(guild_id, positions(found, wanted))
    return True


def sorting(settings: Mapping[str, Any]) -> dict[str, Any]:
    """The categories waiting to be sorted, by server, and when the worker may next
    try, with every part present."""
    found = copy.deepcopy(dict(settings.get(SORTING) or {}))
    found.setdefault("queue", {})
    found.setdefault("next_at", None)
    return found


def queue_sort(row: TroupeConnector, guild_id: str, categories: Iterable[str]) -> None:
    """Queue these categories of Horatio's on one of the troupe's servers to be put
    in alphabetical order by the worker. Call after a channel in one is made,
    reopened or renamed. Commits nothing."""
    wanted = [str(c) for c in categories if c]
    if not wanted:
        return
    state = sorting(row.settings)
    queued = state["queue"].setdefault(str(guild_id), [])
    queued += [c for c in wanted if c not in queued]
    row.settings = {**row.settings, SORTING: state}


def due_sort(settings: Mapping[str, Any], at: datetime) -> bool:
    state = settings.get(SORTING) or {}
    if not state.get("queue"):
        return False
    waiting = state.get("next_at")
    return not waiting or datetime.fromisoformat(waiting) <= at


def sort_due(db: Session, at: datetime | None = None) -> int:
    """Sort the queued categories, one call per server, each in its own transaction.
    Discord asking Horatio to slow down stops that troupe's round and waits; a
    server Discord refuses (the bot was removed, or lacks Manage Channels) is let
    go, and the daily check says why. Returns how many servers were sorted."""
    at = at or now()
    done = 0
    ids = [
        row.id
        for row in db.scalars(
            select(TroupeConnector)
            .where(TroupeConnector.kind == "discord")
            .order_by(TroupeConnector.id)
        )
        if due_sort(row.settings, at)
    ]
    for row_id in ids:
        while True:
            row = locked_row(db, row_id)
            if row is None or not due_sort(row.settings, at):
                db.commit()
                break
            state = sorting(row.settings)
            guild_id, categories = next(iter(state["queue"].items()))
            ours = {s.guild_id for s in servers(row.settings)}
            try:
                if guild_id in ours and sort_server(guild_id, categories):
                    done += 1
            except SendError as error:
                if error.retry:
                    wait = max(SLOW_DOWN, timedelta(seconds=error.retry_after or 0))
                    state["next_at"] = (at + wait).isoformat()
                    row.settings = {**row.settings, SORTING: state}
                    db.commit()
                    break
            state["queue"].pop(guild_id, None)
            state["next_at"] = None
            row.settings = {**row.settings, SORTING: state}
            db.commit()
    return done


def locked_row(db: Session, row_id: uuid.UUID) -> TroupeConnector | None:
    return db.scalar(select(TroupeConnector).where(TroupeConnector.id == row_id).with_for_update())
