"""Private Discord conversations between characters (#1465), against a fake Discord:
asking, no duplicates, names, the troupe's controls and approval, stopping a player,
the limits, making channels on the main and overflow servers, inviting, changing the
set, keeping channels in step, the daily check, and closing and reopening."""

import json
import uuid
from collections.abc import Callable, Iterator
from datetime import timedelta
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from horatio import conversations, discord_channels, npc_moves, renames
from horatio.config import get_settings
from horatio.connectors import discord
from horatio.models import Character, Conversation, User
from tests.api_helpers import Person, sign_up
from tests.test_api_downtimes import member_character
from tests.test_discord_channels import OTHER, PLAYER, STS, Court
from tests.test_discord_connector import BOT, BOT_ROLE, EVERYONE, GUILD, OWNER
from tests.test_discord_servers import OVERFLOW, FakeServers, add_server, channels

OVERFLOW_STS = "8000"
THIRD_PLAYER = "902"


class FakeTalk(FakeServers):
    """The fake Discord with overflow servers Horatio can make channels on, whose
    members it can look up, with a role named as the main server's staff role."""

    def __init__(self) -> None:
        super().__init__()
        self.other_role = discord.FOR_MANAGED | discord.CREATE_INSTANT_INVITE
        self.others[OVERFLOW] = [{"id": "7000", "type": 0, "name": "general"}]
        self.members_on: dict[str, set[str]] = {OVERFLOW: set()}

    def every_channel(self) -> list[dict[str, Any]]:
        return [*self.channels, *(c for found in self.others.values() for c in found)]

    def handle(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path.removeprefix("/api/v10")
        bits = path.split("/")
        if len(bits) > 2 and bits[1] == "guilds" and bits[2] in self.others:
            guild = bits[2]
            if path == f"/guilds/{guild}" and request.method == "GET":
                return httpx.Response(
                    200,
                    json={
                        "id": guild,
                        "owner_id": OWNER,
                        "roles": [
                            {"id": guild, "name": "@everyone", "permissions": str(EVERYONE)},
                            {
                                "id": BOT_ROLE,
                                "name": "Horatio",
                                "permissions": str(self.other_role),
                                "managed": True,
                            },
                            {"id": OVERFLOW_STS, "name": "sts", "permissions": "0"},
                        ],
                    },
                )
            if path == f"/guilds/{guild}/channels" and request.method == "POST":
                body = json.loads(request.content)
                made = {**body, "id": str(3000 + len(self.made)), "position": 10 + len(self.made)}
                self.made.append({**made, "guild": guild})
                self.others[guild].append(made)
                return httpx.Response(201, json=made)
            if len(bits) == 5 and bits[3] == "members" and bits[4] != BOT:
                if bits[4] in self.members_on.get(guild, set()):
                    return httpx.Response(200, json=self.members[bits[4]])
                return httpx.Response(404, json={"message": "Unknown Member", "code": 10007})
        if path.startswith("/channels/") and request.method in ("PATCH", "PUT", "DELETE"):
            channel = next((c for c in self.others.get(OVERFLOW, []) if c["id"] == bits[2]), None)
            if channel is not None and not path.endswith("/invites"):
                if request.method == "PATCH" and len(bits) == 3:
                    channel.update(json.loads(request.content))
                    self.changes.append(("rename", bits[2], channel["name"]))
                    return httpx.Response(200, json=channel)
                rules = channel.setdefault("permission_overwrites", [])
                rules[:] = [o for o in rules if o["id"] != bits[4]]
                if request.method == "PUT":
                    rules.append({"id": bits[4], **json.loads(request.content)})
                self.changes.append((request.method.lower(), bits[2], bits[4]))
                return httpx.Response(204)
        return super().handle(request)


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> Iterator[FakeTalk]:
    server = FakeTalk()
    settings = get_settings()
    monkeypatch.setattr(settings, "discord_client_id", "app-id")
    monkeypatch.setattr(settings, "discord_client_secret", "app-secret")
    monkeypatch.setattr(settings, "discord_bot_token", "test-token")
    monkeypatch.setattr(discord, "transport", httpx.MockTransport(server.handle))
    monkeypatch.setattr(discord, "sleep", server.waits.append)
    yield server


class Talk(Court):
    """A troupe with its Discord server connected, its staff role chosen, and three
    characters: Agnès Wren (the player's), Marcus Vale (Bram's) and Cora Lind
    (Cass's). Agnès's and Marcus's players have linked Discord and are on the server."""

    def __init__(
        self, client_for: Callable[[], TestClient], session: Session, fake: FakeTalk
    ) -> None:
        super().__init__(client_for, session)
        self.fake = fake
        self.bram = sign_up(client_for, "bram")
        self.cass = sign_up(client_for, "cass")
        self.marcus = member_character(self.troupe, self.bram, "Marcus Vale")
        self.cora = member_character(self.troupe, self.cass, "Cora Lind")
        assert self.manage(on=False, roles=[STS]).status_code == 204
        self.user(self.troupe.player).discord_user_id = PLAYER
        self.user(self.bram).discord_user_id = OTHER
        self.user(self.cass).discord_user_id = THIRD_PLAYER
        session.flush()
        fake.add_member(PLAYER, "nightowl")
        fake.add_member(OTHER, "bramble")
        fake.add_member(THIRD_PLAYER, "cassie")

    def user(self, person: Person) -> User:
        return self.session.get_one(User, uuid.UUID(person.id))

    def character(self, character_id: str) -> Character:
        return self.session.get_one(Character, uuid.UUID(character_id))

    def ask(
        self,
        person: Person | None = None,
        character: str | None = None,
        others: list[str] | None = None,
        name: str | None = None,
    ) -> Any:
        person = person or self.troupe.player
        return person.client.post(
            f"/characters/{character or self.agnes}/conversations",
            json={"troupe_id": self.troupe.id, "others": others or [self.marcus], "name": name},
        )

    def asked(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
        response = self.ask(*args, **kwargs)
        assert response.status_code == 200, response.text
        return response.json()

    def work(self, later: timedelta = timedelta()) -> int:
        return conversations.work_due(self.session, conversations.now() + later)

    def conversation(self, conversation_id: str) -> Conversation:
        found = self.session.get_one(Conversation, uuid.UUID(conversation_id))
        self.session.refresh(found)
        return found

    def made(self, name: str) -> dict[str, Any]:
        return next(c for c in self.fake.every_channel() if c.get("name") == name)

    def settings_put(self, person: Person | None = None, **values: Any) -> Any:
        body = {"mode": "open", "most_characters": 8, "most_open": 20, **values}
        return (person or self.troupe.storyteller).client.put(
            f"/troupes/{self.troupe.id}/conversations/settings", json=body
        )

    def staff(self, person: Person | None = None) -> dict[str, Any]:
        response = (person or self.troupe.storyteller).client.get(
            f"/troupes/{self.troupe.id}/conversations"
        )
        assert response.status_code == 200, response.text
        return response.json()

    def between(self, person: Person | None = None) -> dict[str, Any]:
        response = (person or self.troupe.storyteller).client.get(
            f"/troupes/{self.troupe.id}/between-characters"
        )
        assert response.status_code == 200, response.text
        return response.json()

    def bell_of(self, person: Person) -> list[str]:
        return [n["summary"] for n in person.client.get("/notifications").json()["items"]]


@pytest.fixture
def talk(client_for: Callable[[], TestClient], session: Session, fake: FakeTalk) -> Talk:
    return Talk(client_for, session, fake)


def allowed(channel: dict[str, Any]) -> set[str]:
    """Who a channel lets in: the ids of its overwrites that allow viewing it."""
    return {
        str(o["id"])
        for o in channel.get("permission_overwrites") or []
        if int(o.get("allow", 0)) & discord.VIEW_CHANNEL
    }


# --- asking and making ---------------------------------------------------------------------


def test_a_player_asks_and_horatio_makes_the_channel(talk: Talk, fake: FakeTalk) -> None:
    mine = talk.troupe.player.client.get(f"/characters/{talk.agnes}/conversations").json()
    [there] = mine["troupes"]
    assert (there["unavailable"], there["why_not"], there["as_player"]) == (None, None, True)
    picks = talk.troupe.player.client.get(
        f"/characters/{talk.agnes}/conversations/choices", params={"troupe_id": talk.troupe.id}
    ).json()
    assert [c["name"] for c in picks] == ["Cora Lind", "Marcus Vale"]

    asked = talk.asked()

    conversation = asked["conversation"]
    assert asked["existing"] is False
    assert conversation["state"] == "queued"
    # Named for its two characters, alphabetical whoever asked.
    assert conversation["title"] == "#agnes-wren-marcus-vale"
    assert [m["name"] for m in conversation["members"]] == ["Agnès Wren", "Marcus Vale"]

    assert talk.work() == 1

    category, channel = fake.made[-2:]
    assert (category["name"], category["type"]) == ("chat-1", 4)
    assert channel["name"] == "agnes-wren-marcus-vale"
    assert channel["parent_id"] == category["id"]
    assert channel["topic"] == (
        "A private conversation between Agnès Wren and Marcus Vale, from Horatio."
    )
    assert allowed(channel) == {BOT, STS, PLAYER, OTHER}
    everyone = next(o for o in channel["permission_overwrites"] if o["id"] == GUILD)
    assert int(everyone["deny"]) & discord.VIEW_CHANNEL
    settings = talk.settings()
    assert settings["conversations"]["categories"] == {GUILD: [category["id"]]}
    # Its category is queued to be put in alphabetical order (#1464).
    assert settings["sorting"]["queue"] == {GUILD: [category["id"]]}

    now = talk.troupe.player.client.get(f"/conversations/{conversation['id']}").json()
    assert now["state"] == "made"
    assert now["link"] == f"https://discord.com/channels/{GUILD}/{channel['id']}"
    for person, line in (
        (talk.troupe.player, "Agnès Wren's private conversation with Marcus Vale is ready"),
        (talk.bram, "Marcus Vale's private conversation with Agnès Wren is ready"),
    ):
        assert any(line in n for n in talk.bell_of(person)), talk.bell_of(person)
    # Nobody else sees it.
    assert talk.cass.client.get(f"/conversations/{conversation['id']}").status_code == 404
    assert (
        talk.troupe.assistant.client.get(f"/conversations/{conversation['id']}").status_code == 200
    )
    log = talk.log()
    assert any(
        "asked for a private Discord conversation between Agnès Wren and Marcus Vale" in m
        for m in log
    )
    assert any(
        "Horatio made the private Discord conversation #agnes-wren-marcus-vale" in m for m in log
    )


def test_asking_for_the_same_characters_takes_you_to_it(talk: Talk, fake: FakeTalk) -> None:
    first = talk.asked()["conversation"]
    again = talk.asked(talk.bram, talk.marcus, [talk.agnes])

    assert again["existing"] is True
    assert again["conversation"]["id"] == first["id"]
    talk.work()
    # Made, it still takes you to it, and only one channel was made.
    assert talk.asked()["conversation"]["id"] == first["id"]
    assert [c["name"] for c in fake.made if c["type"] == 0] == ["agnes-wren-marcus-vale"]
    # One player's other character is a conversation of its own.
    other = member_character(talk.troupe, talk.troupe.player, "Bea Holt")
    assert talk.asked(character=other)["conversation"]["id"] != first["id"]


def test_two_requests_at_the_same_moment_make_one(
    talk: Talk, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = talk.asked()["conversation"]
    # The other request looked before this one was written, and found nothing.
    real = Session.scalar
    looked: list[bool] = []

    def scalar(self: Session, statement: Any, *args: Any, **kwargs: Any) -> Any:
        if "members_key" in str(statement) and not looked:
            looked.append(True)
            return None
        return real(self, statement, *args, **kwargs)

    monkeypatch.setattr(Session, "scalar", scalar)
    again = talk.asked(talk.bram, talk.marcus, [talk.agnes])

    assert again["existing"] is True
    assert again["conversation"]["id"] == first["id"]
    assert looked == [True]


def test_the_key_is_unique(talk: Talk) -> None:
    talk.asked()
    found = talk.session.scalars(select(Conversation)).one()
    talk.session.add(
        Conversation(
            troupe_id=found.troupe_id,
            members_key=found.members_key,
            state="queued",
            asked_by_id=found.asked_by_id,
            asked_at=found.asked_at,
        )
    )
    with pytest.raises(IntegrityError), talk.session.begin_nested():
        talk.session.flush()


def test_three_or_more_need_a_name_and_a_taken_name_gets_a_number(
    talk: Talk, fake: FakeTalk
) -> None:
    unnamed = talk.ask(others=[talk.marcus, talk.cora])
    assert unnamed.status_code == 422
    assert "needs a name" in unnamed.json()["detail"]
    fake.channels.append({"id": "4000", "type": 0, "name": "the-boathouse"})

    asked = talk.asked(others=[talk.marcus, talk.cora], name="The Boathouse!")

    assert asked["conversation"]["title"] == "#the-boathouse"
    talk.work()
    channel = fake.made[-1]
    assert channel["name"] == "the-boathouse-2"
    assert channel["topic"] == (
        "A private conversation between Agnès Wren, Cora Lind and Marcus Vale, from Horatio."
    )
    assert allowed(channel) == {BOT, STS, PLAYER, OTHER, THIRD_PLAYER}


# --- the troupe's controls ----------------------------------------------------------------


def test_with_approval_a_request_waits_for_a_storyteller(talk: Talk, fake: FakeTalk) -> None:
    assert talk.settings_put(talk.troupe.assistant, mode="approval").status_code == 403
    assert talk.settings_put(mode="approval").status_code == 204

    conversation = talk.asked()["conversation"]

    assert conversation["state"] == "waiting"
    assert talk.work() == 0
    assert any(
        "asks for a private Discord conversation" in n for n in talk.bell_of(talk.troupe.lead)
    )
    # Marcus's player hears nothing until it's approved.
    assert not any("conversation" in n for n in talk.bell_of(talk.bram))
    waiting = talk.troupe.lead.client.get(f"/troupes/{talk.troupe.id}/waiting").json()
    assert any(w["kind"] == "conversation_requests" and w["count"] == 1 for w in waiting)
    assert [c["id"] for c in talk.staff()["waiting"]] == [conversation["id"]]
    url = f"/conversations/{conversation['id']}"
    assert talk.troupe.assistant.client.post(f"{url}/approve").status_code == 403

    refused = talk.troupe.storyteller.client.post(f"{url}/refuse", json={"reason": "Not yet."})

    assert refused.status_code == 204
    assert talk.troupe.player.client.get(url).status_code == 404
    assert any(
        "refused your conversation between Agnès Wren and Marcus Vale. They said: Not yet." in n
        for n in talk.bell_of(talk.troupe.player)
    )
    # Asked again, it waits again; approved, Horatio makes it.
    again = talk.asked()["conversation"]
    assert again["state"] == "waiting"
    approved = talk.troupe.storyteller.client.post(f"/conversations/{again['id']}/approve")
    assert approved.json()["state"] == "queued"
    assert any("approved your conversation" in n for n in talk.bell_of(talk.troupe.player))
    talk.work()
    assert any("is ready on Discord" in n for n in talk.bell_of(talk.bram))
    log = talk.log()
    assert any("set the troupe's private Discord conversations to needing a" in m for m in log)
    assert any("refused the private Discord conversation between" in m for m in log)
    assert any("approved the private Discord conversation between" in m for m in log)


def test_off_hides_it_but_staff_still_ask_on_behalf(talk: Talk) -> None:
    assert talk.settings_put(mode="off").status_code == 204

    [there] = talk.troupe.player.client.get(f"/characters/{talk.agnes}/conversations").json()[
        "troupes"
    ]
    assert (
        there["unavailable"] == "Lords of the Night's storytellers have turned conversations off."
    )
    assert talk.ask().status_code == 409

    staff = talk.troupe.assistant.client.get(f"/characters/{talk.agnes}/conversations").json()
    assert staff["troupes"][0]["on_behalf"] is True
    picks = talk.troupe.assistant.client.get(
        f"/characters/{talk.agnes}/conversations/choices", params={"troupe_id": talk.troupe.id}
    ).json()
    assert {c["name"] for c in picks} == {"Cora Lind", "Marcus Vale"}
    asked = talk.asked(talk.troupe.assistant)
    assert asked["conversation"]["state"] == "queued"
    # Narrators don't.
    assert talk.ask(talk.troupe.narrator).status_code in (403, 404)


def test_storytellers_stop_one_player_asking(talk: Talk) -> None:
    url = f"/troupes/{talk.troupe.id}/between-characters/stopped/{talk.bram.id}"
    assert talk.troupe.assistant.client.put(url, json={"reason": "x"}).status_code == 403
    assert talk.troupe.storyteller.client.put(url, json={"reason": "Spamming."}).status_code == 204

    refused = talk.ask(talk.bram, talk.marcus, [talk.agnes])
    assert refused.status_code == 403
    assert "turned asking for conversations and sending letters off" in refused.json()["detail"]
    [there] = talk.bram.client.get(f"/characters/{talk.marcus}/conversations").json()["troupes"]
    assert "turned asking for conversations and sending letters off for you" in there["why_not"]
    # The reason is for staff alone.
    assert "Spamming" not in json.dumps(there)
    # Others still include Marcus.
    assert talk.asked()["conversation"]["state"] == "queued"
    [stopped] = talk.between()["stopped"]
    assert (stopped["name"], stopped["reason"], stopped["by"]) == (
        "bram",
        "Spamming.",
        "storyteller",
    )

    assert talk.troupe.storyteller.client.delete(url).status_code == 204
    assert talk.ask(talk.bram, talk.marcus, [talk.cora]).status_code == 200
    log = talk.log()
    assert any(
        "stopped bram asking for private Discord conversations and sending letters (Spamming.)" in m
        for m in log
    )
    assert any(
        "let bram ask for private Discord conversations and send letters again" in m for m in log
    )


def test_the_troupes_limits(talk: Talk) -> None:
    assert talk.settings_put(most_characters=2, most_open=1).status_code == 204

    too_many = talk.ask(others=[talk.marcus, talk.cora], name="The Boathouse")
    assert too_many.status_code == 422
    assert "at most 2 characters in one conversation" in too_many.json()["detail"]
    talk.asked()
    full = talk.ask(others=[talk.cora])
    assert full.status_code == 409
    assert "Agnès Wren is in as many open conversations as" in full.json()["detail"]


def own_limit(talk: Talk, value: int | None, person: Person | None = None) -> Any:
    """Set Agnès's own limit of open conversations (#1509); None: back to the troupe's."""
    return (person or talk.troupe.storyteller).client.put(
        f"/characters/{talk.agnes}/conversations/limits",
        json={"troupe_id": talk.troupe.id, "most_open": value},
    )


def limits_seen(talk: Talk, person: Person) -> Any:
    found = person.client.get(f"/characters/{talk.agnes}/conversations").json()
    [there] = found["troupes"]
    return there["limits"]


def test_a_characters_own_limit_raises_or_lowers_the_troupes(talk: Talk) -> None:
    assert talk.settings_put(most_open=2).status_code == 204
    talk.asked()

    # Lower than the troupe's: the player is told their limit, not whose it is.
    assert own_limit(talk, 1).status_code == 204
    full = talk.ask(others=[talk.cora])
    assert full.status_code == 409
    assert full.json()["detail"] == (
        "Agnès Wren is in as many open conversations as Lords of the Night allows (1)."
    )

    # Higher than the troupe's.
    assert own_limit(talk, 3).status_code == 204
    talk.asked(others=[talk.cora])
    dora = member_character(talk.troupe, talk.cass, "Dora Finch")
    talk.asked(others=[dora])

    # Lowered below what she has, nothing closes: she just can't open another.
    assert own_limit(talk, 1).status_code == 204
    mine = talk.troupe.player.client.get(f"/characters/{talk.agnes}/conversations").json()
    assert len([c for c in mine["conversations"] if c["state"] in conversations.LIVE]) == 3
    assert all(c["closing_at"] is None for c in mine["conversations"])
    group = talk.ask(others=[talk.marcus, talk.cora], name="The Boathouse")
    assert group.status_code == 409
    assert group.json()["detail"].endswith("allows (1).")

    # Cleared, the troupe's holds again.
    assert own_limit(talk, None).status_code == 204
    group = talk.ask(others=[talk.marcus, talk.cora], name="The Boathouse")
    assert group.status_code == 409
    assert group.json()["detail"].endswith("allows (2).")
    assert limits_seen(talk, talk.troupe.storyteller)["own_most_open"] is None
    assert talk.settings_put(most_open=4).status_code == 204
    talk.asked(others=[talk.marcus, talk.cora], name="The Boathouse")


def test_none_open_keeps_a_character_out_of_any(talk: Talk) -> None:
    conversation = talk.asked(talk.bram, talk.marcus, [talk.cora])["conversation"]
    assert own_limit(talk, 0).status_code == 204

    refused = talk.ask()
    assert refused.status_code == 409
    assert (
        refused.json()["detail"]
        == "Agnès Wren can't be in a conversation in Lords of the Night now."
    )
    # Nor on her behalf, nor added to one.
    on_behalf = talk.ask(talk.troupe.storyteller, talk.marcus, [talk.agnes])
    assert on_behalf.status_code == 409
    added = talk.troupe.storyteller.client.post(
        f"/conversations/{conversation['id']}/characters",
        json={"character_id": talk.agnes, "name": "The Boathouse"},
    )
    assert added.status_code == 409
    # Each at its own limit, each is named with it.
    assert talk.settings_put(most_open=1).status_code == 204
    both = talk.ask(talk.troupe.storyteller, talk.marcus, [talk.agnes])
    assert both.json()["detail"] == (
        "Agnès Wren (0) and Marcus Vale (1) are in as many open conversations as"
        " Lords of the Night allows."
    )


def test_storytellers_set_a_characters_limits_and_the_troupes_log_says(talk: Talk) -> None:
    # Players and the other staff don't; the player never sees that it was set for them.
    assert own_limit(talk, 5, talk.troupe.player).status_code == 403
    assert own_limit(talk, 5, talk.troupe.assistant).status_code == 403
    assert limits_seen(talk, talk.troupe.player) is None
    assert limits_seen(talk, talk.troupe.assistant) == {
        "most_open": 20,
        "own_most_open": None,
        "most_held": 1,
        "own_most_held": None,
        "can_change": False,
    }
    assert own_limit(talk, -1).status_code == 422
    assert own_limit(talk, conversations.MOST_OPEN_LIMIT + 1).status_code == 422

    assert own_limit(talk, 5).status_code == 204
    assert own_limit(talk, 5).status_code == 204
    assert limits_seen(talk, talk.troupe.storyteller) == {
        "most_open": 20,
        "own_most_open": 5,
        "most_held": 1,
        "own_most_held": None,
        "can_change": True,
    }
    assert limits_seen(talk, talk.troupe.player) is None
    # One left out stays as it is.
    left_out = talk.troupe.storyteller.client.put(
        f"/characters/{talk.agnes}/conversations/limits", json={"troupe_id": talk.troupe.id}
    )
    assert left_out.status_code == 204
    assert limits_seen(talk, talk.troupe.storyteller)["own_most_open"] == 5
    assert own_limit(talk, None).status_code == 204

    log = talk.log()
    assert (
        log.count(
            "storyteller set Agnès Wren's limit of open conversations to 5, where the troupe's"
            " is 20."
        )
        == 1
    )
    assert (
        "storyteller set Agnès Wren's limit of open conversations back to the troupe's (20)." in log
    )
    # In the troupe's log alone: not the character's, which its player reads.
    own = talk.troupe.player.client.get(f"/characters/{talk.agnes}/log").json()
    assert not any("limit" in e["message"] for e in own)

    # A character not in the troupe has no limits there.
    outsider = sign_up(talk.troupe.client_for, "outsider")
    elsewhere = member_character(talk.troupe, outsider, "Ezra Pike")
    assert (
        outsider.client.delete(f"/characters/{elsewhere}/troupes/{talk.troupe.id}").status_code
        == 204
    )
    gone = talk.troupe.storyteller.client.put(
        f"/characters/{elsewhere}/conversations/limits",
        json={"troupe_id": talk.troupe.id, "most_open": 2},
    )
    assert gone.status_code in (403, 404)


def test_only_characters_of_the_troupe_the_player_may_pick(talk: Talk) -> None:
    outsider = sign_up(talk.troupe.client_for, "outsider")
    elsewhere = member_character(talk.troupe, outsider, "Ezra Pike")
    left = outsider.client.delete(f"/characters/{elsewhere}/troupes/{talk.troupe.id}")
    assert left.status_code == 204, left.text
    refused = talk.ask(others=[elsewhere])
    assert refused.status_code == 422
    # Nor as someone else's character.
    assert talk.ask(talk.bram, talk.agnes, [talk.marcus]).status_code in (403, 404)


# --- servers, invites and Discord accounts ---------------------------------------------------


def test_a_full_main_server_sends_it_to_an_overflow_server(talk: Talk, fake: FakeTalk) -> None:
    add_server(talk, fake, OVERFLOW, "Court of Ash II")
    fake.channels.extend(channels(500 - len(fake.channels), start=10000))
    fake.members_on[OVERFLOW] = {PLAYER}

    talk.asked()
    talk.work()

    channel = fake.made[-1]
    assert channel["guild"] == OVERFLOW
    # The staff role there is the one named as the main server's.
    assert allowed(channel) == {BOT, OVERFLOW_STS, PLAYER}
    conversation = talk.session.scalars(select(Conversation)).one()
    assert conversation.waiting[talk.bram.id]["status"] == "absent"
    assert any(
        "You're invited to Court of Ash II, another of Lords of the Night's Discord servers,"
        " where Marcus Vale's private conversation #agnes-wren-marcus-vale is." in n
        for n in talk.bell_of(talk.bram)
    )
    shown = talk.bram.client.get(f"/conversations/{conversation.id}").json()
    assert shown["waiting_for"] == [{"name": "bram", "status": "absent"}]

    # Once they've joined, Horatio lets them in.
    fake.members_on[OVERFLOW].add(OTHER)
    talk.work(conversations.LOOK_AGAIN)
    assert OTHER in allowed(talk.made("agnes-wren-marcus-vale"))
    assert talk.conversation(str(conversation.id)).waiting == {}


def test_with_every_server_full_it_waits_and_staff_hear_once(talk: Talk, fake: FakeTalk) -> None:
    fake.channels.extend(channels(500 - len(fake.channels), start=10000))
    first = talk.asked()["conversation"]
    talk.asked(others=[talk.cora])

    talk.work()
    talk.work(conversations.TRY_AGAIN)

    assert talk.conversation(first["id"]).state == "queued"
    told = [n for n in talk.bell_of(talk.troupe.lead) if "Discord servers is full" in n]
    assert len(told) == 1
    shown = talk.troupe.player.client.get(f"/conversations/{first['id']}").json()
    assert "Every one of the troupe's Discord servers is full" in shown["note"]


def test_discord_asking_to_wait_stops_the_round(talk: Talk, fake: FakeTalk) -> None:
    first = talk.asked()["conversation"]
    fake.refuse_making.append((429, {"retry_after": 30, "message": "Slow down"}))

    talk.work()

    found = talk.conversation(first["id"])
    assert found.state == "queued"
    assert found.due_at is not None and found.due_at > conversations.now()
    talk.work(timedelta(minutes=2))
    assert talk.conversation(first["id"]).state == "made"


def test_a_typed_username_waits_for_a_storyteller(talk: Talk, fake: FakeTalk) -> None:
    bram = talk.user(talk.bram)
    bram.discord_user_id = None
    bram.discord_handle = "bramble"
    talk.session.flush()

    conversation = talk.asked()["conversation"]
    talk.work()

    found = talk.conversation(conversation["id"])
    assert found.waiting[talk.bram.id]["status"] == "confirm"
    assert allowed(talk.made("agnes-wren-marcus-vale")) == {BOT, STS, PLAYER}
    answered = talk.troupe.storyteller.client.post(
        f"/troupes/{talk.troupe.id}/discord/characters/{talk.marcus}/match",
        json={"its_them": True},
    )
    assert answered.status_code == 200, answered.text
    talk.work()
    assert OTHER in allowed(talk.made("agnes-wren-marcus-vale"))


def test_an_npcs_assigned_player_is_let_in(talk: Talk, fake: FakeTalk) -> None:
    npc = talk.troupe.storyteller.client.post(
        f"/troupes/{talk.troupe.id}/npcs", json={"name": "Prince Vasquez", "wizard": False}
    ).json()["id"]
    assigned = talk.troupe.storyteller.client.post(
        f"/troupes/{talk.troupe.id}/npc-assignments",
        json={"character_id": npc, "user_id": talk.cass.id},
    )
    assert assigned.status_code in (200, 201), assigned.text

    talk.asked(talk.troupe.storyteller, npc, [talk.agnes])
    talk.work()

    assert allowed(talk.made("agnes-wren-prince-vasquez")) == {BOT, STS, PLAYER, THIRD_PLAYER}


# --- changes later ---------------------------------------------------------------------------


def test_adding_and_taking_out_characters(talk: Talk, fake: FakeTalk) -> None:
    conversation = talk.asked()["conversation"]
    talk.work()
    url = f"/conversations/{conversation['id']}"
    assert (
        talk.cass.client.post(f"{url}/characters", json={"character_id": talk.cora}).status_code
        == 404
    )

    unnamed = talk.bram.client.post(f"{url}/characters", json={"character_id": talk.cora})
    assert unnamed.status_code == 422
    added = talk.bram.client.post(
        f"{url}/characters", json={"character_id": talk.cora, "name": "Three of Us"}
    )
    assert added.status_code == 200, added.text
    talk.work()
    channel = talk.made("three-of-us")
    assert THIRD_PLAYER in allowed(channel)

    # A set another conversation has is refused, and names it.
    other = talk.asked(others=[talk.cora])["conversation"]
    duplicate = talk.bram.client.delete(f"{url}/characters/{talk.marcus}")
    assert duplicate.status_code == 409
    assert duplicate.json()["detail"]["conversation_id"] == other["id"]

    # Cass takes Cora out; Bram can't take Agnès out.
    assert talk.bram.client.delete(f"{url}/characters/{talk.agnes}").status_code == 403
    out = talk.cass.client.delete(f"{url}/characters/{talk.cora}")
    assert out.status_code == 200, out.text
    talk.work()
    assert THIRD_PLAYER not in allowed(talk.made("three-of-us"))
    left = next(m for m in out.json()["members"] if m["name"] == "Cora Lind")
    assert left["left_why"] == "taken_out"
    # A chosen name stays.
    assert out.json()["title"] == "#three-of-us"

    # Left with one character, it is marked to close.
    alone = talk.troupe.storyteller.client.delete(f"{url}/characters/{talk.marcus}")
    assert alone.status_code == 200, alone.text
    found = talk.conversation(conversation["id"])
    assert (found.closing_reason, found.members_key) == ("alone", None)
    assert any(
        "took Marcus Vale out of the private conversation" in n for n in talk.bell_of(talk.bram)
    )


def test_renaming_a_conversation_of_three(talk: Talk, fake: FakeTalk) -> None:
    conversation = talk.asked(others=[talk.marcus, talk.cora], name="Boathouse")["conversation"]
    talk.work()
    url = f"/conversations/{conversation['id']}/name"
    assert talk.bram.client.put(url, json={"name": "Mine now"}).status_code == 403

    renamed = talk.troupe.player.client.put(url, json={"name": "The Crypt"})

    assert renamed.status_code == 200, renamed.text
    talk.work()
    assert any(c.get("name") == "the-crypt" for c in fake.channels)


def test_a_two_character_channel_follows_its_characters(talk: Talk, fake: FakeTalk) -> None:
    conversation = talk.asked()["conversation"]
    talk.work()

    renames.rename(talk.session, talk.user(talk.bram), talk.character(talk.marcus), "Abel Vale")
    talk.work()

    channel = next(
        c for c in fake.channels if c.get("id") == talk.conversation(conversation["id"]).channel_id
    )
    assert channel["name"] == "abel-vale-agnes-wren"
    assert (
        channel["topic"] == "A private conversation between Abel Vale and Agnès Wren, from Horatio."
    )


def test_a_character_moved_to_another_player_lets_them_in_instead(
    talk: Talk, fake: FakeTalk
) -> None:
    talk.asked()
    talk.work()
    marcus = talk.character(talk.marcus)
    marcus.player_id = uuid.UUID(talk.cass.id)
    discord_channels.changed(talk.session, marcus)
    talk.session.flush()

    talk.work()

    assert allowed(talk.made("agnes-wren-marcus-vale")) == {BOT, STS, PLAYER, THIRD_PLAYER}


def test_a_character_made_an_npc_stays_in_and_lets_its_player_out(
    talk: Talk, fake: FakeTalk
) -> None:
    conversation = talk.asked()["conversation"]
    talk.work()
    asker = talk.troupe.player.client
    assert asker.get(f"/conversations/{conversation['id']}").status_code == 200
    agnes = talk.character(talk.agnes)

    npc_moves.move(talk.session, talk.user(talk.troupe.custodian), agnes, "Moved abroad")
    talk.session.flush()
    talk.work()

    # Though they asked for it, they are let out of the channel, and read it no more.
    assert allowed(talk.made("agnes-wren-marcus-vale")) == {BOT, STS, OTHER}
    assert asker.get(f"/conversations/{conversation['id']}").status_code == 404
    assert asker.get(f"/conversations/{conversation['id']}/history").status_code == 404
    kept = talk.bram.client.get(f"/conversations/{conversation['id']}")
    assert kept.status_code == 200, kept.text
    assert {m["name"] for m in kept.json()["members"]} == {"Agnès Wren", "Marcus Vale"}


def test_staff_roles_changing_reach_every_conversation(talk: Talk, fake: FakeTalk) -> None:
    talk.asked()
    talk.work()

    assert talk.manage(on=False, roles=[]).status_code == 204
    talk.work()

    assert allowed(talk.made("agnes-wren-marcus-vale")) == {BOT, PLAYER, OTHER}


# --- the daily check -------------------------------------------------------------------------


def test_the_daily_check_finds_a_channel_changed_by_hand(talk: Talk, fake: FakeTalk) -> None:
    conversation = talk.asked()["conversation"]
    talk.work()
    channel = talk.made("agnes-wren-marcus-vale")
    channel["name"] = "secret-plans"
    channel["permission_overwrites"] = [
        o for o in channel["permission_overwrites"] if o["id"] != GUILD
    ]
    row = discord_channels.locked(talk.session, uuid.UUID(talk.troupe.id))
    assert row is not None

    assert discord_channels.due_check(row.settings, conversations.now())
    discord_channels.check_due(talk.session)

    shown = talk.troupe.storyteller.client.get(f"/conversations/{conversation['id']}").json()
    assert {p["kind"] for p in shown["problems"]} == {"name", "access"}
    assert (
        talk.troupe.player.client.get(f"/conversations/{conversation['id']}").json()["problems"]
        == []
    )
    told = [n for n in talk.bell_of(talk.troupe.lead) if "#agnes-wren-marcus-vale" in n]
    assert len(told) == 2

    fixed = talk.troupe.storyteller.client.post(
        f"/conversations/{conversation['id']}/fix", json={"how": "fix"}
    )
    assert fixed.status_code == 200, fixed.text
    assert fixed.json()["problems"] == []
    assert channel["name"] == "agnes-wren-marcus-vale"
    everyone = next(o for o in channel["permission_overwrites"] if o["id"] == GUILD)
    assert int(everyone["deny"]) & discord.VIEW_CHANNEL

    # Deleted by hand, it can be made again.
    fake.channels.remove(channel)
    discord_channels.check_due(talk.session, conversations.now() + timedelta(days=1))
    shown = talk.troupe.storyteller.client.get(f"/conversations/{conversation['id']}").json()
    assert [(p["kind"], p["fix"]) for p in shown["problems"]] == [("deleted", "remake")]
    remade = talk.troupe.storyteller.client.post(
        f"/conversations/{conversation['id']}/fix", json={"how": "remake"}
    )
    assert remade.json()["state"] == "queued"
    talk.work()
    assert talk.made("agnes-wren-marcus-vale")["id"] != channel["id"]


# --- closing and reopening (#1466) -----------------------------------------------------------


def test_a_closed_conversation_is_reopened_not_made_again(talk: Talk, fake: FakeTalk) -> None:
    first = talk.asked()["conversation"]
    talk.work()
    conversation = talk.conversation(first["id"])
    conversations.mark_closing(
        talk.session, conversation, conversations.ARCHIVED, conversations.now()
    )
    assert conversations.closing_due(talk.session) == [conversation]
    conversations.closed(talk.session, conversation)
    talk.session.flush()

    again = talk.asked()

    assert again["existing"] is False
    assert again["conversation"]["id"] == first["id"]
    assert again["conversation"]["state"] == "queued"
    talk.work()
    assert talk.conversation(first["id"]).state == "made"
    assert len([c for c in fake.made if c["type"] == 0]) == 2


def test_a_request_not_made_closes_at_once(talk: Talk) -> None:
    assert talk.settings_put(mode="approval").status_code == 204
    conversation = talk.asked()["conversation"]
    found = talk.conversation(conversation["id"])

    conversations.mark_closing(talk.session, found, conversations.ALONE, conversations.now())

    assert (found.state, found.members_key) == ("closed", None)


def test_disconnecting_keeps_who_can_ask(talk: Talk) -> None:
    assert talk.settings_put(mode="approval", most_open=3).status_code == 204
    url = f"/troupes/{talk.troupe.id}/between-characters/stopped/{talk.bram.id}"
    assert talk.troupe.storyteller.client.put(url, json={"reason": "x"}).status_code == 204

    gone = talk.troupe.storyteller.client.delete(f"/troupes/{talk.troupe.id}/discord")

    assert gone.status_code == 204
    staff = talk.staff()
    assert (staff["settings"]["mode"], staff["settings"]["most_open"]) == ("approval", 3)
    assert [s["name"] for s in talk.between()["stopped"]] == ["bram"]
    assert staff["unavailable"] == "Lords of the Night has no Discord server connected."
