import asyncio
import threading
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import asynccontextmanager, contextmanager
from functools import lru_cache
from typing import Annotated

from anyio import from_thread
from fastapi import Depends
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import Engine, create_engine, event
from sqlalchemy.orm import Session, sessionmaker

from horatio.config import get_settings

# How many requests have a session at once; the rest wait their turn, before they take a
# thread or a connection. A request keeps its connection until it is answered, or while
# it waits on another service (`waiting`), so there is always one for every request let
# in, whatever the number of threads.
REQUESTS_AT_ONCE = 15
# Connections left for the work outside requests: the worker (horatio.delivery), fetches
# and imports, some of which hold two. Postgres itself allows 100, which the backup, a
# deploy's migration and a second process share.
CONNECTIONS_TO_SPARE = 10
# How many requests wait on another service without a turn at once. Each still holds one of
# the 40 threads requests run in, and there must be some left for those with a turn, or
# neither would ever finish. Any more wait keeping their turns, but not their connections.
WAITING_AT_ONCE = 20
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


# On a session that `waiting` may commit and give back the connection of: its request's
# turn, or None for one outside a request.
WAITS = "horatio.waits"
_apart = threading.BoundedSemaphore(WAITING_AT_ONCE)


def may_wait(session: Session, turn: Turn | None = None) -> None:
    """Let `waiting` commit this session: a request's, or one made only to do something
    slow after it. Not the worker's, whose locks last as long as its transactions."""
    session.info[WAITS] = turn


@contextmanager
def waiting(session: Session) -> Iterator[None]:
    """While a request waits on another service (Discord, mail, a bucket): its connection
    and its turn go to others, and it waits for another turn after. For code run in a
    thread, as a plain `def` route is; an async one uses `Turn.set_aside`.

    It commits first, so what is done by then must be able to stand if the wait fails, and
    every lock is let go. Everything loaded is read again after it: check again whatever
    may have changed, such as who may do this. Use nothing of the session inside it but
    what is already loaded. For a session not marked by `may_wait` it does nothing."""
    if WAITS not in session.info:
        yield
        return
    session.commit()
    mine: Turn | None = session.info[WAITS]
    apart = mine is not None and mine.held and _apart.acquire(blocking=False)
    try:
        if apart and mine is not None:
            from_thread.run_sync(mine.give_up)
        yield
    finally:
        try:
            if apart and mine is not None:
                from_thread.run(mine.take)
        finally:
            if apart:
                _apart.release()
        session.expire_all()


async def turn() -> AsyncIterator[Turn]:
    """FastAPI dependency: wait to be one of the REQUESTS_AT_ONCE, first come first
    served. Async, so waiting takes no thread."""
    mine = Turn()
    await mine.take()
    try:
        yield mine
    finally:
        mine.give_up()


def get_session(mine: Annotated[Turn, Depends(turn)]) -> Iterator[Session]:
    """FastAPI dependency: one session per request, once it is the request's turn. The
    turn is given up after the session is closed."""
    with get_sessionmaker()() as session:
        keep_loaded(session)
        may_wait(session, mine)
        yield session


async def answered(session: Annotated[Session, Depends(get_session)]) -> AsyncIterator[None]:
    """FastAPI dependency, for the end of the route's function: give the connection and
    the turn back once the answer is made, rather than once it is sent. Sending it can
    mean reading a file from a bucket, or an email after it."""
    try:
        yield
    finally:
        mine = session.info.get(WAITS)
        if mine is not None:
            await run_in_threadpool(session.close)
            mine.give_up()


AFTER_COMMIT = "horatio.after_commit"


def after_commit(session: Session, work: Callable[[], None]) -> None:
    """Do this once the session's changes are committed, and never if they aren't. It may
    not use the session."""
    session.info.setdefault(AFTER_COMMIT, []).append(work)


@event.listens_for(Session, "after_commit")
def do_after_commit(session: Session) -> None:
    # A savepoint's commit saves nothing yet.
    if not session.in_nested_transaction():
        for work in session.info.pop(AFTER_COMMIT, []):
            work()


@event.listens_for(Session, "after_rollback")
def drop_after_commit(session: Session) -> None:
    if not session.in_nested_transaction():
        session.info.pop(AFTER_COMMIT, None)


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
