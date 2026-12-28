"""Connecting a troupe's Discord server, and the channels to pick from."""

import secrets
import uuid
from datetime import datetime
from typing import Any, Literal
from urllib.parse import urlencode

from fastapi import HTTPException, Request, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel
from sqlalchemy import select, update

from horatio import (
    audit,
    conversations,
    discord_channels,
    discord_emoji,
    discord_servers,
    discord_webhooks,
    notification_choices,
)
from horatio.api import discord_account, discord_confirm, discord_sign_in
from horatio.api.connectors import SERVER_CHANGED, connector_row
from horatio.api.downtimes import staff_troupe
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession, MaybeUser, current_user
from horatio.auth.two_step import allowed_first, set_up_first
from horatio.connectors import SendError, discord
from horatio.db import waiting
from horatio.models import Character, NewsAgency, Troupe, TroupeConnector, User
from horatio.permissions import TroupeAction

router = APIRouter(tags=["connectors"])


class Invite(BaseModel):
    url: str


class ChannelOut(BaseModel):
    id: str
    name: str
    category: str | None
    private: bool
    # Of View Channels, Send Messages, Embed Links and Attach Files, those the
    # Horatio bot lacks here (#839), or None when Discord wouldn't say.
    missing: list[str] | None = None


class CharacterRef(BaseModel):
    id: uuid.UUID
    name: str
    # Its player turned off what the connector posts to its channel (#1077).
    channel_off: bool = False


class RoleOut(BaseModel):
    id: str
    name: str


class MatchOut(BaseModel):
    """The member a player's typed Discord username found, for a storyteller to
    confirm is them."""

    username: str
    display_name: str
    avatar: str | None


class ManagedCharacter(BaseModel):
    # What last happened when Horatio was asked for its channel, in words, or None.
    status: str | None
    note: str | None
    # Its channel is one Horatio made, and that channel.
    made: bool
    channel: str | None = None
    # How Horatio knows its player on Discord (horatio.discord_channels.discord_of).
    discord: Literal["verified", "confirmed", "typed", "none"]
    # The username they typed, or the one staff confirmed; None when verified or none.
    username: str | None
    match: MatchOut | None


class ChannelProblemOut(BaseModel):
    """Something wrong with a channel Horatio made (#856), or with one of the
    troupe's servers (#1464), and its fix, if any: "fix" (put it right), "remake"
    (make it again), "invite" (invite its player), "relink" (send its character's
    results there again) or "readd" (add the bot to the server again)."""

    key: str
    # The character, or None for a server as a whole.
    character_id: str | None
    name: str | None
    kind: str
    note: str
    fix: Literal["fix", "remake", "invite", "relink", "readd"] | None
    since: datetime
    # For a server's own problem: which server, and whether it's the main one.
    guild_id: str | None = None
    server: str | None = None
    main: bool = False


class ManagedOut(BaseModel):
    """Character channels Horatio makes on the server (#855), kept in step and
    checked (#856)."""

    on: bool
    # The server's roles let into every channel Horatio makes, by id.
    staff_roles: list[str]
    # The server's roles to choose them from; empty when Discord wouldn't say.
    roles: list[RoleOut]
    # What the bot lacks on the server to make channels, or None when Discord
    # wouldn't say.
    lacks: list[str] | None
    # Whether it may invite players who aren't on the server; None when unknown.
    can_invite: bool | None
    queued: int
    characters: dict[str, ManagedCharacter]
    # What a check found wrong, the oldest first.
    problems: list[ChannelProblemOut] = []
    # When Horatio last checked the channels, whether staff asked it to check again,
    # and how many channels wait to be brought into step.
    checked_at: datetime | None = None
    checking: bool = False
    syncing: int = 0


class CategoryCountOut(BaseModel):
    """One of Horatio's categories on a server, and how many channels it holds, of
    the 50 Discord allows."""

    id: str
    name: str
    channels: int


class ServerOut(BaseModel):
    """One of the troupe's servers (#1464): the main one first, then its overflow
    servers in order, with how full each is."""

    guild_id: str
    name: str
    main: bool
    # Channels on the server, categories included, of the 500 Discord allows; None
    # when Discord wouldn't say.
    channels: int | None
    # Horatio's own categories there.
    categories: list[CategoryCountOut]
    # On an overflow server, what the bot lacks there to make channels, or None
    # when Discord wouldn't say.
    lacks: list[str] | None = None
    # Why Discord wouldn't say, such as the bot having been removed from it, and
    # whether adding the bot again would help.
    problem: str | None = None
    readd: bool = False


class DiscordSetup(BaseModel):
    guild_id: str | None
    guild_name: str | None
    channels: list[ChannelOut]
    # The troupe's characters, to give each a channel.
    characters: list[CharacterRef]
    # A channel for each character whose name it matches, by character id, for
    # storytellers to use or not (horatio.connectors.discord.suggested_channels).
    suggestions: dict[str, str]
    # Character channels Horatio makes; None with no server connected.
    managed: ManagedOut | None = None
    # Of every permission adding the bot asks for, those it lacks on the server
    # (#891), or None when Discord wouldn't say.
    lacks: list[str] | None = None
    # The troupe's servers, the main one first (#1464).
    servers: list[ServerOut] = []


def discord_row(db: DbSession, troupe_id: uuid.UUID) -> TroupeConnector:
    row = connector_row(db, troupe_id, "discord")
    if row is None:
        row = TroupeConnector(troupe_id=troupe_id, kind="discord", settings={})
        db.add(row)
    return row


def available() -> None:
    reason = discord.DiscordConnector().unavailable()
    if reason is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, reason)


@router.post("/troupes/{troupe_id}/discord/invite")
def discord_invite(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> Invite:
    """Discord's page for adding the Horatio bot to the troupe's server, or, with a
    server connected, for updating the bot's permissions there (#891). Discord sends
    the storyteller back to `/api/discord/callback`."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_CONNECTORS)
    available()
    row = discord_row(db, troupe.id)
    token = secrets.token_urlsafe(24)
    row.settings = {
        **{k: v for k, v in row.settings.items() if k != "pending_overflow"},
        "pending_state": token,
    }
    db.commit()
    guild_id = row.settings.get("guild_id")
    return Invite(url=discord.invite_url(f"{troupe.id}.{token}", guild_id=guild_id))


class ServerInvite(BaseModel):
    # One of the troupe's overflow servers, to update the bot's permissions there or
    # add it again; None to add another overflow server.
    guild_id: str | None = None


@router.post("/troupes/{troupe_id}/discord/servers/invite")
def overflow_invite(
    troupe_id: uuid.UUID, body: ServerInvite, db: DbSession, user: CurrentUser
) -> Invite:
    """Discord's page for adding the Horatio bot to another of the troupe's servers,
    an overflow server (#1464), or, for one it has already, for updating the bot's
    permissions there or adding it again. Discord sends the storyteller back to
    `/api/discord/callback`."""
    troupe, row = managing_troupe(db, user, troupe_id)
    if body.guild_id is not None and body.guild_id not in {
        s["guild_id"] for s in discord_servers.overflow(row.settings)
    }:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That isn't one of the troupe's servers.")
    token = secrets.token_urlsafe(24)
    row.settings = {**row.settings, "pending_state": token, "pending_overflow": True}
    db.commit()
    return Invite(url=discord.invite_url(f"{troupe.id}.{token}", guild_id=body.guild_id))


@router.get("/discord/callback", include_in_schema=False)
@allowed_first
def discord_callback(
    request: Request,
    db: DbSession,
    signed_in: MaybeUser,
    state: str = "",
    code: str | None = None,
    error: str | None = None,
) -> RedirectResponse:
    """Where Discord sends a storyteller after they add the bot (or decline), a
    player after they link their own Discord account (`state` begins `link.`), and
    someone signing in or up with Discord (`state` begins `signin.`), who needn't be
    signed in, and someone with no password confirming it's them (`state` begins
    `confirm.`, #1140). Only confirming is open to someone who must set up two-step
    sign-in first, so they can add a passkey."""
    if state.startswith(discord.SIGN_IN_STATE):
        return discord_sign_in.finish_sign_in(request, db, state, code, error)
    if state.startswith(discord.CONFIRM_STATE):
        return discord_confirm.finish_confirm(request, db, state, code, error)
    set_up_first(request, db)
    user = current_user(signed_in)
    if state.startswith(discord.LINK_STATE):
        return discord_account.finish_link(request, db, user, state, code, error)
    troupe_part, _, token = state.partition(".")
    try:
        troupe_id = uuid.UUID(troupe_part)
    except ValueError:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That link is not from Horatio.") from None
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_CONNECTORS)
    row = connector_row(db, troupe.id, "discord")
    expected = (row.settings.get("pending_state") if row else None) or ""
    if not token or not secrets.compare_digest(token, expected):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That link has expired; try again.")
    assert row is not None

    def back(outcome: str) -> RedirectResponse:
        query = urlencode({"discord": outcome})
        return RedirectResponse(
            f"/troupes/{troupe_id}/setup/troupe/connectors?{query}", status_code=303
        )

    overflow = bool(row.settings.get("pending_overflow"))
    # Used up, and committed, before Discord is asked: it works once either way.
    row.settings = {
        k: v for k, v in row.settings.items() if k not in ("pending_state", "pending_overflow")
    }
    db.commit()
    if error or not code:
        return back("cancelled")
    try:
        with waiting(db):
            guild_id, guild_name = discord.exchange_code(code)
    except SendError as failure:
        return back(failure.reason)
    # Asked again, and with the settings as they are now: either may have changed.
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_CONNECTORS)
    row = connector_row(db, troupe.id, "discord", lock=True)
    if row is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That link has expired; try again.")
    settings = dict(row.settings)
    if overflow:
        outcome = add_overflow(db, user, troupe, row, guild_id, guild_name)
        db.commit()
        return back(outcome)
    if guild_id == settings.get("guild_id"):
        # The server already connected: Discord has given the bot's role what the
        # invite asked for (#891), and everything chosen there stays.
        row.settings = {**settings, "guild_name": guild_name}
        audit.record(
            db, user, "connector.discord_permissions", troupe_id=troupe.id, server=guild_name
        )
        db.commit()
        return back("updated")
    # A different server: channels picked in the old one mean nothing here,
    # including those for the troupe's news (horatio.posts). The overflow servers
    # stay (#1464), but for the new main server if it was one of them.
    kept = [s for s in discord_servers.overflow(settings) if s["guild_id"] != guild_id]
    settings = {"channels": {}, "test_channel": None, **({"servers": kept} if kept else {})}
    db.execute(
        update(NewsAgency).where(NewsAgency.troupe_id == troupe.id).values(discord_channel=None)
    )
    row.settings = {**settings, "guild_id": guild_id, "guild_name": guild_name}
    audit.record(db, user, "connector.discord_connected", troupe_id=troupe.id, server=guild_name)
    db.commit()
    return back("connected")


def add_overflow(
    db: DbSession,
    user: User,
    troupe: Troupe,
    row: TroupeConnector,
    guild_id: str,
    guild_name: str,
) -> str:
    """The bot was added to a server for the troupe's overflow (#1464): add it after
    the others, or, for one of them already, keep it with its name as Discord gives
    it now. Returns what the Connectors page says."""
    if not row.settings.get("guild_id"):
        return "Connect the troupe's main server first."
    if guild_id == row.settings.get("guild_id"):
        return "That's the troupe's main server already. Add the bot to another server."
    servers = discord_servers.overflow(row.settings)
    found = next((s for s in servers if s["guild_id"] == guild_id), None)
    if found is not None:
        found["guild_name"] = guild_name
        row.settings = {**row.settings, "servers": servers}
        audit.record(
            db, user, "connector.discord_permissions", troupe_id=troupe.id, server=guild_name
        )
        return "server_updated"
    servers.append({"guild_id": guild_id, "guild_name": guild_name})
    row.settings = {**row.settings, "servers": servers}
    audit.record(db, user, "connector.discord_server_added", troupe_id=troupe.id, server=guild_name)
    return "server_added"


class ServerOrder(BaseModel):
    # Every overflow server's id, in the order wanted.
    order: list[str]


@router.put("/troupes/{troupe_id}/discord/servers", status_code=status.HTTP_204_NO_CONTENT)
def reorder_servers(
    troupe_id: uuid.UUID, body: ServerOrder, db: DbSession, user: CurrentUser
) -> None:
    """Put the troupe's overflow servers in a new order (#1464): new channels that
    don't fit on the main server go to the first with room. The main server stays
    first."""
    troupe, _ = managing_troupe(db, user, troupe_id)
    row = discord_channels.locked(db, troupe.id)
    assert row is not None
    servers = {s["guild_id"]: s for s in discord_servers.overflow(row.settings)}
    if sorted(body.order) != sorted(servers) or len(set(body.order)) != len(body.order):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "List each of the troupe's overflow servers once.",
        )
    if body.order != list(servers):
        row.settings = {**row.settings, "servers": [servers[g] for g in body.order]}
        audit.record(
            db,
            user,
            "connector.discord_servers_ordered",
            troupe_id=troupe.id,
            servers=", ".join(servers[g]["guild_name"] for g in body.order),
        )
    db.commit()


@router.delete(
    "/troupes/{troupe_id}/discord/servers/{guild_id}", status_code=status.HTTP_204_NO_CONTENT
)
def remove_server(troupe_id: uuid.UUID, guild_id: str, db: DbSession, user: CurrentUser) -> None:
    """Forget one of the troupe's overflow servers (#1464): Horatio puts nothing new
    there. The bot stays on it until someone there removes it, and so does every
    channel on it."""
    troupe, _ = managing_troupe(db, user, troupe_id)
    row = discord_channels.locked(db, troupe.id)
    assert row is not None
    servers = discord_servers.overflow(row.settings)
    gone = next((s for s in servers if s["guild_id"] == guild_id), None)
    if gone is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That isn't one of the troupe's servers.")
    state = discord_servers.sorting(row.settings)
    state["queue"].pop(guild_id, None)
    row.settings = {
        **row.settings,
        "servers": [s for s in servers if s["guild_id"] != guild_id],
        discord_servers.SORTING: state,
    }
    parts = discord_channels.managed(row.settings)
    if parts["problems"].pop(f"{guild_id}:{discord_channels.SERVER}", None):
        discord_channels.save(row, parts)
    audit.record(
        db, user, "connector.discord_server_removed", troupe_id=troupe.id, server=gone["guild_name"]
    )
    db.commit()


@router.delete("/troupes/{troupe_id}/discord", status_code=status.HTTP_204_NO_CONTENT)
def discord_disconnect(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> None:
    """Forget the troupe's server and its channels, and stop sending to Discord.
    The bot stays in the server until someone there removes it."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_CONNECTORS)
    row = connector_row(db, troupe.id, "discord")
    if row is None or not row.settings.get("guild_id"):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No Discord server is connected.")
    server = row.settings.get("guild_name") or row.settings["guild_id"]
    # Who can ask for private conversations, and who is stopped from it, stay (#1465),
    # and so does where they are held (#1510): on Discord, until a storyteller chooses.
    conversations.keep_place(db, troupe)
    row.settings = conversations.kept_on_disconnect(row.settings)
    row.enabled = False
    discord_webhooks.forget(db, troupe.id)
    audit.record(db, user, "connector.discord_disconnected", troupe_id=troupe.id, server=server)
    db.commit()


@router.get("/troupes/{troupe_id}/discord")
def discord_setup(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> DiscordSetup:
    """The connected server, its text channels with the permissions the bot lacks in
    each, and the troupe's characters, with the channel each one's name suggests;
    and each of the troupe's servers with how full it is (#1464). Four calls to
    Discord, and four more for each overflow server."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.DELIVER_RESPONSES)
    row = connector_row(db, troupe.id, "discord")
    settings = row.settings if row else {}
    guild_id = settings.get("guild_id")
    found: list[discord.Channel] = []
    access: discord.BotAccess | None = None
    servers: list[ServerOut] = []
    if guild_id and discord.configured():
        with waiting(db):
            try:
                access = discord.bot_access(guild_id)
            except SendError:
                access = None
            try:
                every = discord.guild_channels(guild_id)
            except SendError as failure:
                raise HTTPException(status.HTTP_502_BAD_GATEWAY, failure.reason) from None
            found = discord.text_channels(
                guild_id, permissions=access is not None, access=access, found=every
            )
            servers = servers_out(settings, every)
        troupe = staff_troupe(db, user, troupe_id, TroupeAction.DELIVER_RESPONSES)
    listed = discord_channels.characters(db, troupe.id)
    players = {
        u.id: u for u in db.scalars(select(User).where(User.id.in_({c.player_id for c in listed})))
    }
    characters = [
        CharacterRef(
            id=c.id,
            name=c.name,
            channel_off=not notification_choices.own_channel_on(players[c.player_id], c.id),
        )
        for c in listed
    ]
    return DiscordSetup(
        guild_id=guild_id,
        guild_name=settings.get("guild_name"),
        channels=[ChannelOut(**c.__dict__) for c in found],
        characters=characters,
        suggestions=discord.suggested_channels([(c.id, c.name) for c in characters], found),
        managed=managed_out(db, row, listed, access) if row is not None and guild_id else None,
        lacks=discord.missing(access.server_permissions(), discord.FOR_INVITE)
        if access is not None
        else None,
        servers=servers,
    )


def servers_out(settings: dict[str, Any], main_channels: list[dict[str, Any]]) -> list[ServerOut]:
    """Each of the troupe's servers with how full it is and Horatio's categories
    there: the main server from its channels listed already, and each overflow
    server from Discord."""
    categories = discord_servers.horatio_categories(settings)
    found: list[ServerOut] = []
    for server in discord_servers.servers(settings):
        mine = categories.get(server.guild_id) or []
        lacks: list[str] | None = None
        try:
            channels = main_channels if server.main else discord.guild_channels(server.guild_id)
            if not server.main:
                access = discord.bot_access(server.guild_id)
                lacks = discord.missing(access.server_permissions(), discord.FOR_MANAGED)
        except SendError as failure:
            found.append(
                ServerOut(
                    guild_id=server.guild_id,
                    name=server.name,
                    main=server.main,
                    channels=None,
                    categories=[],
                    problem="The Horatio bot isn't on this server any more, or can't see it."
                    if failure.status in (403, 404)
                    else failure.reason,
                    readd=failure.status in (403, 404),
                )
            )
            continue
        total, counted = discord_servers.counts(channels, mine)
        found.append(
            ServerOut(
                guild_id=server.guild_id,
                name=server.name,
                main=server.main,
                channels=total,
                categories=[CategoryCountOut(**c.__dict__) for c in counted],
                lacks=lacks,
            )
        )
    return found


def managed_out(
    db: DbSession,
    row: TroupeConnector,
    listed: list[Character],
    access: discord.BotAccess | None,
) -> ManagedOut:
    parts = discord_channels.managed(row.settings)
    channels = row.settings.get("channels") or {}
    players = {
        u.id: u
        for u in db.scalars(
            select(User).where(User.id.in_([c.player_id for c in listed if c.player_id]))
        )
    }
    found: dict[str, ManagedCharacter] = {}
    for character in listed:
        key = str(character.id)
        player = players.get(character.player_id) if character.player_id else None
        kind, _ = discord_channels.discord_of(parts, player)
        state = parts["state"].get(key) or {}
        match = parts["pending"].get(str(player.id)) if player is not None else None
        confirmed = parts["members"].get(str(player.id)) if player is not None else None
        made = bool(channels.get(key)) and parts["made"].get(key) == channels.get(key)
        found[key] = ManagedCharacter(
            status=state.get("status"),
            note=state.get("note"),
            made=made,
            channel=channels.get(key) if made else None,
            discord=kind,  # type: ignore[arg-type]  # one of the four
            username=(confirmed or {}).get("username")
            if kind == "confirmed"
            else (player.discord_handle if kind == "typed" and player is not None else None),
            match=MatchOut(
                username=match["username"],
                display_name=match["display_name"],
                avatar=match.get("avatar"),
            )
            if match and match.get("character_id") in (key, None)
            else None,
        )
    server = access.server_permissions() if access is not None else None
    return ManagedOut(
        on=parts["on"],
        staff_roles=parts["staff_roles"],
        roles=[RoleOut(id=r.id, name=r.name) for r in access.named_roles] if access else [],
        lacks=discord.missing(server, discord.FOR_CHANNELS) if server is not None else None,
        can_invite=bool(server & discord.CREATE_INSTANT_INVITE) if server is not None else None,
        queued=len(parts["queue"]),
        characters=found,
        problems=sorted(
            (
                ChannelProblemOut(
                    key=key,
                    character_id=p.get("character_id") if p.get("kind") != "server" else None,
                    name=p.get("name"),
                    kind=p.get("kind", ""),
                    note=p.get("note", ""),
                    fix=p.get("fix"),
                    since=datetime.fromisoformat(p["since"]),
                    guild_id=p.get("guild_id"),
                    server=p.get("server"),
                    main=p.get("guild_id") == row.settings.get("guild_id"),
                )
                for key, p in parts["problems"].items()
            ),
            key=lambda p: (p.since, p.key),
        ),
        checked_at=datetime.fromisoformat(parts["checked_at"]) if parts["checked_at"] else None,
        checking=bool(parts["check_asked"]),
        syncing=len(parts["made"]) if "*" in parts["sync"] else len(parts["sync"]),
    )


class ManagedChange(BaseModel):
    on: bool
    # Server role ids let into every channel Horatio makes.
    staff_roles: list[str] = []


class OutcomeOut(BaseModel):
    status: str
    note: str
    # The channel made, or the one it had already.
    channel: str | None


class MatchAnswer(BaseModel):
    # Whether the member the typed username found is really the player.
    its_them: bool


class Queued(BaseModel):
    queued: int


def managing_troupe(
    db: DbSession, user: User, troupe_id: uuid.UUID
) -> tuple[Troupe, TroupeConnector]:
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_CONNECTORS)
    available()
    row = connector_row(db, troupe.id, "discord")
    if row is None or not row.settings.get("guild_id"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Connect a Discord server first.")
    return troupe, row


def listed_character(db: DbSession, troupe: Troupe, character_id: uuid.UUID) -> Character:
    character = db.get(Character, character_id)
    if character is None or character not in discord_channels.characters(db, troupe.id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such character in this troupe.")
    return character


@router.put("/troupes/{troupe_id}/discord/managed", status_code=status.HTTP_204_NO_CONTENT)
def change_managed(
    troupe_id: uuid.UUID, body: ManagedChange, db: DbSession, user: CurrentUser
) -> None:
    """Switch Horatio making the troupe's character channels on or off, and choose
    the server's roles let into each (#855)."""
    troupe, row = managing_troupe(db, user, troupe_id)
    guild = str(row.settings["guild_id"])
    roles = list(dict.fromkeys(body.staff_roles))
    names: dict[str, str] = {}
    if roles:
        try:
            with waiting(db):
                access = discord.bot_access(guild)
        except SendError as failure:
            raise HTTPException(status.HTTP_502_BAD_GATEWAY, failure.reason) from None
        troupe, _ = managing_troupe(db, user, troupe_id)
        names = {r.id: r.name for r in access.named_roles}
        if any(r not in names for r in roles):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, "Pick roles from the server's own roles."
            )
    row = discord_channels.locked(db, troupe.id)
    assert row is not None
    if str(row.settings.get("guild_id")) != guild:
        raise HTTPException(status.HTTP_409_CONFLICT, SERVER_CHANGED)
    parts = discord_channels.managed(row.settings)
    if parts["on"] != body.on:
        audit.record(
            db,
            user,
            "connector.discord_managed",
            troupe_id=troupe.id,
            state="on" if body.on else "off",
        )
    if parts["staff_roles"] != roles:
        audit.record(
            db,
            user,
            "connector.discord_staff_roles",
            troupe_id=troupe.id,
            roles=", ".join(f"@{names[r]}" for r in roles) if roles else "none",
        )
    if parts["staff_roles"] != roles:
        # Every channel Horatio made lets the new roles in and the old ones out (#856),
        # conversations' too (#1465).
        discord_channels.staff_roles_changed(parts)
        conversations.staff_roles_changed(db, troupe.id)
    parts["on"] = body.on
    parts["staff_roles"] = roles
    if not body.on:
        parts["queue"] = []
    discord_channels.save(row, parts)
    db.commit()


def outcome_out(outcome: discord_channels.Outcome) -> OutcomeOut:
    return OutcomeOut(status=outcome.status, note=outcome.note, channel=outcome.channel)


@router.post("/troupes/{troupe_id}/discord/characters/{character_id}/channel")
def make_channel(
    troupe_id: uuid.UUID, character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> OutcomeOut:
    """Make the character's private channel now, or say what stands in the way."""
    troupe, _ = managing_troupe(db, user, troupe_id)
    character = listed_character(db, troupe, character_id)
    try:
        outcome = discord_channels.make(db, troupe, character, user)
    except SendError as failure:
        db.rollback()
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, failure.reason) from None
    db.commit()
    return outcome_out(outcome)


@router.post("/troupes/{troupe_id}/discord/characters/{character_id}/match")
def answer_match(
    troupe_id: uuid.UUID,
    character_id: uuid.UUID,
    body: MatchAnswer,
    db: DbSession,
    user: CurrentUser,
) -> OutcomeOut:
    """Say whether the member a player's typed Discord username found is them;
    yes makes the channel."""
    troupe, _ = managing_troupe(db, user, troupe_id)
    character = listed_character(db, troupe, character_id)
    try:
        outcome = discord_channels.confirm(db, troupe, character, user, body.its_them)
    except LookupError as missing:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(missing)) from None
    except SendError as failure:
        db.rollback()
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, failure.reason) from None
    db.commit()
    return outcome_out(outcome)


@router.post("/troupes/{troupe_id}/discord/channels")
def make_every_channel(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> Queued:
    """Queue every character without a channel; the worker makes them, a few at a
    time, as Discord allows."""
    troupe, row = managing_troupe(db, user, troupe_id)
    if not discord_channels.managed(row.settings)["on"]:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Horatio doesn't make this troupe's channels: switch it on first.",
        )
    queued = discord_channels.queue_all(db, troupe, user)
    db.commit()
    return Queued(queued=queued)


class FixAsk(BaseModel):
    how: Literal["fix", "remake", "invite", "relink"]


@router.post("/troupes/{troupe_id}/discord/check", status_code=status.HTTP_204_NO_CONTENT)
def check_channels(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> None:
    """Ask Horatio to check every channel it made against what it set (#856); the
    worker does it, and the page shows what it found."""
    troupe, row = managing_troupe(db, user, troupe_id)
    if not discord_channels.managed(row.settings)["on"]:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Horatio doesn't make this troupe's channels: switch it on first.",
        )
    discord_channels.ask_check(db, troupe, user)
    db.commit()


@router.post("/troupes/{troupe_id}/discord/characters/{character_id}/fix")
def fix_channel(
    troupe_id: uuid.UUID, character_id: uuid.UUID, body: FixAsk, db: DbSession, user: CurrentUser
) -> OutcomeOut:
    """Put right something wrong with a channel Horatio made (#856)."""
    troupe, _ = managing_troupe(db, user, troupe_id)
    character = db.get(Character, character_id)
    if character is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such character.")
    try:
        outcome = discord_channels.fix(db, troupe, character, body.how, user)
    except LookupError as missing:
        db.rollback()
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(missing)) from None
    except SendError as failure:
        db.rollback()
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, failure.reason) from None
    db.commit()
    return outcome_out(outcome)


# --- the clan and discipline symbols as the server's emoji (#870) ------------------------------


class EmojiSymbolOut(BaseModel):
    """A symbol Horatio can add as an emoji: `clan/brujah`, `disc/sup/aus`."""

    key: str
    group: Literal["clan", "disc/sup", "disc/inf", "path"]
    label: str
    # Its emoji's name, as players write it between colons.
    name: str
    # Where Horatio added it: on the server, as one of its own emoji, or not at all.
    added: Literal["server", "own"] | None
    # Whether it was added in another style than the one chosen now.
    other_style: bool
    status: str | None
    note: str | None


class EmojiRoomOut(BaseModel):
    # The server's Server Boost level, how many static emoji it may have, and has.
    boost: int
    room: int
    used: int


class EmojiOut(BaseModel):
    on: bool
    style: Literal["png_wb", "png"]
    # Whether Horatio uses its own emoji for what doesn't fit on the server.
    own: bool
    # Whether the custodian fetched the symbols in the chosen style.
    fetched: bool
    # What the bot lacks on the server to add emoji, or None when Discord wouldn't say.
    lacks: list[str] | None
    # The server's emoji room, or None when Discord wouldn't say.
    room: EmojiRoomOut | None
    symbols: list[EmojiSymbolOut]
    # The symbols of the troupe's characters' clans, and of the disciplines they hold.
    clans: list[str]
    disciplines: list[str]
    queued: int


class EmojiChange(BaseModel):
    on: bool
    style: Literal["png_wb", "png"] = "png_wb"
    own: bool = False


class EmojiPush(BaseModel):
    # The symbols to have as emoji, most wanted first.
    symbols: list[str]
    # Remove the emoji Horatio added earlier that aren't chosen now.
    remove_others: bool = False


class EmojiPushed(BaseModel):
    adding: int
    removing: int
    # How many of those added fit on the server now, or None when Discord wouldn't say.
    fits: int | None


@router.get("/troupes/{troupe_id}/discord/emoji")
def emoji_setup(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> EmojiOut:
    """The symbols Horatio can add to the troupe's server as emoji, which it added,
    the server's room for them, and what the bot lacks. Five calls to Discord."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.DELIVER_RESPONSES)
    row = connector_row(db, troupe.id, "discord")
    guild_id = row.settings.get("guild_id") if row else None
    if row is None or not guild_id:
        raise HTTPException(status.HTTP_409_CONFLICT, "Connect a Discord server first.")
    lacks: list[str] | None = None
    found_room: EmojiRoomOut | None = None
    if discord.configured():
        with waiting(db):
            try:
                access = discord.bot_access(guild_id)
                lacks = discord.missing(access.server_permissions(), discord.FOR_EMOJI)
            except SendError:
                lacks = None
            try:
                server = discord.emoji_room(guild_id)
                found_room = EmojiRoomOut(
                    boost=server.premium_tier,
                    room=discord_emoji.room(server),
                    used=discord_emoji.used(server),
                )
            except SendError:
                found_room = None
        troupe = staff_troupe(db, user, troupe_id, TroupeAction.DELIVER_RESPONSES)
    parts = discord_emoji.emoji(row.settings)
    style = parts["style"]
    symbols = discord_emoji.available(style)
    wanted = discord_emoji.shortcuts(db, troupe, symbols)
    made = parts["made"]
    return EmojiOut(
        on=parts["on"],
        style=style,
        own=parts["own"],
        fetched=bool(symbols),
        lacks=lacks,
        room=found_room,
        symbols=[
            EmojiSymbolOut(
                key=s.key,
                group=s.group,  # type: ignore[arg-type]  # one of the four
                label=s.label,
                name=s.name,
                added=("own" if made[s.key].get("where") == "app" else "server")
                if s.key in made
                else None,
                other_style=s.key in made and made[s.key].get("style") != style,
                status=(parts["state"].get(s.key) or {}).get("status"),
                note=(parts["state"].get(s.key) or {}).get("note"),
            )
            for s in symbols
        ],
        clans=wanted["clans"],
        disciplines=wanted["disciplines"],
        queued=len(parts["queue"]),
    )


@router.put("/troupes/{troupe_id}/discord/emoji", status_code=status.HTTP_204_NO_CONTENT)
def change_emoji(troupe_id: uuid.UUID, body: EmojiChange, db: DbSession, user: CurrentUser) -> None:
    """Switch Horatio adding the symbols as emoji on or off, and choose their style
    and whether Horatio uses its own emoji for what doesn't fit."""
    troupe, _ = managing_troupe(db, user, troupe_id)
    row = discord_emoji.locked(db, troupe.id)
    assert row is not None
    parts = discord_emoji.emoji(row.settings)
    if (parts["on"], parts["style"], parts["own"]) != (body.on, body.style, body.own):
        audit.record(
            db,
            user,
            "connector.discord_emoji",
            troupe_id=troupe.id,
            state="on" if body.on else "off",
            style="white-bordered" if body.style == "png_wb" else "plain",
        )
    parts["on"], parts["style"], parts["own"] = body.on, body.style, body.own
    if not body.on:
        parts["queue"] = []
    discord_emoji.save(row, parts)
    db.commit()


@router.post("/troupes/{troupe_id}/discord/emoji/push")
def push_emoji(
    troupe_id: uuid.UUID, body: EmojiPush, db: DbSession, user: CurrentUser
) -> EmojiPushed:
    """Queue adding the chosen symbols as emoji, in the order given, and removing what
    Horatio added that no longer fits the choice; the worker does it, a few at a time,
    as Discord allows."""
    troupe, row = managing_troupe(db, user, troupe_id)
    parts = discord_emoji.emoji(row.settings)
    if not parts["on"]:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Horatio doesn't add this troupe's emoji: switch it on first.",
        )
    symbols = discord_emoji.available(parts["style"])
    unknown = [k for k in body.symbols if k not in {s.key for s in symbols}]
    if unknown:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Choose from the symbols the custodian fetched in this style.",
        )
    free: int | None = None
    guild = str(row.settings["guild_id"])
    try:
        with waiting(db):
            server = discord.emoji_room(guild)
        free = max(discord_emoji.room(server) - discord_emoji.used(server), 0)
    except SendError:
        free = None
    troupe, _ = managing_troupe(db, user, troupe_id)
    locked = discord_emoji.locked(db, troupe.id)
    assert locked is not None
    now = discord_emoji.emoji(locked.settings)
    if (now["on"], now["style"]) != (True, parts["style"]) or str(
        locked.settings.get("guild_id")
    ) != guild:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "The troupe's emoji settings have just been changed. Try again.",
        )
    planned = discord_emoji.queue(
        db,
        troupe,
        locked,
        discord_emoji.chosen_symbols(body.symbols, symbols),
        body.remove_others,
        free,
        user,
    )
    db.commit()
    return EmojiPushed(adding=len(planned.add), removing=len(planned.remove), fits=planned.fits)
