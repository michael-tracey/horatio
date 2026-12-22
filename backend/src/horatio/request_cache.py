"""What one request reads more than once, read once (#1429).

A value read through `remembered` is kept on the session until the session next
writes: a flush, a commit, a rollback, or a statement that changes anything drops
everything kept, so nothing kept can go stale under a change the request makes.
Nothing is kept between requests: each has a session of its own.

`per_character` reads one character's rows, and with `ahead` it reads them for
every character a page is about to show at once (the troupe's Play tab, its
badges), rather than once per character. `read_ahead` does so only there."""

from collections.abc import Callable, Collection, Hashable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from typing import Any, cast

from sqlalchemy import event
from sqlalchemy.orm import ORMExecuteState, Session

KEPT = "horatio.request_cache"
AHEAD = "horatio.request_cache.ahead"


def kept(db: Session) -> dict[Hashable, Any]:
    return db.info.setdefault(KEPT, {})


def changing(db: Session) -> bool:
    """Whether the session has changes not yet flushed, which the next read flushes."""
    return bool(db.new or db.dirty or db.deleted)


def remembered[T](db: Session, key: Hashable, read: Callable[[], T]) -> T:
    """`read()`, kept until the session next writes. Keep only what nothing changes
    in place: a tuple, not a list a caller may add to."""
    found = db.info.get(KEPT)
    if found is not None and key in found and not changing(db):
        return cast(T, found[key])
    value = read()
    # Kept after reading: the read may have flushed, which empties what was kept.
    kept(db)[key] = value
    return value


def per_character[T, I: Hashable](
    db: Session,
    name: str,
    character_id: I,
    read: Callable[[Sequence[I]], Mapping[I, T]],
    empty: T,
) -> T:
    """One character's `name`, by `read(ids)`, which gives each id's (`empty` if it
    leaves one out). Inside `ahead`, read for every character it names at once."""
    key = (name, character_id)
    found = db.info.get(KEPT)
    if found is not None and key in found and not changing(db):
        return cast(T, found[key])
    others = [i for i in db.info.get(AHEAD, ()) if i != character_id]
    if found is not None and not changing(db):
        others = [i for i in others if (name, i) not in found]
    ids = [character_id, *others]
    values = read(ids)
    # Kept after reading: the read may have flushed, which empties what was kept.
    store = kept(db)
    for i in ids:
        store[(name, i)] = values.get(i, empty)
    return values.get(character_id, empty)


def read_ahead[T, I: Hashable](
    db: Session,
    name: str,
    character_id: I,
    read: Callable[[Sequence[I]], Mapping[I, T]],
    empty: T,
) -> T:
    """As `per_character` inside `ahead`; outside it, read afresh each time, for what a
    change reads again once it holds a lock (horatio.sheets.lock_character)."""
    if AHEAD not in db.info:
        return read([character_id]).get(character_id, empty)
    return per_character(db, name, character_id, read, empty)


@contextmanager
def ahead(db: Session, character_ids: Collection[Hashable]) -> Iterator[None]:
    """Read per character for all of `character_ids` at the first character's read."""
    before = db.info.get(AHEAD)
    db.info[AHEAD] = tuple(dict.fromkeys(character_ids))
    try:
        yield
    finally:
        if before is None:
            db.info.pop(AHEAD, None)
        else:
            db.info[AHEAD] = before


@event.listens_for(Session, "after_flush")
@event.listens_for(Session, "after_soft_rollback")
@event.listens_for(Session, "after_commit")
def forget(session: Session, *_: object) -> None:
    session.info.pop(KEPT, None)


@event.listens_for(Session, "do_orm_execute")
def forget_on_write(state: ORMExecuteState) -> None:
    if not state.is_select:
        forget(state.session)
