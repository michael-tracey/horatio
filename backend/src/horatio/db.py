from collections.abc import Iterator
from functools import lru_cache

from sqlalchemy import Engine, create_engine, event
from sqlalchemy.orm import Session, sessionmaker

from horatio.config import get_settings


@lru_cache
def get_engine() -> Engine:
    return create_engine(get_settings().database_url)


@lru_cache
def get_sessionmaker() -> sessionmaker[Session]:
    return sessionmaker(bind=get_engine(), expire_on_commit=False)


def get_session() -> Iterator[Session]:
    """FastAPI dependency: one session per request."""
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
