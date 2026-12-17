"""Notifications as Discord messages (#1484): a person who linked their Discord account
turns them on, ticks the kinds that come to Discord, and chooses for a letter, a
downtime's results or a story whether the message carries what it says. The delivery
worker opens their direct messages with the bot and sends each one, to a fake Discord
here. Where the troupe's Discord already posts the same thing to the character's own
channel, no message comes as well. Discord refusing one is told in the bell, once.

The guard: a Discord message never says more than the person could read in Horatio,
so an alias's recipient never learns who wrote it, and a letter in a language their
character doesn't know comes without its words."""

import json
import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import delivery, discord_dms, notifications
from horatio.config import get_settings
from horatio.connectors import discord
from horatio.models import DiscordNotice, TroupeConnector, User
from tests.api_helpers import Person, Troupe, sign_up
from tests.test_api_responses import Scene
from tests.test_delivery_connectors import deliver
from tests.test_letter_touches import alias, speaks
from tests.test_letters import Post
from tests.test_web_push import MORNING, NIGHT, quiet

DM = "9001"


@dataclass
class FakeDiscord:
    """Discord's API as far as direct messages go: opens a DM channel, takes messages,
    or refuses as told."""

    opened: list[str] = field(default_factory=list)
    sent: list[str] = field(default_factory=list)
    refuse: tuple[int, int] | None = None

    def __call__(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else {}
        if request.url.path.endswith("/users/@me/channels"):
            self.opened.append(body["recipient_id"])
            return httpx.Response(200, json={"id": DM, "type": 1})
        if request.url.path.endswith(f"/channels/{DM}/messages"):
            if self.refuse is not None:
                status, code = self.refuse
                return httpx.Response(status, json={"code": code, "message": "No."})
            assert body["allowed_mentions"] == {"parse": []}
            self.sent.append(body["content"])
            return httpx.Response(200, json={"id": str(len(self.sent))})
        return httpx.Response(404, json={"code": 10003})


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> Iterator[FakeDiscord]:
    """A server with its Discord bot set up, talking to a fake Discord."""
    found = FakeDiscord()
    settings = get_settings()
    monkeypatch.setattr(settings, "discord_client_id", "123")
    monkeypatch.setattr(settings, "discord_client_secret", "secret")
    monkeypatch.setattr(settings, "discord_bot_token", "token")
    monkeypatch.setattr(discord, "transport", httpx.MockTransport(found))
    monkeypatch.setattr(discord, "sleep", lambda _seconds: None)
    yield found


def ok(response: Any) -> Any:
    assert response.status_code < 300, response.text
    return response.json()


def user_of(session: Session, person: Person) -> User:
    return session.get_one(User, uuid.UUID(person.id))


def link(session: Session, person: Person, discord_id: str = "4242") -> None:
    """The person's Discord account linked, as Discord's own sign-in would."""
    user_of(session, person).discord_user_id = discord_id
    session.flush()


def turn_on(person: Person, *topics: str, content: tuple[str, ...] = ()) -> dict[str, Any]:
    shown = ok(person.client.put("/notification-settings/discord", json={"on": True}))
    for topic in topics:
        shown = ok(
            person.client.put(
                "/notification-settings", json={"topic": topic, "way": "discord", "on": True}
            )
        )
    for topic in content:
        shown = ok(
            person.client.put(
                "/notification-settings/discord-content", json={"topic": topic, "on": True}
            )
        )
    return shown


def waiting(session: Session) -> list[DiscordNotice]:
    return list(
        session.scalars(select(DiscordNotice).order_by(DiscordNotice.created_at, DiscordNotice.id))
    )


def topic(shown: dict[str, Any], name: str) -> dict[str, Any]:
    return next(t for g in shown["groups"] for t in g["topics"] if t["name"] == name)


def test_without_a_bot_or_a_linked_account_nothing_comes(
    client_for: Callable[[], TestClient], session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "discord_bot_token", None)
    person = sign_up(client_for, "botless")
    shown = ok(person.client.get("/notification-settings"))
    assert shown["discord"] == {"available": False, "linked": False, "on": False, "refused": None}
    refused = person.client.put("/notification-settings/discord", json={"on": True})
    assert refused.status_code == 409
    assert "aren't set up" in refused.json()["detail"]


def test_a_linked_account_is_needed(
    client_for: Callable[[], TestClient], session: Session, fake: FakeDiscord
) -> None:
    person = sign_up(client_for, "unlinked")
    refused = person.client.put("/notification-settings/discord", json={"on": True})
    assert refused.status_code == 409
    assert refused.json()["detail"] == "Link your Discord account first, under Account › Sign-in."
    link(session, person)
    shown = turn_on(person)
    assert shown["discord"] == {"available": True, "linked": True, "on": True, "refused": None}


def test_each_kind_ticked_comes_as_a_line_and_a_link(
    client_for: Callable[[], TestClient], session: Session, fake: FakeDiscord
) -> None:
    person = sign_up(client_for, "dm-line")
    link(session, person, "4242")
    shown = turn_on(person, "boons")
    # Off until ticked, every kind with a bell; never those that stay in Horatio.
    assert {r["way"]: r["on"] for r in topic(shown, "boons")["routes"]}["discord"] is True
    assert {r["way"]: r["on"] for r in topic(shown, "renames")["routes"]}["discord"] is False
    assert "discord" not in {r["way"] for r in topic(shown, "blog_new")["routes"]}
    # Only a kind with something to say can carry it.
    assert topic(shown, "boons")["discord_content"] is None
    assert topic(shown, "letters")["discord_content"] is False

    user = user_of(session, person)
    notifications.notify(session, [user.id], "character.renamed", "Renamed.", "/characters")
    notifications.notify(
        session, [user.id], "boon.accepted", "Your boon was accepted.", "/characters/x/boons"
    )
    [notice] = waiting(session)
    assert (notice.topic, notice.content) == ("boons", None)
    # Sent by the worker, not with the event.
    assert fake.sent == []
    assert discord_dms.send_due(session) == 1
    assert fake.opened == ["4242"]
    base = get_settings().public_url.rstrip("/")
    assert fake.sent == [f"Your boon was accepted.\n<{base}/characters/x/boons>"]
    assert waiting(session) == []

    # Turned off, nothing more comes, and what waited is dropped.
    notifications.notify(session, [user.id], "boon.accepted", "Another.", "/characters")
    ok(person.client.put("/notification-settings/discord", json={"on": False}))
    assert waiting(session) == []


def test_staff_work_is_a_line_and_a_link(
    client_for: Callable[[], TestClient], session: Session, fake: FakeDiscord
) -> None:
    person = sign_up(client_for, "dm-staff")
    link(session, person)
    turn_on(person)
    refused = person.client.put(
        "/notification-settings/discord-content", json={"topic": "letter_requests", "on": True}
    )
    assert refused.status_code == 422
    assert "a line and a link" in refused.json()["detail"]


def test_a_letter_comes_with_its_words_for_those_who_chose_that(
    client_for: Callable[[], TestClient], session: Session, fake: FakeDiscord
) -> None:
    post = Post(client_for, session)
    post.turn_on()
    link(session, post.bram, "5150")
    turn_on(post.bram, "letters", content=("letters",))
    post.wrote(subject="A favour", body="Meet me at the docks.")

    [notice] = waiting(session)
    assert notice.summary == "A letter arrived for Marcus Vale from Agnes Wren."
    assert discord_dms.send_due(session) == 1
    [message] = fake.sent
    assert "A letter arrived for Marcus Vale from Agnes Wren." in message
    assert "**From:** Agnes Wren\n**Subject:** A favour\n\nMeet me at the docks." in message


def test_a_long_letter_is_split_and_cut_with_a_link_to_the_rest(
    client_for: Callable[[], TestClient], session: Session, fake: FakeDiscord
) -> None:
    post = Post(client_for, session)
    post.turn_on()
    link(session, post.bram)
    turn_on(post.bram, "letters", content=("letters",))
    paragraphs = "\n\n".join(f"Paragraph {n}. " + "word " * 300 for n in range(10))
    post.wrote(subject="Everything", body=paragraphs)

    assert discord_dms.send_due(session) == 1
    assert len(fake.sent) == discord_dms.MOST_MESSAGES
    assert all(len(m) <= discord.LIMIT for m in fake.sent)
    assert fake.sent[-1].endswith(">")
    assert "Read the rest in Horatio: <" in fake.sent[-1]
    assert "Paragraph 9." not in "".join(fake.sent)


def test_the_guard_never_more_than_horatio_shows(
    client_for: Callable[[], TestClient], session: Session, fake: FakeDiscord
) -> None:
    """An alias's recipient never learns who wrote it; a letter in a language their
    character doesn't know comes without its words."""
    post = Post(client_for, session)
    post.turn_on(aliases=True, languages=True)
    alias(post, post.agnes, "Lady Ashcombe")
    speaks(post, post.agnes, "Arabic")
    link(session, post.bram)
    turn_on(post.bram, "letters", content=("letters",))

    post.wrote(signature="alias", alias="Lady Ashcombe", subject="A warning", body="Run.")
    post.wrote(signature="unsigned", subject="Unsigned", body="Who am I?")
    post.wrote(language="Arabic", subject="Secrets", body="The ledger.")
    assert discord_dms.send_due(session) == 3
    under_alias, unsigned, in_arabic = fake.sent
    for said in (under_alias, unsigned):
        assert "Agnes" not in said, said
        assert post.agnes not in said, said
    assert "**From:** Lady Ashcombe" in under_alias
    assert "**From:** Unsigned" in unsigned
    # Signed by Agnes, so her name shows, but never its words.
    assert "**From:** Agnes Wren" in in_arabic
    assert "Secrets" not in in_arabic and "The ledger." not in in_arabic
    assert "A letter in Arabic, which can't be read." in in_arabic


def test_downtime_results_and_the_troupes_own_channel(
    client_for: Callable[[], TestClient], session: Session, fake: FakeDiscord
) -> None:
    scene = Scene(Troupe(client_for, session))
    feed = scene.response_for("Feed at the docks")["id"]
    scene.troupe.assistant.client.put(f"/responses/{feed}", json={"body": "You feed well."})
    scene.troupe.assistant.client.post(f"/cycles/{scene.cycle['id']}/close")
    player = scene.troupe.player
    link(session, player)
    turn_on(player, "downtime", content=("downtime",))

    deliver(scene)
    [notice] = waiting(session)
    assert notice.content is not None and "You feed well." in notice.content
    session.delete(notice)
    session.flush()

    # The troupe's Discord posts results to Agnes's own channel: no message as well.
    session.add(
        TroupeConnector(
            troupe_id=uuid.UUID(scene.troupe.id),
            kind="discord",
            enabled=True,
            settings={"guild_id": "1", "channels": {scene.agnes: "777"}},
        )
    )
    session.flush()
    user = user_of(session, player)
    notifications.notify(
        session,
        [user.id],
        "downtime.delivered",
        "Results.",
        "/x",
        troupe_id=uuid.UUID(scene.troupe.id),
        character_id=uuid.UUID(scene.agnes),
        content=lambda _person: "All of it.",
        channel_post=True,
    )
    assert waiting(session) == []
    # With that channel turned off by its player, the message comes after all.
    ok(
        player.client.put(
            "/notification-settings/own-channel", json={"character_id": scene.agnes, "on": False}
        )
    )
    session.refresh(user)
    notifications.notify(
        session,
        [user.id],
        "downtime.delivered",
        "Results.",
        "/x",
        troupe_id=uuid.UUID(scene.troupe.id),
        character_id=uuid.UUID(scene.agnes),
        content=lambda _person: "All of it.",
        channel_post=True,
    )
    [notice] = waiting(session)
    assert notice.content == "All of it."


def test_discord_refusing_is_told_once_until_one_goes(
    client_for: Callable[[], TestClient], session: Session, fake: FakeDiscord
) -> None:
    person = sign_up(client_for, "dm-refused")
    link(session, person)
    turn_on(person, "boons")
    user = user_of(session, person)
    fake.refuse = (403, discord_dms.CANNOT_MESSAGE)
    for n in range(2):
        notifications.notify(session, [user.id], "boon.accepted", f"Boon {n}.", "/x")
        notifications.notify(session, [user.id], "boon.traded", f"Traded {n}.", "/x")
        discord_dms.send_due(session)
        assert waiting(session) == []
    bell = [
        n["summary"]
        for n in person.client.get("/notifications").json()["items"]
        if n["kind"] == "discord.dm_refused"
    ]
    assert len(bell) == 1
    assert "allow direct messages from that server's members" in bell[0]
    shown = ok(person.client.get("/notification-settings"))
    assert shown["discord"]["refused"] is not None

    fake.refuse = None
    notifications.notify(session, [user.id], "boon.accepted", "At last.", "/x")
    assert discord_dms.send_due(session) == 1
    session.refresh(user)
    assert user.discord_refused is None


def test_a_busy_discord_is_tried_again_then_given_up(
    client_for: Callable[[], TestClient], session: Session, fake: FakeDiscord
) -> None:
    person = sign_up(client_for, "dm-busy")
    link(session, person)
    turn_on(person, "boons")
    user = user_of(session, person)
    fake.refuse = (503, 0)
    notifications.notify(session, [user.id], "boon.accepted", "Busy.", "/x")
    at = delivery.now()
    for attempt in range(1, discord_dms.MAX_ATTEMPTS):
        assert discord_dms.send_due(session, at) == 1
        [notice] = waiting(session)
        assert notice.attempts == attempt
        at = notice.due_at
    assert discord_dms.send_due(session, at) == 1
    assert waiting(session) == []
    # Not a refusal: nothing in the bell.
    kinds = [n["kind"] for n in person.client.get("/notifications").json()["items"]]
    assert "discord.dm_refused" not in kinds


def test_quiet_hours_hold_messages_until_they_end(
    client_for: Callable[[], TestClient],
    session: Session,
    fake: FakeDiscord,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(delivery, "now", lambda: NIGHT)
    person = sign_up(client_for, "dm-quiet")
    link(session, person)
    turn_on(person, "boons", "play")
    quiet(person)
    user = user_of(session, person)
    notifications.notify(session, [user.id], "boon.accepted", "Waits.", "/x")
    # What matters at a game comes through quiet hours.
    notifications.notify(session, [user.id], "play.used_on_you", "At once.", "/x")
    assert discord_dms.send_due(session, NIGHT) == 1
    assert fake.sent[0].startswith("At once.")
    assert discord_dms.send_due(session, NIGHT + timedelta(hours=2)) == 0
    assert discord_dms.send_due(session, MORNING) == 1
    assert fake.sent[1].startswith("Waits.")
