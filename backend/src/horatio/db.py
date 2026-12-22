import asyncio
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from functools import lru_cache
from typing import Annotated

from fastapi import Depends
from sqlalchemy import Engine, create_engine, event
from sqlalchemy.orm import Session, sessionmaker

from horatio.config import get_settings

# How many requests have a session at once; the rest wait their turn, before they take a
# thread or a connection. A request keeps its connection until it is answered, so there
# is always one for every request let in, whatever the number of threads.
REQUESTS_AT_ONCE = 15
# Connections left for the work outside requests: the worker (horatio.delivery), fetches
# and imports, some of which hold two. Postgres itself allows 100, which the backup, a
# deploy's migration and a second process share.
CONNECTIONS_TO_SPARE = 10
# Of all those, how many stay open while nobody needs them.
CONNECTIONS_KEPT = 5


@lru_cache
def get_engine() -> Engine:
    return create_engine(
        get_settings().database_url,
        pool_size=CONNECTIONS_KEPT,
        max_overflow=REQUESTS_AT_ONCE + CONNECTIONS_TO_SPARE - CONNECTIONS_KEPT,
    )


@lru_cache
def get_sessionmaker() -> sessionmaker[Session]:
    return sessionmaker(bind=get_engine(), expire_on_commit=False)


turns = asyncio.Semaphore(REQUESTS_AT_ONCE)


class Turn:
    """A request's turn, which it can give up early to wait for something slow, such as
    a bucket (horatio.location_pictures), so the others needn't wait with it. Give back
    the session's connection first (`commit`): a turn is what promises there is one."""

    def __init__(self) -> None:
        self.held = False

    async def take(self) -> None:
        if not self.held:
            await turns.acquire()
            self.held = True

    def give_up(self) -> None:
        if self.held:
            self.held = False
            turns.release()

    @asynccontextmanager
    async def set_aside(self) -> AsyncIterator[None]:
        """Without the turn for a while, then waiting for another."""
        self.give_up()
        try:
            yield
        finally:
            await self.take()


async def turn() -> AsyncIterator[Turn]:
    """FastAPI dependency: wait to be one of the REQUESTS_AT_ONCE, first come first
    served. Async, so waiting takes no thread."""
    mine = Turn()
    await mine.take()
    try:
        yield mine
    finally:
        mine.give_up()


def get_session(_turn: Annotated[Turn, Depends(turn)]) -> Iterator[Session]:
    """FastAPI dependency: one session per request, once it is the request's turn. The
    turn is given up after the session is closed."""
    with get_sessionmaker()() as session:
        keep_loaded(session)
        yield session


HELD = "horatio.held"


def keep_loaded(session: Session) -> None:
    """Hold on to every object the session loads for as long as it lasts (#1429).
    The session's identity map holds them weakly, so one nothing else held was
    dropped, and the next `get` of it read it again: a request read its troupe up to
    six times. SQLAlchemy's recipe, "Session Referencing Behavior"; for a request's
    session only, as a long job's would grow with all it ever read."""
    session.info.setdefault(HELD, {})


@event.listens_for(Session, "pending_to_persistent")
@event.listens_for(Session, "deleted_to_persistent")
@event.listens_for(Session, "detached_to_persistent")
@event.listens_for(Session, "loaded_as_persistent")
def hold(session: Session, instance: object) -> None:
    held = session.info.get(HELD)
    if held is not None:
        held[id(instance)] = instance


@event.listens_for(Session, "persistent_to_detached")
@event.listens_for(Session, "persistent_to_deleted")
@event.listens_for(Session, "persistent_to_transient")
def let_go(session: Session, instance: object) -> None:
    held = session.info.get(HELD)
    if held is not None:
        held.pop(id(instance), None)
