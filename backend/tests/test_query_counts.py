"""How many statements the busiest pages send the database (#1429): a page that reads
once per character can't creep back in. Each request here has a session of its own,
as it does in production (horatio.db.get_session), where the tests otherwise share
one; and each is counted the second time it is asked, once the process keeps the
rules (horatio.rules.store.kept_rules). The limits leave a little room above what
each sends now."""

import uuid
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Connection, event
from sqlalchemy.orm import Session

from horatio import request_cache
from horatio.app import app
from horatio.db import get_session, keep_loaded
from horatio.models import Character
from tests.api_helpers import Person, Troupe
from tests.test_api_free_changes import accepted

# The test's own transaction, around each request's.
SAVEPOINTS = ("SAVEPOINT", "RELEASE SAVEPOINT", "ROLLBACK TO SAVEPOINT")


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture
def statements(client_for: Callable[[], TestClient], connection: Connection) -> Iterator[list[str]]:
    """The statements sent, each request in a session of its own."""
    sent: list[str] = []

    def keep(*args: Any) -> None:
        if not args[2].startswith(SAVEPOINTS):
            sent.append(args[2])

    def one_per_request() -> Iterator[Session]:
        with Session(
            bind=connection, join_transaction_mode="create_savepoint", expire_on_commit=False
        ) as db:
            keep_loaded(db)
            yield db

    app.dependency_overrides[get_session] = one_per_request
    event.listen(connection, "before_cursor_execute", keep)
    yield sent
    event.remove(connection, "before_cursor_execute", keep)


def counted(statements: list[str], person: Person, url: str, body: Any = None) -> int:
    def ask() -> None:
        response = person.client.get(url) if body is None else person.client.post(url, json=body)
        assert response.status_code == 200, response.text

    ask()
    statements.clear()
    ask()
    return len(statements)


def test_the_busiest_pages_send_a_bounded_number_of_statements(
    troupe: Troupe, statements: list[str]
) -> None:
    character_id = accepted(troupe)
    player, lead = troupe.player, troupe.lead
    for person, url, most in (
        (player, "/auth/me", 4),
        (player, "/notifications", 10),
        (player, "/characters", 14),
        (player, f"/characters/{character_id}", 11),
        (player, f"/characters/{character_id}/sheet", 25),
        (player, f"/characters/{character_id}/play", 32),
        (player, f"/characters/{character_id}/play/reference", 30),
        (lead, f"/troupes/{troupe.id}", 13),
        (lead, f"/troupes/{troupe.id}/characters", 24),
        (lead, f"/troupes/{troupe.id}/play", 39),
    ):
        assert counted(statements, person, url) <= most, url


def test_a_cart_change_sends_a_bounded_number_of_statements(
    troupe: Troupe, statements: list[str]
) -> None:
    character_id = accepted(troupe)
    dodge = {"kind": "set", "category": "skills", "name": "Dodge", "rating": 1}
    cart = f"/characters/{character_id}/cart"
    assert counted(statements, troupe.player, cart, {"dry_run": True, "changes": [dodge]}) <= 47


def test_the_roster_and_play_tab_send_as_many_for_four_characters_as_for_one(
    troupe: Troupe, statements: list[str]
) -> None:
    accepted(troupe, "Agnes")
    pages = (f"/troupes/{troupe.id}/characters", f"/troupes/{troupe.id}/play")
    one = [counted(statements, troupe.lead, url) for url in pages]
    for name in ("Bea", "Cora", "Dot"):
        accepted(troupe, name)
    assert [counted(statements, troupe.lead, url) for url in pages] == one


def test_the_characters_list_sends_as_many_for_four_just_renamed_as_for_one(
    troupe: Troupe, session: Session, statements: list[str]
) -> None:
    def just_renamed(name: str) -> None:
        character = session.get_one(Character, uuid.UUID(accepted(troupe, name)))
        character.renamed_at = datetime.now(UTC)
        session.flush()

    just_renamed("Agnes")
    one = counted(statements, troupe.player, "/characters")
    for name in ("Bea", "Cora", "Dot"):
        just_renamed(name)
    assert counted(statements, troupe.player, "/characters") == one
    listed = troupe.player.client.get("/characters").json()
    assert [c["name"] for c in listed] == ["Agnes", "Bea", "Cora", "Dot"]
    assert all(c["next_rename_on"] for c in listed)


def test_a_kept_read_is_read_again_after_the_session_writes(
    troupe: Troupe, session: Session
) -> None:
    reads: list[int] = []

    def read() -> int:
        reads.append(1)
        return len(reads)

    assert request_cache.remembered(session, "key", read) == 1
    assert request_cache.remembered(session, "key", read) == 1
    session.get_one(Character, accepted(troupe)).name = "Agatha"
    # Not yet flushed: read again, as the read would see it.
    assert request_cache.remembered(session, "key", read) == 2
    session.flush()
    assert request_cache.remembered(session, "key", read) == 3
    assert request_cache.remembered(session, "key", read) == 3
    session.rollback()
    assert request_cache.remembered(session, "key", read) == 4


def test_reading_ahead_reads_every_character_at_the_first(session: Session) -> None:
    asked: list[list[str]] = []

    def read(ids: Any) -> dict[str, str]:
        asked.append(list(ids))
        return {i: i.upper() for i in ids if i != "c"}

    with request_cache.ahead(session, ["a", "b", "c"]):
        assert request_cache.per_character(session, "letters", "b", read, "") == "B"
        assert request_cache.per_character(session, "letters", "a", read, "") == "A"
        assert request_cache.per_character(session, "letters", "c", read, "") == ""
    assert asked == [["b", "a", "c"]]
    assert request_cache.per_character(session, "letters", "d", read, "") == "D"
    assert asked[-1] == ["d"]
