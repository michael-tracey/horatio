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
from sqlalchemy import Connection, event, select
from sqlalchemy.orm import Session

from horatio import boon_audits, quest_actions, request_cache
from horatio.app import app
from horatio.db import get_session, keep_loaded
from horatio.models import BoonAudit, Character, RetainerGrowth, Submission, User
from horatio.models import Troupe as TroupeRow
from tests.api_helpers import Person, Troupe, sign_up
from tests.test_api_boon_audits import Audits
from tests.test_api_downtimes import member_character, new_cycle, open_cycle
from tests.test_api_free_changes import accepted
from tests.test_api_quest_actions import downtime, ok, quest_question, quests_on, sent_quest
from tests.test_api_retainers import give_retainers, make_npc
from tests.test_retainer_upkeep import close, save, set_rules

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


@pytest.mark.parametrize("linked", [False, True])
def test_closing_a_cycle_reads_as_much_for_four_retainers_as_for_one(
    troupe: Troupe, statements: list[str], session: Session, linked: bool
) -> None:
    """Growth (#1565): what it writes is a line for each Retainer; what it reads is not.
    The first close makes the Retainers' rows, unless linking them to NPCs did."""
    set_rules(troupe, growth=4)
    reads: list[list[int]] = []
    for name, retainers in (("Agnes", 1), ("Bea", 4)):
        character_id = accepted(troupe, name)
        names = [f"{name}'s {n}" for n in range(retainers)]
        for each in names:
            give_retainers(troupe, character_id, 1, each)
        if linked:
            npcs = {each: {"npc_id": make_npc(troupe, f"{each} NPC")} for each in names}
            save(troupe.storyteller, character_id, **npcs)
        # The first gives the month's growth; the second finds it given.
        found: list[int] = []
        for _ in range(2):
            cycle = open_cycle(troupe, new_cycle(troupe))
            statements.clear()
            close(troupe, cycle)
            found.append(sum(s.startswith("SELECT") for s in statements))
        reads.append(found)
        assert len(session.scalars(select(RetainerGrowth)).all()) == (1 if retainers == 1 else 5)
        retired = troupe.player.client.post(
            f"/characters/{character_id}/retire",
            json={"reason": "off_field", "note": "", "listed": False},
        )
        assert retired.status_code == 200, retired.text
    assert reads[0] == reads[1]


@pytest.mark.parametrize("chosen", [1, 3])
def test_quest_actions_are_checked_and_joined_with_as_many_reads_for_three_as_for_one(
    troupe: Troupe, statements: list[str], connection: Connection, chosen: int
) -> None:
    """The quests a character may choose are read once for a save, and once they are
    joined, submitting again reads them all in one (#1565)."""
    quests_on(troupe)
    agnes = member_character(troupe, troupe.player, "Agnes")
    bram = member_character(troupe, sign_up(troupe.client_for, "second"), "Bram")
    open_cycle(troupe, new_cycle(troupe))
    quests = [sent_quest(troupe, bram, name=f"Quest {n}") for n in range(chosen)]
    for quest_id in quests:
        ok(
            troupe.storyteller.client.post(
                f"/quests/{quest_id}/members", json={"character_ids": [agnes], "joined": False}
            )
        )
    question = quest_question(downtime(troupe.player, agnes))
    answers = [
        {"question_id": question, "slot": n, "body": "", "structured": {"quest_id": quest_id}}
        for n, quest_id in enumerate(quests, 1)
    ]
    url = f"/characters/{agnes}/downtime"
    statements.clear()
    ok(troupe.player.client.put(f"{url}/answers", json={"answers": answers}))
    # Once to check them all, and once for the form sent back.
    assert sum("FROM quests JOIN troupes" in " ".join(s.split()) for s in statements) == 2
    ok(troupe.player.client.post(f"{url}/submit"))
    for quest_id in quests:
        assert ok(troupe.player.client.get(f"/characters/{agnes}/quests/{quest_id}"))["role"] == (
            "joined"
        )

    with Session(bind=connection, join_transaction_mode="create_savepoint") as db:
        submission = db.scalars(select(Submission)).one()
        character = db.scalars(select(Character).where(Character.name == "Agnes")).one()
        player = db.get_one(User, character.player_id)
        statements.clear()
        quest_actions.join_chosen(db, player, character, submission)
        assert len(statements) == 1


def test_the_audits_a_character_was_given_are_read_in_one_whatever_troupes_made_them(
    client_for: Callable[[], TestClient], session: Session, statements: list[str]
) -> None:
    court = Audits(Troupe(client_for, session))
    ok(court.make(court.bram, given_to=court.agnes), 201)
    first = session.scalars(select(BoonAudit)).one()
    agnes_id = first.given_to_id
    lead_id = session.get_one(TroupeRow, first.troupe_id).lead_user_id
    for name, on in (("Elsewhere", True), ("Further off", True), ("No ledger", False)):
        other = TroupeRow(name=name, lead_user_id=lead_id, boons=on)
        session.add(other)
        session.flush()
        session.add(BoonAudit(troupe_id=other.id, given_to_id=agnes_id, made_by=lead_id))
    session.commit()
    session.expunge_all()
    agnes = session.get_one(Character, agnes_id)
    statements.clear()
    # The troupe with its ledger off is left out.
    assert len(boon_audits.given_to(session, agnes)) == 3
    assert len(statements) == 1
