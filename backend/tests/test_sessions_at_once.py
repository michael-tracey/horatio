"""Many requests at once (horatio.db): each waits its turn for a session, so none is
refused for want of a database connection."""

import asyncio
from collections.abc import Iterator

import httpx
import pytest
from sqlalchemy import Engine

from horatio import db
from horatio.app import app
from horatio.config import get_settings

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
