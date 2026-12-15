"""A troupe's Discord servers (#1464), against a fake Discord: adding, ordering and
removing overflow servers, where a new channel can go, keeping Horatio's categories
in alphabetical order, the daily check over every server, and inviting a player to
an overflow server."""

import json
import uuid
from collections.abc import Callable, Iterator
from datetime import timedelta
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import discord_channels, discord_servers, renames
from horatio.config import get_settings
from horatio.connectors import SendError, discord
from horatio.models import Character, Troupe, User
from tests.test_discord_channels import PLAYER, STS, Court, FakeServer
from tests.test_discord_connector import BOT, BOT_ROLE, EVERYONE, GUILD, OWNER

OVERFLOW = "222"
THIRD = "333"


class FakeServers(FakeServer):
    """The fake Discord with more servers than the main one, each with its channels;
    servers the bot was removed from; and setting channels' positions, one call per
    server."""

    def __init__(self) -> None:
        super().__init__()
        self.others: dict[str, list[dict[str, Any]]] = {OVERFLOW: [], THIRD: []}
        self.removed: set[str] = set()
        # Each call setting positions: the server, and what it sent.
        self.sorted: list[tuple[str, list[dict[str, Any]]]] = []
        self.refuse_sorting: list[tuple[int, dict[str, Any]]] = []
        # The permissions of the bot's role on the other servers.
        self.other_role = discord.PERMISSIONS

    def channels_of(self, guild: str) -> list[dict[str, Any]]:
        return self.channels if guild == GUILD else self.others[guild]

    def handle(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path.removeprefix("/api/v10")
        bits = path.split("/")
        if len(bits) > 2 and bits[1] == "guilds":
            guild = bits[2]
            if guild in self.removed:
                return httpx.Response(403, json={"message": "Missing Access", "code": 50001})
            if path == f"/guilds/{guild}/channels" and request.method == "PATCH":
                if self.refuse_sorting:
                    code, body = self.refuse_sorting.pop(0)
                    return httpx.Response(code, json=body)
                sent = json.loads(request.content)
                self.sorted.append((guild, sent))
                by_id = {c["id"]: c for c in self.channels_of(guild)}
                for each in sent:
                    assert set(each) == {"id", "position"}
                    by_id[each["id"]]["position"] = each["position"]
                return httpx.Response(204)
            if guild in self.others:
                if path == f"/guilds/{guild}/channels" and request.method == "GET":
                    return httpx.Response(200, json=self.others[guild])
                if path == f"/guilds/{guild}":
                    return httpx.Response(
                        200,
                        json={
                            "id": guild,
                            "owner_id": OWNER,
                            "roles": [
                                {"id": guild, "permissions": str(EVERYONE)},
                                {"id": BOT_ROLE, "permissions": str(self.other_role)},
                            ],
                        },
                    )
                if path == f"/guilds/{guild}/members/{BOT}":
                    return httpx.Response(200, json={"roles": [BOT_ROLE]})
        return super().handle(request)


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> Iterator[FakeServers]:
    server = FakeServers()
    settings = get_settings()
    monkeypatch.setattr(settings, "discord_client_id", "app-id")
    monkeypatch.setattr(settings, "discord_client_secret", "app-secret")
    monkeypatch.setattr(settings, "discord_bot_token", "test-token")
    monkeypatch.setattr(discord, "transport", httpx.MockTransport(server.handle))
    monkeypatch.setattr(discord, "sleep", server.waits.append)
    yield server


@pytest.fixture
def court(client_for: Callable[[], TestClient], session: Session, fake: FakeServers) -> Court:
    return Court(client_for, session)


def add_server(court: Court, fake: FakeServers, guild: str, name: str) -> str:
    """Add the bot to another server for the troupe, as a storyteller does through
    Discord; returns where Discord sent them back to."""
    url = f"/troupes/{court.troupe.id}/discord/servers/invite"
    invite = court.troupe.storyteller.client.post(url, json={})
    assert invite.status_code == 200, invite.text
    state = parse_qs(urlparse(invite.json()["url"]).query)["state"][0]
    fake.guild = (guild, name)
    back = court.troupe.storyteller.client.get(
        "/discord/callback",
        params={"state": state, "code": "good-code", "guild_id": guild},
        follow_redirects=False,
    )
    assert back.status_code == 303, back.text
    return back.headers["location"]


def channels(n: int, parent: str | None = None, start: int = 0) -> list[dict[str, Any]]:
    return [
        {"id": str(5000 + start + i), "type": 0, "name": f"c{i}", "parent_id": parent}
        for i in range(n)
    ]


# --- adding, ordering and removing overflow servers -------------------------------------


def test_staff_add_order_and_remove_overflow_servers(court: Court, fake: FakeServers) -> None:
    troupe = court.troupe
    refused = troupe.assistant.client.post(f"/troupes/{troupe.id}/discord/servers/invite", json={})
    assert refused.status_code == 403

    assert add_server(court, fake, OVERFLOW, "Court of Ash II").endswith("discord=server_added")
    assert add_server(court, fake, THIRD, "Court of Ash III").endswith("discord=server_added")
    # The main server can't be an overflow server too.
    said = add_server(court, fake, GUILD, "Court of Ash")
    assert "main+server+already" in said

    settings = court.settings()
    assert settings["guild_id"] == GUILD
    assert [s["guild_id"] for s in settings["servers"]] == [OVERFLOW, THIRD]
    assert "pending_overflow" not in settings
    shown = court.setup()["servers"]
    assert [(s["guild_id"], s["main"]) for s in shown] == [
        (GUILD, True),
        (OVERFLOW, False),
        (THIRD, False),
    ]
    # Each overflow server says what the bot lacks there to make and close
    # conversations.
    assert shown[1]["lacks"] == [
        "Read Message History",
        "Manage Channels",
        "Manage Roles",
        "Manage Threads",
    ]

    # Going through Discord again for one keeps it where it is.
    fixed = court.troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/discord/servers/invite", json={"guild_id": THIRD}
    )
    query = parse_qs(urlparse(fixed.json()["url"]).query)
    assert (query["guild_id"], query["disable_guild_select"]) == ([THIRD], ["true"])
    assert add_server(court, fake, THIRD, "Ash III").endswith("discord=server_updated")
    assert court.settings()["servers"][1] == {"guild_id": THIRD, "guild_name": "Ash III"}

    order = f"/troupes/{troupe.id}/discord/servers"
    assert troupe.storyteller.client.put(order, json={"order": [THIRD]}).status_code == 422
    assert (
        troupe.storyteller.client.put(order, json={"order": [THIRD, OVERFLOW]}).status_code == 204
    )
    assert [s["guild_id"] for s in court.settings()["servers"]] == [THIRD, OVERFLOW]

    # Saving the connector as usual keeps them.
    saved = troupe.storyteller.client.put(
        f"/troupes/{troupe.id}/connectors/discord",
        json={"enabled": True, "settings": {"channels": {}, "test_channel": None}},
    )
    assert saved.status_code == 200, saved.text
    assert [s["guild_id"] for s in court.settings()["servers"]] == [THIRD, OVERFLOW]

    gone = troupe.storyteller.client.delete(f"/troupes/{troupe.id}/discord/servers/{THIRD}")
    assert gone.status_code == 204
    assert [s["guild_id"] for s in court.settings()["servers"]] == [OVERFLOW]
    assert troupe.storyteller.client.delete(order + f"/{THIRD}").status_code == 404

    log = court.log()
    assert any("added the Discord server Court of Ash II as one of the troupe's" in m for m in log)
    assert any("put the troupe's overflow Discord servers in this order: Ash III" in m for m in log)
    assert any("removed the Discord server Ash III from the troupe's overflow" in m for m in log)


def test_a_new_main_server_keeps_the_overflow_servers(court: Court, fake: FakeServers) -> None:
    add_server(court, fake, OVERFLOW, "Court of Ash II")
    add_server(court, fake, THIRD, "Court of Ash III")
    invite = court.troupe.storyteller.client.post(f"/troupes/{court.troupe.id}/discord/invite")
    state = parse_qs(urlparse(invite.json()["url"]).query)["state"][0]
    fake.guild = (OVERFLOW, "Court of Ash II")

    back = court.troupe.storyteller.client.get(
        "/discord/callback",
        params={"state": state, "code": "good-code"},
        follow_redirects=False,
    )

    assert back.headers["location"].endswith("discord=connected")
    settings = court.settings()
    assert settings["guild_id"] == OVERFLOW
    assert [s["guild_id"] for s in settings["servers"]] == [THIRD]


# --- where a new channel can go ---------------------------------------------------------


def settings_with(*overflow: str) -> dict[str, Any]:
    return {
        "guild_id": GUILD,
        "guild_name": "Main",
        "servers": [{"guild_id": g, "guild_name": g} for g in overflow],
    }


def listing(monkeypatch: pytest.MonkeyPatch, by_guild: dict[str, Any]) -> list[str]:
    asked: list[str] = []

    def guild_channels(guild: str) -> list[dict[str, Any]]:
        asked.append(guild)
        found = by_guild[guild]
        if isinstance(found, SendError):
            raise found
        return found

    monkeypatch.setattr(discord, "guild_channels", guild_channels)
    return asked


def test_a_new_channel_goes_in_the_first_category_with_room(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    main = [
        {"id": "10", "type": 4, "name": "chat-1"},
        *channels(50, "10"),
        {"id": "11", "type": 4, "name": "chat-2"},
        *channels(3, "11", start=100),
    ]
    asked = listing(monkeypatch, {GUILD: main})

    place = discord_servers.place_for(settings_with(OVERFLOW), {GUILD: ["10", "11"]})

    assert place is not None
    assert (place.guild_id, place.category) == (GUILD, "11")
    assert len(place.channels) == len(main)
    # The first server with room answers: the others aren't asked.
    assert asked == [GUILD]


def test_a_full_server_sends_it_to_the_next(monkeypatch: pytest.MonkeyPatch) -> None:
    # The main server: 500 channels, categories included, though its category has room.
    full = [
        {"id": "10", "type": 4, "name": "chat-1"},
        *channels(10, "10"),
        *channels(489, None, 10),
    ]
    # The first overflow server: 499, room for a channel but not a category and one.
    almost = channels(499)
    # The next: a category of Horatio's that's full, and room for a new one.
    roomy = [{"id": "30", "type": 4, "name": "chat-3"}, *channels(50, "30")]
    listing(monkeypatch, {GUILD: full, OVERFLOW: almost, THIRD: roomy})
    categories = {GUILD: ["10"], THIRD: ["30"]}

    place = discord_servers.place_for(settings_with(OVERFLOW, THIRD), categories)

    assert place is not None
    assert (place.guild_id, place.category) == (THIRD, None)


def test_a_channel_fits_in_the_last_free_place(monkeypatch: pytest.MonkeyPatch) -> None:
    last = [
        {"id": "10", "type": 4, "name": "chat-1"},
        *channels(49, "10"),
        *channels(449, None, 49),
    ]
    assert len(last) == 499
    listing(monkeypatch, {GUILD: last})

    place = discord_servers.place_for(settings_with(), {GUILD: ["10"]})

    assert place is not None
    assert (place.guild_id, place.category) == (GUILD, "10")


def test_nowhere_when_every_server_is_full(monkeypatch: pytest.MonkeyPatch) -> None:
    gone = SendError("That channel or server no longer exists.", retry=False, status=404)
    listing(monkeypatch, {GUILD: channels(500), OVERFLOW: gone, THIRD: channels(499)})

    assert discord_servers.place_for(settings_with(OVERFLOW, THIRD), {}) is None


def test_discord_asking_to_wait_is_passed_on(monkeypatch: pytest.MonkeyPatch) -> None:
    listing(monkeypatch, {GUILD: SendError("Slow down.", retry=True, retry_after=30)})

    with pytest.raises(SendError):
        discord_servers.place_for(settings_with(), {})


# --- alphabetical order --------------------------------------------------------------------


def test_positions_put_each_category_in_order_and_leave_the_rest() -> None:
    found = [
        {"id": "10", "type": 4, "name": "Horatio · Characters", "position": 3},
        {"id": "1", "type": 0, "name": "zora", "parent_id": "10", "position": 0},
        {"id": "2", "type": 0, "name": "agnes-wren", "parent_id": "10", "position": 0},
        {"id": "3", "type": 0, "name": "Bram", "parent_id": "10", "position": 7},
        {"id": "11", "type": 4, "name": "Someone else's", "position": 4},
        {"id": "4", "type": 0, "name": "b", "parent_id": "11", "position": 1},
        {"id": "5", "type": 0, "name": "a", "parent_id": "11", "position": 2},
    ]

    assert discord_servers.out_of_order(found, ["10"]) == ["10"]
    assert discord_servers.positions(found, ["10"]) == [
        {"id": "2", "position": 0},
        {"id": "3", "position": 1},
        {"id": "1", "position": 2},
    ]
    in_order = [
        {**c, "position": {"2": 0, "3": 1, "1": 2}.get(c["id"], c["position"])} for c in found
    ]
    assert discord_servers.out_of_order(in_order, ["10"]) == []


def test_a_made_channel_is_sorted_into_its_category(court: Court, fake: FakeServers) -> None:
    court.player.discord_user_id = PLAYER
    court.session.flush()
    fake.add_member(PLAYER, "nightowl")
    court.manage(roles=[STS])
    assert court.make()["status"] == "made"
    category = court.settings()["managed"]["categories"][0]
    # Someone else's channels in Horatio's category, made by hand above it.
    fake.channels += [
        {"id": "260", "type": 0, "name": "zed", "parent_id": category, "position": 0},
        {"id": "261", "type": 0, "name": "bram", "parent_id": category, "position": 0},
    ]
    assert court.settings()["sorting"]["queue"] == {GUILD: [category]}

    assert discord_servers.sort_due(court.session) == 1

    [(guild, sent)] = fake.sorted
    agnes = court.settings()["channels"][court.agnes]
    assert guild == GUILD
    assert sent == [
        {"id": agnes, "position": 0},
        {"id": "261", "position": 1},
        {"id": "260", "position": 2},
    ]
    assert court.settings()["sorting"]["queue"] == {}
    # In order now: nothing more is asked of Discord.
    discord_servers.queue_sort(locked(court), GUILD, [category])
    court.session.commit()
    assert discord_servers.sort_due(court.session) == 0
    assert len(fake.sorted) == 1


def test_a_renamed_channel_is_sorted_again(court: Court, fake: FakeServers) -> None:
    court.player.discord_user_id = PLAYER
    court.session.flush()
    fake.add_member(PLAYER, "nightowl")
    court.manage(roles=[STS])
    court.make()
    category = court.settings()["managed"]["categories"][0]
    fake.channels.append(
        {"id": "261", "type": 0, "name": "bram", "parent_id": category, "position": 99}
    )
    discord_servers.sort_due(court.session)
    lead = court.session.scalars(select(User).where(User.handle == court.troupe.lead.handle)).one()
    agnes = court.session.get_one(Character, uuid.UUID(court.agnes))

    renames.rename(court.session, lead, agnes, "Zelda Ash")
    court.session.flush()
    discord_channels.sync_due(court.session)

    assert court.settings()["sorting"]["queue"] == {GUILD: [category]}
    discord_servers.sort_due(court.session)
    assert [s["id"] for s in fake.sorted[-1][1]] == [
        "261",
        court.settings()["channels"][court.agnes],
    ]


def test_sorting_waits_when_discord_asks(court: Court, fake: FakeServers) -> None:
    category = {"id": "10", "type": 4, "name": "Horatio · Characters", "position": 0}
    fake.channels += [category, *channels(2, "10")]
    fake.channels[-1]["position"], fake.channels[-2]["position"] = 0, 1
    discord_servers.queue_sort(locked(court), GUILD, ["10"])
    court.session.commit()
    fake.refuse_sorting = [(429, {"retry_after": 120})]
    start = discord_servers.now()

    assert discord_servers.sort_due(court.session, start) == 0
    assert court.settings()["sorting"]["queue"] == {GUILD: ["10"]}
    assert discord_servers.sort_due(court.session, start + timedelta(seconds=30)) == 0
    assert discord_servers.sort_due(court.session, start + timedelta(minutes=3)) == 1
    assert court.settings()["sorting"] == {"queue": {}, "next_at": None}


def locked(court: Court) -> Any:
    row = discord_channels.locked(court.session, uuid.UUID(court.troupe.id))
    assert row is not None
    return row


# --- the daily check over every server ---------------------------------------------------


def test_the_daily_check_covers_every_server(court: Court, fake: FakeServers) -> None:
    court.player.discord_user_id = PLAYER
    court.session.flush()
    fake.add_member(PLAYER, "nightowl")
    court.manage(roles=[STS])
    court.make()
    discord_servers.sort_due(court.session)
    category = court.settings()["managed"]["categories"][0]
    add_server(court, fake, OVERFLOW, "Court of Ash II")
    # Someone drags a channel to the top of Horatio's category by hand, and removes
    # the bot from the overflow server.
    fake.channels.append(
        {"id": "262", "type": 0, "name": "zed", "parent_id": category, "position": -1}
    )
    fake.removed.add(OVERFLOW)
    start = discord_servers.now()

    assert discord_channels.check_due(court.session, start + timedelta(days=2)) == 1

    shown = {p["kind"]: p for p in court.setup()["managed"]["problems"]}
    server = shown["server"]
    assert (server["guild_id"], server["server"], server["fix"], server["main"]) == (
        OVERFLOW,
        "Court of Ash II",
        "readd",
        False,
    )
    assert server["note"] == "The Horatio bot isn't on this server any more, or can't see it."
    told = court.troupe.storyteller.client.get("/notifications").json()["items"]
    assert any(n["summary"].startswith("The Discord server Court of Ash II:") for n in told)
    assert court.settings()["sorting"]["queue"] == {GUILD: [category]}
    [main, overflow] = court.setup()["servers"]
    assert (overflow["channels"], overflow["readd"]) == (None, True)
    assert main["categories"] == [{"id": category, "name": "Horatio · Characters", "channels": 2}]
    assert main["channels"] == len(fake.channels)

    # The bot added again, the next check forgets the problem.
    fake.removed.clear()
    discord_channels.check_due(court.session, start + timedelta(days=4))
    assert court.setup()["managed"]["problems"] == []


def test_overflow_servers_alone_are_checked_daily(court: Court, fake: FakeServers) -> None:
    add_server(court, fake, OVERFLOW, "Court of Ash II")
    fake.removed.add(OVERFLOW)

    assert discord_channels.check_due(court.session) == 1

    [problem] = court.settings()["managed"]["problems"].values()
    assert (problem["guild_id"], problem["fix"]) == (OVERFLOW, "readd")


# --- inviting a player to an overflow server ---------------------------------------------


def test_a_player_is_invited_to_an_overflow_server_apart(court: Court, fake: FakeServers) -> None:
    add_server(court, fake, OVERFLOW, "Court of Ash II")
    row = locked(court)
    parts = discord_channels.managed(row.settings)
    parts["invited"][court.troupe.player.id] = discord_channels.now().isoformat()
    fake.other_role = discord.FOR_MANAGED | discord.CREATE_INSTANT_INVITE
    fake.others[OVERFLOW].append({"id": "2201", "type": 0, "name": "general", "position": 0})
    access = discord.bot_access(OVERFLOW)
    troupe = court.session.get_one(Troupe, uuid.UUID(court.troupe.id))
    agnes = court.session.get_one(Character, uuid.UUID(court.agnes))
    [_, overflow] = discord_servers.servers(row.settings)

    outcome = discord_channels.invite(
        court.session,
        parts,
        access,
        OVERFLOW,
        troupe,
        agnes,
        court.player,
        court.player,
        overflow=overflow,
        where="where Agnès Wren's conversation with Bram is",
    )

    # Invited to the main server already, but not to this one: an invite goes.
    assert outcome.status == "invited"
    assert fake.invites[-1][0] == "2201"
    assert parts["invited"][f"{court.troupe.player.id}@{OVERFLOW}"]
    [told] = [n for n in court.bell() if "Court of Ash II" in n["summary"]]
    assert told["summary"] == (
        f"You're invited to Court of Ash II, another of {troupe.name}'s Discord servers, "
        "where Agnès Wren's conversation with Bram is. The invite works once, for a week."
    )
