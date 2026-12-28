"""One at a time, for what waits on another service without a database lock
(horatio.db.waiting): two at once could save a cycle twice, or leave Discord with one
edit of a message and Horatio with the other. Kept in memory, as one process serves every
request."""

import threading
from collections.abc import Hashable, Iterator
from contextlib import contextmanager


class Busy(Exception):
    """Someone is doing it now."""


_lock = threading.Lock()
_doing: set[Hashable] = set()


@contextmanager
def alone(*key: Hashable) -> Iterator[None]:
    """Do this while nobody else does the same, by `key`; raises Busy, without waiting,
    if someone is."""
    with _lock:
        if key in _doing:
            raise Busy
        _doing.add(key)
    try:
        yield
    finally:
        with _lock:
            _doing.discard(key)
