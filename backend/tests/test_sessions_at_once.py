"""Many requests at once (horatio.db): each waits its turn for a session, so none is
refused for want of a database connection; and those waiting on a slow service, such as
Discord, keep neither from the others."""

import asyncio
import threading
import time
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import asynccontextmanager
from typing import Annotated

import httpx
import pytest
from fastapi import BackgroundTasks, Depends, FastAPI
from fastapi.responses import StreamingResponse
from sqlalchemy import Engine, text
from sqlalchemy.orm import Session

from horatio import db
from horatio.app import app
from horatio.auth import two_step
from horatio.auth.deps import optional_user
from horatio.config import get_settings
from horatio.connectors import discord
from horatio.models import User

# Enough that most wait their turn.
MANY = 200


@pytest.fixture
def own_sessions(
    engine: Engine, database_url: str, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Engine]:
    """The app's own engine and sessions, as in production, on the tests' database;
    but a request that can't have a connection fails in a second, not in 30."""
    monkeypatch.setattr(get_settings(), "database_url", database_url)
    monkeypatch.setattr(app, "dependency_overrides", {})
    # A semaphore belongs to the loop it was first waited on in: each test runs its own.
    monkeypatch.setattr(db, "turns", asyncio.Semaphore(db.REQUESTS_AT_ONCE))
    db.get_engine.cache_clear()
    db.get_sessionmaker.cache_clear()
    own = db.get_engine()
    monkeypatch.setattr(own.pool, "_timeout", 1)
    yield own
    own.dispose()
    db.get_engine.cache_clear()
    db.get_sessionmaker.cache_clear()


def test_requests_wait_their_turn_and_leave_connections_to_spare(own_sessions: Engine) -> None:
    held: list[int] = []

    async def all_at_once() -> list[int]:
        # Each looks the sign-in up in the database, in several dependencies.
        cookies = {get_settings().session_cookie_name: "nobody's"}
        transport = httpx.ASGITransport(app, raise_app_exceptions=False)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://test", cookies=cookies
        ) as client:

            async def ask() -> int:
                answer = await client.get("/api/auth/me")
                held.append(own_sessions.pool.checkedout())  # pyright: ignore[reportAttributeAccessIssue]
                return answer.status_code

            return await asyncio.gather(*(ask() for _ in range(MANY)))

    assert set(asyncio.run(all_at_once())) == {401}
    assert max(held) <= db.REQUESTS_AT_ONCE


@asynccontextmanager
async def asking(of: FastAPI = app) -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(of, raise_app_exceptions=False)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://test", headers={"X-Horatio": "1"}
    ) as client:
        yield client


async def until(true: Callable[[], bool]) -> None:
    async with asyncio.timeout(10):
        while not true():
            await asyncio.sleep(0.01)


class SlowDiscord:
    """A Discord that answers nobody until it is told to."""

    def __init__(self) -> None:
        self.answers = threading.Event()
        self.asked = 0
        self.lock = threading.Lock()

    def whoami(self) -> discord.Bot:
        with self.lock:
            self.asked += 1
        assert self.answers.wait(20)
        return discord.Bot(id="1", name="Horatio", servers=1, more=False)


@pytest.fixture
def slow_discord(own_sessions: Engine, monkeypatch: pytest.MonkeyPatch) -> Iterator[SlowDiscord]:
    """Asked by the custodian's check of the bot, for a custodian found with a query."""
    slow = SlowDiscord()

    def custodian(session: Annotated[Session, Depends(db.get_session)]) -> User:
        session.execute(text("SELECT 1"))
        return User(display_name="Custodian", is_custodian=True)

    monkeypatch.setattr(get_settings(), "discord_bot_token", "test-token")
    monkeypatch.setattr(discord, "whoami", slow.whoami)
    app.dependency_overrides[optional_user] = custodian
    app.dependency_overrides[two_step.two_step_first] = lambda: None
    yield slow
    slow.answers.set()


def checked_out(engine: Engine) -> int:
    return engine.pool.checkedout()  # pyright: ignore[reportAttributeAccessIssue]


def test_a_slow_service_keeps_no_connection_or_turn_from_the_rest(
    own_sessions: Engine, slow_discord: SlowDiscord
) -> None:
    # More than have a turn at once, so without giving theirs up nobody else would.
    waiting = db.WAITING_AT_ONCE

    async def run() -> tuple[list[int], list[int]]:
        async with asking() as client:

            async def check() -> int:
                return (await client.post("/api/site/discord/check")).status_code

            slow = [asyncio.create_task(check()) for _ in range(waiting)]
            await until(lambda: slow_discord.asked == waiting)
            assert checked_out(own_sessions) == 0
            assert not db.turns.locked()
            async with asyncio.timeout(10):
                others = await asyncio.gather(
                    *(client.get("/api/site/discord") for _ in range(MANY // 4))
                )
            assert not any(task.done() for task in slow)
            slow_discord.answers.set()
            return await asyncio.gather(*slow), [o.status_code for o in others]

    slow, others = asyncio.run(run())
    assert waiting > db.REQUESTS_AT_ONCE
    assert set(slow) == {200}
    assert set(others) == {200}


def test_more_waiting_than_there_are_threads_all_finish(
    own_sessions: Engine, slow_discord: SlowDiscord, monkeypatch: pytest.MonkeyPatch
) -> None:
    def whoami() -> discord.Bot:
        time.sleep(0.02)
        return discord.Bot(id="1", name="Horatio", servers=1, more=False)

    monkeypatch.setattr(discord, "whoami", whoami)

    async def run() -> list[int]:
        async with asking() as client, asyncio.timeout(30):
            found = await asyncio.gather(
                *(client.post("/api/site/discord/check") for _ in range(MANY))
            )
        return [f.status_code for f in found]

    assert set(asyncio.run(run())) == {200}


def test_health_answers_while_every_turn_is_taken(own_sessions: Engine) -> None:
    async def run() -> None:
        async with asking() as client:
            for _ in range(db.REQUESTS_AT_ONCE):
                await db.turns.acquire()
            other = asyncio.create_task(client.get("/api/auth/me"))
            async with asyncio.timeout(5):
                assert (await client.get("/api/health")).json() == {"status": "ok"}
            assert not other.done()
            for _ in range(db.REQUESTS_AT_ONCE):
                db.turns.release()
            assert (await other).status_code == 401

    asyncio.run(run())


def test_sending_an_answer_and_what_follows_it_keep_no_turn(own_sessions: Engine) -> None:
    """A file read from a bucket as it is sent, and an email after the answer."""
    small = FastAPI(dependencies=[Depends(db.answered, scope="function")])
    found: dict[str, tuple[int, int]] = {}

    def note(when: str) -> None:
        found[when] = (db.turns._value, checked_out(own_sessions))  # pyright: ignore[reportPrivateUsage]

    @small.get("/file")
    def file(
        session: Annotated[Session, Depends(db.get_session)], after: BackgroundTasks
    ) -> StreamingResponse:
        session.execute(text("SELECT 1"))
        note("in the route")
        after.add_task(note, "after the answer")

        def pieces() -> Iterator[bytes]:
            note("as it is sent")
            yield b"a file"

        return StreamingResponse(pieces())

    async def run() -> None:
        async with asking(small) as client:
            assert (await client.get("/file")).content == b"a file"

    asyncio.run(run())
    every = db.REQUESTS_AT_ONCE
    assert found["in the route"] == (every - 1, 1)
    assert found["as it is sent"] == (every, 0)
    assert found["after the answer"] == (every, 0)


def test_a_wait_commits_what_came_before_and_reads_afresh_after(own_sessions: Engine) -> None:
    with db.get_sessionmaker()() as session, own_sessions.connect() as other:
        user = User(email="slow@example.com", display_name="Before", handle="slow-waiter")
        db.may_wait(session)
        session.add(user)
        session.flush()
        try:
            with db.waiting(session):
                other.execute(
                    text("UPDATE users SET display_name = 'After' WHERE id = :id"), {"id": user.id}
                )
                other.commit()
            assert user.display_name == "After"
        finally:
            session.delete(user)
            session.commit()


def test_work_for_after_a_commit_waits_for_it_and_goes_with_a_rollback(engine: Engine) -> None:
    done: list[str] = []
    with Session(engine) as session:
        session.execute(text("SELECT 1"))
        db.after_commit(session, lambda: done.append("kept"))
        with session.begin_nested():
            session.execute(text("SELECT 1"))
        assert done == []
        session.commit()
        assert done == ["kept"]
        session.execute(text("SELECT 1"))
        db.after_commit(session, lambda: done.append("dropped"))
        session.rollback()
        session.execute(text("SELECT 1"))
        session.commit()
    assert done == ["kept"]
