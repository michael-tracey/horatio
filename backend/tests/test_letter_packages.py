"""Packages (#1497): a letter with an item or a letter enclosed, where the troupe turns
them on. Sent as a downtime action (the default), staff accept or refuse it from its
response; otherwise the write-letter page encloses it. What it encloses moves only as
the letter is delivered, once, and never if it is refused, stopped or returned;
waylaying its courier, staff choose whether it is taken, and by whom."""

import threading
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from horatio import letter_packages, letters
from horatio.models import (
    AuditEvent,
    Character,
    DiscordNotice,
    EmailNotice,
    EquipmentEvent,
    EquipmentItem,
    Letter,
    LetterEnclosure,
    LetterRecipient,
    Notification,
    PushNotice,
    TroupeMembership,
    User,
)
from horatio.models import Troupe as TroupeRecord
from tests.api_helpers import Person, sign_up
from tests.test_api_downtimes import (
    member_character,
    my_downtime,
    new_cycle,
    open_cycle,
    question_id,
    save,
)
from tests.test_api_equipment_passing import discard, history, names
from tests.test_api_feeding import submit
from tests.test_api_troupe_equipment import DAGGER, given
from tests.test_letter_awards import Awarded
from tests.test_letter_forgery import BODY as FORGED_BODY
from tests.test_letter_forgery import LILY, Forged, examine
from tests.test_letter_secrets import SECRET, let_read, write_award, wrote_secret
from tests.test_letter_touches import retainer
from tests.test_letters import Post

LETTER = "Keep this safe for me until the spring."


class Packed(Post):
    """A troupe with letters, Agnes holding a Silver Dagger, and a cycle open."""

    def __init__(self, client_for: Callable[[], TestClient], session: Session) -> None:
        super().__init__(client_for, session)
        self.dagger = given(self.troupe, self.agnes, **DAGGER)
        self.cycle = open_cycle(self.troupe, new_cycle(self.troupe))

    def form(self) -> dict[str, Any]:
        response = my_downtime(self.troupe.player, self.agnes)
        assert response.status_code == 200, response.text
        return response.json()

    def ask(self, enclose: str | None = None, **more: Any) -> Any:
        """Agnes's downtime: one Send a package action, to Marcus, enclosing the dagger."""
        general = question_id(self.form(), "Downtime action")
        structured = {
            "keyword": "send_package",
            "package_to": self.marcus,
            "package_subject": "A gift",
            "enclose": enclose if enclose is not None else f"item:{self.dagger['id']}",
            **more,
        }
        answers = [{"question_id": general, "slot": 1, "body": LETTER, "structured": structured}]
        return save(self.troupe.player, self.agnes, answers)

    def asked(self, *args: Any, **kwargs: Any) -> None:
        response = self.ask(*args, **kwargs)
        assert response.status_code == 200, response.text
        submit(self.troupe.player, self.agnes)

    def response(self) -> dict[str, Any]:
        found = self.troupe.storyteller.client.get(f"/cycles/{self.cycle['id']}/responses")
        assert found.status_code == 200, found.text
        return next(r for r in found.json() if r["answer"] == LETTER)

    def decide(self, decision: str, person: Person | None = None) -> Any:
        return (person or self.troupe.storyteller).client.post(
            f"/responses/{self.response()['id']}/package", json={"decision": decision}
        )

    def accepted(self) -> dict[str, Any]:
        response = self.decide("accepted")
        assert response.status_code == 200, response.text
        return response.json()["package"]

    def read(self, letter_id: str, person: Person | None = None) -> Any:
        return (person or self.troupe.storyteller).client.get(f"/letters/{letter_id}")

    def held(self, person: Person | None = None, character: str | None = None) -> list[str]:
        """What the character can enclose now, by name."""
        [troupe] = self.mine(person, character)["troupes"]
        return [c["name"] for c in troupe["enclosable"] or []]


@pytest.fixture
def packed(client_for: Callable[[], TestClient], session: Session) -> Packed:
    return Packed(client_for, session)


def ledger(packed: Packed) -> dict[str, Any]:
    """A letter from Cora to Agnes, delivered."""
    letter = packed.wrote(packed.cass, packed.cora, to=[packed.agnes], subject="The ledger")
    if letter["state"] != "delivered":
        assert packed.act(letter, "deliver").status_code == 200
    return letter


def holder(packed: Packed) -> str:
    item = packed.session.get_one(EquipmentItem, uuid.UUID(packed.dagger["id"]))
    packed.session.refresh(item)
    return packed.session.get_one(Character, item.character_id).name


# --- the settings ----------------------------------------------------------------------------


def test_packages_are_off_until_turned_on_and_take_a_downtime_action_by_default(
    packed: Packed,
) -> None:
    packed.turn_on()
    between = packed.troupe.storyteller.client.get(
        f"/troupes/{packed.troupe.id}/between-characters"
    ).json()
    assert (between["letters"]["packages"], between["letters"]["package_downtime"]) == (
        False,
        True,
    )
    # Off: no Send a package action, and nothing to enclose on the write page.
    assert "send_package" not in {k["key"] for k in packed.form()["keywords"]}
    assert packed.form()["package"] is None
    assert packed.mine()["troupes"][0]["enclosable"] is None
    assert packed.ask().status_code == 422

    # On, as a downtime action: the form offers it, with whom and what; the write page doesn't.
    packed.turn_on(packages=True)
    form = packed.form()
    [keyword] = [k for k in form["keywords"] if k["key"] == "send_package"]
    assert (keyword["name"], keyword["fields"]) == ("Send a package", ["package"])
    assert [c["name"] for c in form["package"]["to"]] == ["Cora Lind", "Marcus Vale"]
    assert form["package"]["enclosable"] == [
        {"key": f"item:{packed.dagger['id']}", "kind": "item", "name": "Silver Dagger"}
    ]
    assert packed.mine()["troupes"][0]["enclosable"] is None
    assert packed.write(enclose=f"item:{packed.dagger['id']}").status_code == 422
    assert any(
        "Packages: each a downtime action." in m for m in packed.log() if "letters to open" in m
    )

    # Without a downtime action: the write page encloses, the form doesn't offer it.
    packed.turn_on(packages=True, package_downtime=False)
    assert "send_package" not in {k["key"] for k in packed.form()["keywords"]}
    assert packed.held() == ["Silver Dagger"]
    assert any("Packages: with letters." in m for m in packed.log())


# --- as a downtime action --------------------------------------------------------------------


def test_a_package_sent_in_downtime_moves_its_item_only_when_delivered(packed: Packed) -> None:
    packed.turn_on(packages=True, delivery="by_hand")
    # It asks who, a subject and what is enclosed before it is submitted.
    assert packed.ask(enclose="").status_code == 200
    gaps = packed.troupe.player.client.post(f"/characters/{packed.agnes}/downtime/submit")
    assert gaps.status_code == 422
    assert "say what is enclosed for your Send a package action" in gaps.json()["detail"]
    # Only what Agnes holds, to one the letters reach.
    assert packed.ask(enclose=f"item:{uuid.uuid4()}").status_code == 422
    assert packed.ask(package_to=str(uuid.uuid4())).status_code == 422
    packed.asked()

    package = packed.response()["package"]
    assert package | {} == {
        "to_id": packed.marcus,
        "to_name": "Marcus Vale",
        "subject": "A gift",
        "enclosed": "Silver Dagger",
        "decision": None,
        "letter_id": None,
        "where": None,
        "can_decide": True,
    }
    # Only the troupe's storytellers decide it.
    assert packed.decide("accepted", packed.troupe.narrator).status_code == 403

    accepted = packed.accepted()
    assert accepted["decision"] == "accepted"
    assert accepted["where"] == "With Agnes Wren until the letter is delivered."
    assert packed.decide("refused").status_code == 409
    letter = packed.read(accepted["letter_id"]).json()
    assert (letter["state"], letter["subject"], letter["body"]) == ("queued", "A gift", LETTER)
    assert letter["enclosed"] == "Silver Dagger"
    assert any(
        "accepted the package Agnes Wren's letter “A gift” to Marcus Vale, enclosing Silver"
        " Dagger." in m
        for m in packed.log()
    )
    # Waiting to go out, the dagger stays with Agnes, and nothing else can carry it.
    assert holder(packed) == "Agnes Wren"
    assert names(packed.troupe.player, packed.agnes) == ["Silver Dagger"]
    assert packed.read(accepted["letter_id"], packed.bram).status_code == 404

    delivered = packed.act(letter, "deliver")
    assert delivered.status_code == 200, delivered.text
    assert holder(packed) == "Marcus Vale"
    assert names(packed.bram, packed.marcus) == ["Silver Dagger"]
    assert history(packed.troupe, packed.dagger)[-1] == (
        "Given by Agnes Wren to Marcus Vale",
        "In a package, the letter “A gift”",
    )
    seen = packed.read(accepted["letter_id"], packed.bram).json()
    assert seen["enclosure"] == {
        "kind": "item",
        "name": "Silver Dagger",
        "letter_id": None,
        "state": None,
        "where": None,
        "key": None,
    }
    assert packed.response()["package"]["where"] == "Arrived with Marcus Vale."

    # Never twice: delivered again by hand, or by the worker, it moves nothing.
    assert packed.act(letter, "deliver").status_code == 409
    row = packed.session.scalar(
        select(LetterEnclosure).where(LetterEnclosure.letter_id == uuid.UUID(letter["id"]))
    )
    assert row is not None
    found = packed.session.get_one(Letter, uuid.UUID(letter["id"]))
    letter_packages.arrive(packed.session, found, letters.now())
    assert packed.deliver_due() == 0
    passes = packed.session.scalars(
        select(EquipmentEvent).where(
            EquipmentEvent.item_id == uuid.UUID(packed.dagger["id"]),
            EquipmentEvent.action == "passed",
        )
    )
    assert len(list(passes)) == 1


def test_a_package_refused_in_downtime_sends_nothing_and_moves_nothing(packed: Packed) -> None:
    packed.turn_on(packages=True)
    packed.asked()
    refused = packed.decide("refused")
    assert refused.status_code == 200, refused.text
    package = refused.json()["package"]
    assert (package["decision"], package["letter_id"], package["can_decide"]) == (
        "refused",
        None,
        False,
    )
    assert packed.decide("accepted").status_code == 409
    assert holder(packed) == "Agnes Wren"
    assert packed.mine()["waiting"] == packed.mine()["sent"] == []
    assert any(
        "refused the package “A gift”, enclosing Silver Dagger, from Agnes Wren" in m
        for m in packed.log()
    )


def test_an_accepted_package_goes_out_as_letters_do_needing_no_approval(packed: Packed) -> None:
    # At once, as the troupe delivers, though it asks for approval of letters.
    packed.turn_on(packages=True, mode="approval", allowance="cycle", allowance_count=1)
    packed.asked()
    letter = packed.read(packed.accepted()["letter_id"]).json()
    assert letter["state"] == "delivered"
    assert holder(packed) == "Marcus Vale"
    # It doesn't count against the letters allowance.
    assert packed.mine()["troupes"][0]["left"] == 1


def test_an_item_goes_only_to_a_character_of_the_troupes_own(packed: Packed) -> None:
    packed.turn_on(packages=True)
    marcus = packed.session.get_one(Character, uuid.UUID(packed.marcus))
    marcus.home_troupe_id = None
    packed.session.flush()
    packed.asked()
    refused = packed.decide("accepted")
    assert refused.status_code == 422
    assert (
        "An item goes only to a character of Lords of the Night's own" in refused.json()["detail"]
    )
    assert holder(packed) == "Agnes Wren"


# --- with letters ----------------------------------------------------------------------------


def test_a_letter_passed_on_is_read_by_its_new_holder_and_gone_from_the_old(
    packed: Packed,
) -> None:
    packed.turn_on(packages=True, package_downtime=False, burning=True)
    from_cora = ledger(packed)
    assert packed.held() == ["Silver Dagger", "“The ledger”, from Cora Lind"]
    key = f"letter:{from_cora['id']}"

    # One character it goes to.
    two = packed.write(to=[packed.marcus, packed.cora], enclose=key)
    assert two.status_code == 422
    assert two.json()["detail"] == "A package goes to one character."
    package = packed.wrote(subject="Read this", enclose=key)
    assert package["state"] == "delivered"
    assert package["enclosure"]["where"] == "Arrived with Marcus Vale."

    # Marcus reads it as Agnes could, and can hand it on in turn; Agnes holds it no more.
    seen = packed.read(package["id"], packed.bram).json()
    assert seen["enclosure"]["letter_id"] == from_cora["id"]
    passed = packed.read(from_cora["id"], packed.bram)
    assert passed.status_code == 200, passed.text
    assert passed.json()["body"] == "Meet me at the docks."
    assert packed.read(from_cora["id"], packed.troupe.player).status_code == 404
    assert [lt["subject"] for lt in packed.mine()["received"]] == []
    assert [lt["subject"] for lt in packed.mine(packed.bram, packed.marcus)["received"]] == [
        "Read this",
        "The ledger",
    ]
    assert packed.held(packed.bram, packed.marcus) == [
        "“Read this”, from Agnes Wren",
        "“The ledger”, from Cora Lind",
    ]
    # Its writer never learns it was passed on; staff do.
    [shown] = packed.read(from_cora["id"], packed.cass).json()["recipients"]
    assert shown["name"] == "Agnes Wren"
    staff = [
        (r["name"], r["in_package"], r["passed_at"] is not None)
        for r in packed.read(from_cora["id"]).json()["recipients"]
    ]
    assert staff == [("Agnes Wren", False, True), ("Marcus Vale", True, False)]


def test_a_burned_letter_or_a_hidden_one_not_gone_can_t_be_enclosed(packed: Packed) -> None:
    packed.turn_on(packages=True, package_downtime=False, burning=True, hidden=True)
    from_cora = packed.wrote(packed.cass, packed.cora, to=[packed.agnes], subject="Burn me")
    burned = packed.troupe.player.client.post(
        f"/letters/{from_cora['id']}/burn", json={"character_id": packed.agnes}
    )
    assert burned.status_code == 204, burned.text
    assert packed.held() == ["Silver Dagger"]
    assert packed.write(enclose=f"letter:{from_cora['id']}").status_code == 422

    # A hidden letter not yet gone is in nobody's hands: not its writer's, nor its recipient's.
    hidden = Letter(
        troupe_id=uuid.UUID(packed.troupe.id),
        sender_id=uuid.UUID(packed.cora),
        sender_name="Cora Lind",
        written_by_id=packed.cass.id,
        subject="Hidden",
        body="Behind the altar.",
        state=letters.QUEUED,
        sent_at=letters.now(),
        queued_at=letters.now(),
        hidden_trigger=letters.WHEN_STAFF_SAY,
        hidden_how="Under a stone.",
    )
    packed.session.add(hidden)
    packed.session.flush()
    packed.session.add(
        LetterRecipient(
            letter_id=hidden.id, character_id=uuid.UUID(packed.agnes), character_name="Agnes Wren"
        )
    )
    packed.session.flush()
    assert packed.held() == ["Silver Dagger"]
    assert packed.held(packed.cass, packed.cora) == []
    assert packed.write(enclose=f"letter:{hidden.id}").status_code == 422


def test_what_is_on_its_way_can_t_go_twice_nor_be_burned(packed: Packed) -> None:
    packed.turn_on(packages=True, package_downtime=False, delivery="by_hand", burning=True)
    from_cora = ledger(packed)
    packed.wrote(enclose=f"item:{packed.dagger['id']}")
    packed.wrote(subject="And this", enclose=f"letter:{from_cora['id']}")
    assert packed.held() == []
    again = packed.write(to=[packed.cora], enclose=f"item:{packed.dagger['id']}")
    assert again.status_code == 422
    assert "on its way in another package" in again.json()["detail"]
    burned = packed.troupe.player.client.post(
        f"/letters/{from_cora['id']}/burn", json={"character_id": packed.agnes}
    )
    assert burned.status_code == 409


def test_a_package_refused_or_stopped_keeps_what_it_encloses(packed: Packed) -> None:
    packed.turn_on(packages=True, package_downtime=False, mode="approval", delivery="by_hand")
    key = f"item:{packed.dagger['id']}"
    refused = packed.wrote(enclose=key)
    assert refused["state"] == "waiting"
    assert packed.act(refused, "refuse", note="Not now").status_code == 200
    assert holder(packed) == "Agnes Wren"
    assert packed.read(refused["id"]).json()["enclosure"]["state"] == "stayed"

    stopped = packed.wrote(enclose=key)
    assert packed.act(stopped, "approve").status_code == 200
    assert packed.act(stopped, "stop", note="Lost in the post").status_code == 200
    assert holder(packed) == "Agnes Wren"
    assert packed.read(stopped["id"]).json()["enclosure"]["state"] == "stayed"

    # Approved, then delivered, it goes.
    sent = packed.wrote(enclose=key)
    assert packed.act(sent, "approve").status_code == 200
    assert holder(packed) == "Agnes Wren"
    assert packed.act(sent, "deliver").status_code == 200
    assert holder(packed) == "Marcus Vale"


def test_a_draft_keeps_its_enclosure_and_sending_checks_it_still(packed: Packed) -> None:
    packed.turn_on(packages=True, package_downtime=False, delivery="by_hand")
    key = f"item:{packed.dagger['id']}"
    draft = packed.wrote(send=False, enclose=key)
    assert draft["enclosed"] == "Silver Dagger"
    # A draft holds nothing back: the dagger can still go in another.
    assert packed.held() == ["Silver Dagger"]
    # Discarded meanwhile, it can't be sent.
    assert discard(packed.troupe.player, packed.agnes, packed.dagger).status_code == 200
    refused = packed.act(draft, "send", packed.troupe.player)
    assert refused.status_code == 422
    assert "doesn't hold that to enclose now" in refused.json()["detail"]


def test_an_item_no_longer_held_when_the_letter_arrives_doesn_t_go(packed: Packed) -> None:
    packed.turn_on(packages=True, package_downtime=False, delivery="by_hand")
    letter = packed.wrote(enclose=f"item:{packed.dagger['id']}")
    assert discard(packed.troupe.player, packed.agnes, packed.dagger).status_code == 200
    assert packed.act(letter, "deliver").status_code == 200
    seen = packed.read(letter["id"]).json()
    assert seen["state"] == "delivered"
    assert seen["enclosure"]["state"] == "gone"
    item = packed.session.get_one(EquipmentItem, uuid.UUID(packed.dagger["id"]))
    packed.session.refresh(item)
    assert (item.status, str(item.character_id)) == ("discarded", packed.agnes)
    # Marcus sees nothing enclosed.
    assert packed.read(letter["id"], packed.bram).json()["enclosure"] is None


# --- waylaid -----------------------------------------------------------------------------------


def test_a_waylaid_courier_s_package_taken_by_another_character(packed: Packed) -> None:
    packed.turn_on(packages=True, package_downtime=False, couriers=True, delivery="by_hand")
    retainer(packed, packed.agnes, "Maria")
    letter = packed.wrote(courier="Maria", enclose=f"item:{packed.dagger['id']}")
    takers = [c["name"] for c in packed.read(letter["id"]).json()["takers"]]
    assert takers == ["Cora Lind", "Marcus Vale"]

    waylaid = packed.act(letter, "waylay", fate="lost", enclosure_taken=True, taken_by=packed.cora)
    assert waylaid.status_code == 200, waylaid.text
    assert holder(packed) == "Cora Lind"
    assert (
        waylaid.json()["enclosure"]["where"] == "Taken by Cora Lind when the courier was waylaid."
    )
    assert any("the letter was lost; Silver Dagger taken by Cora Lind" in m for m in packed.log())


def test_a_late_courier_still_brings_it_and_a_lost_one_leaves_it_home(packed: Packed) -> None:
    packed.turn_on(packages=True, package_downtime=False, couriers=True, delivery="by_hand")
    retainer(packed, packed.agnes, "Maria")
    from_cora = ledger(packed)
    until = datetime.now(UTC) + timedelta(hours=2)
    late = packed.wrote(courier="Maria", enclose=f"item:{packed.dagger['id']}")
    assert packed.act(late, "waylay", fate="late", until=until.isoformat()).status_code == 200
    assert holder(packed) == "Agnes Wren"
    assert packed.deliver_due(timedelta(hours=3)) == 1
    assert holder(packed) == "Marcus Vale"

    lost = packed.wrote(courier="Maria", enclose=f"letter:{from_cora['id']}")
    assert packed.act(lost, "waylay", fate="lost").status_code == 200
    assert packed.read(lost["id"]).json()["enclosure"]["state"] == "stayed"
    assert packed.read(from_cora["id"], packed.troupe.player).status_code == 200


def test_a_waylaid_courier_s_letter_taken_by_nobody_named(packed: Packed) -> None:
    packed.turn_on(packages=True, package_downtime=False, couriers=True, delivery="by_hand")
    retainer(packed, packed.agnes, "Maria")
    from_cora = ledger(packed)
    letter = packed.wrote(courier="Maria", enclose=f"letter:{from_cora['id']}")
    waylaid = packed.act(
        letter,
        "waylay",
        fate="late",
        until=(datetime.now(UTC) + timedelta(hours=1)).isoformat(),
        enclosure_taken=True,
    )
    assert waylaid.status_code == 200, waylaid.text
    assert waylaid.json()["enclosure"]["state"] == "taken"
    # Gone from Agnes, and nobody holds it; the letter still goes, without it.
    assert packed.read(from_cora["id"], packed.troupe.player).status_code == 404
    assert packed.deliver_due(timedelta(hours=2)) == 1
    assert packed.read(letter["id"], packed.bram).json()["enclosure"] is None
    assert packed.read(from_cora["id"], packed.bram).status_code == 404


# --- at the same moment ------------------------------------------------------------------------


def test_the_worker_and_a_storyteller_delivering_at_once_move_it_once(engine: Any) -> None:
    """A storyteller's Deliver holds the letter while the worker comes round: the worker
    passes it by, and the dagger moves once. The other way about, the storyteller waits,
    then finds it delivered."""
    for storyteller_first in (True, False):
        ids = setup(engine)
        try:
            race(engine, ids, storyteller_first)
            with Session(engine) as db:
                item = db.get_one(EquipmentItem, ids["item"])
                assert item.character_id == ids["marcus"]
                passes = db.scalars(
                    select(EquipmentEvent).where(
                        EquipmentEvent.item_id == ids["item"], EquipmentEvent.action == "passed"
                    )
                )
                assert len(list(passes)) == 1
                row = db.scalar(
                    select(LetterEnclosure).where(LetterEnclosure.letter_id == ids["letter"])
                )
                assert row is not None and row.state == letter_packages.ARRIVED
        finally:
            clean(engine, ids)


def setup(engine: Any) -> dict[str, uuid.UUID]:
    tag = uuid.uuid4().hex[:8]
    with Session(engine) as db:
        lead = User(email=f"pack-{tag}@example.com", display_name="Packer", handle=f"pk{tag}")
        db.add(lead)
        db.flush()
        court = TroupeRecord(
            name=f"Packages {tag}",
            lead_user_id=lead.id,
            letters={
                "mode": "open",
                "packages": True,
                "package_downtime": False,
                "delivery": "delay",
            },
        )
        db.add(court)
        db.flush()
        agnes = Character(player_id=lead.id, splat="vampire", name="Agnes", home_troupe_id=court.id)
        marcus = Character(
            player_id=lead.id, splat="vampire", name="Marcus", home_troupe_id=court.id
        )
        db.add_all([agnes, marcus])
        db.flush()
        item = EquipmentItem(
            character_id=agnes.id,
            troupe_id=court.id,
            given_at=letters.now(),
            name="Silver Dagger",
            kind="melee",
            grade="standard",
        )
        db.add(item)
        db.flush()
        at = letters.now() - timedelta(days=2)
        letter = Letter(
            troupe_id=court.id,
            sender_id=agnes.id,
            sender_name="Agnes",
            written_by_id=lead.id,
            subject="A gift",
            body="For you.",
            state=letters.QUEUED,
            sent_at=at,
            queued_at=at,
        )
        db.add(letter)
        db.flush()
        db.add(
            LetterRecipient(letter_id=letter.id, character_id=marcus.id, character_name="Marcus")
        )
        db.add(
            LetterEnclosure(
                troupe_id=court.id,
                letter_id=letter.id,
                kind="item",
                from_character_id=agnes.id,
                from_name="Agnes",
                item_id=item.id,
                name="Silver Dagger",
            )
        )
        db.commit()
        return {
            "user": lead.id,
            "troupe": court.id,
            "agnes": agnes.id,
            "marcus": marcus.id,
            "item": item.id,
            "letter": letter.id,
        }


def race(engine: Any, ids: dict[str, uuid.UUID], storyteller_first: bool) -> None:
    def by_hand(db: Session) -> None:
        letter = db.get_one(Letter, ids["letter"], with_for_update=True, populate_existing=True)
        letters.deliver_one(db, db.get_one(User, ids["user"]), letter)

    def worker(db: Session) -> None:
        # One round of the worker's, left unsaved: deliver_due less its commit.
        troupe = db.get_one(TroupeRecord, ids["troupe"])
        letters.deliver(db, letters.due_in(db, troupe, letters.now()), letters.now())

    first, second = (by_hand, worker) if storyteller_first else (worker, by_hand)
    holding = Session(engine)
    refused: list[int] = []
    try:
        first(holding)
        holding.flush()

        def then() -> None:
            with Session(engine) as db:
                try:
                    second(db)
                    db.commit()
                except HTTPException as e:
                    refused.append(e.status_code)

        waiting = threading.Thread(target=then)
        waiting.start()
        waiting.join(0.5)
        if storyteller_first:
            # The worker skips what is held, and goes on.
            assert not waiting.is_alive(), "the worker waited for the storyteller"
        else:
            assert waiting.is_alive(), "the storyteller went ahead before the worker was saved"
        holding.commit()
        waiting.join(10)
        assert not waiting.is_alive()
        assert refused == ([] if storyteller_first else [409])
    finally:
        holding.close()


def clean(engine: Any, ids: dict[str, uuid.UUID]) -> None:
    with Session(engine) as db:
        db.execute(delete(Notification).where(Notification.troupe_id == ids["troupe"]))
        for notice in (DiscordNotice, EmailNotice):
            db.execute(delete(notice).where(notice.user_id == ids["user"]))
        db.execute(delete(PushNotice).where(PushNotice.link.like(f"%{ids['letter']}%")))
        db.execute(delete(AuditEvent).where(AuditEvent.troupe_id == ids["troupe"]))
        db.execute(delete(EquipmentEvent).where(EquipmentEvent.item_id == ids["item"]))
        db.execute(delete(LetterEnclosure).where(LetterEnclosure.troupe_id == ids["troupe"]))
        db.execute(delete(LetterRecipient).where(LetterRecipient.letter_id == ids["letter"]))
        db.execute(update(Letter).where(Letter.id == ids["letter"]).values(reply_to_id=None))
        db.execute(delete(Letter).where(Letter.troupe_id == ids["troupe"]))
        db.execute(delete(EquipmentItem).where(EquipmentItem.id == ids["item"]))
        db.execute(delete(TroupeMembership).where(TroupeMembership.troupe_id == ids["troupe"]))
        db.execute(delete(Character).where(Character.id.in_([ids["agnes"], ids["marcus"]])))
        db.execute(delete(TroupeRecord).where(TroupeRecord.id == ids["troupe"]))
        db.execute(delete(User).where(User.id == ids["user"]))
        db.commit()


# --- with forgery and secret writing ------------------------------------------------------------


def opened(person: Person, letter_id: str) -> Any:
    return person.client.get(f"/letters/{letter_id}")


def test_a_letter_passed_on_is_examined_by_its_new_holder_not_the_old(
    client_for: Callable[[], TestClient], session: Session
) -> None:
    """Examine a letter (#1495) lists the letters a character holds: one passed on to it,
    and not one it passed on."""
    forged = Forged(client_for, session)
    forged.turn_on(forgery=True, packages=True, package_downtime=False)
    sent = forged.wrote(subject="The ledger")
    assert opened(forged.bram, sent["id"]).status_code == 200
    forged.wrote(forged.bram, forged.marcus, to=[forged.cora], enclose=f"letter:{sent['id']}")

    def held(person: Person, character: str) -> list[str]:
        return [lt["id"] for lt in my_downtime(person, character).json()["letters"]]

    assert sent["id"] in held(forged.cass, forged.cora)
    assert sent["id"] not in held(forged.bram, forged.marcus)
    assert examine(forged, sent["id"]).status_code == 422
    general = question_id(my_downtime(forged.cass, forged.cora).json(), "Downtime action")
    answer = {
        "question_id": general,
        "slot": 1,
        "body": "Whose hand is this?",
        "structured": {"keyword": "examine_letter", "letter_id": sent["id"]},
    }
    saved = save(forged.cass, forged.cora, [answer])
    assert saved.status_code == 200, saved.text


def test_a_forged_letter_passed_on_still_shows_the_forged_name_and_seal(
    client_for: Callable[[], TestClient], session: Session
) -> None:
    """Its new holder reads it as its recipient did: from the character it was forged
    as, under that seal; and the forged character still learns nothing of it."""
    forged = Forged(client_for, session)
    forged.ready(packages=True, package_downtime=False)
    dora_player = sign_up(client_for, "dora")
    dora = member_character(forged.troupe, dora_player, "Dora Quill")
    sent = forged.forged()
    assert forged.act(sent, "approve").status_code == 200
    package = forged.wrote(
        forged.bram, forged.marcus, to=[dora], subject="Look", enclose=f"letter:{sent['id']}"
    )
    assert package["state"] == "delivered"

    theirs = forged.letter(sent, dora_player).json()
    assert (theirs["sender_name"], theirs["sender_id"]) == ("Cora Lind", forged.cora)
    assert theirs["seal"] == LILY
    assert (theirs["forged_as"], theirs["forged_how"]) == (None, None)
    assert theirs["body"] == FORGED_BODY
    # Marcus holds it no more; Cora's player still never sees it.
    assert forged.letter(sent, forged.bram).status_code == 404
    assert forged.letter(sent, forged.cass).status_code == 404
    cora = forged.mine(forged.cass, forged.cora)
    assert (cora["received"], cora["sent"], cora["waiting"]) == ([], [], [])


def test_secret_writing_passed_on_stays_hidden_until_staff_say_its_new_holder_reads_it(
    client_for: Callable[[], TestClient], session: Session
) -> None:
    awarded = Awarded(client_for, session)
    awarded.turn_on(secret_writing=True, packages=True, package_downtime=False)
    write_award(awarded)
    sent = wrote_secret(awarded, to=[awarded.marcus], secret_keys=[awarded.marcus])
    assert let_read(awarded, sent, awarded.marcus, "key").status_code == 200
    assert opened(awarded.bram, sent["id"]).json()["secret"] == SECRET

    awarded.wrote(awarded.bram, awarded.marcus, to=[awarded.cora], enclose=f"letter:{sent['id']}")
    passed = opened(awarded.cass, sent["id"])
    assert passed.status_code == 200, passed.text
    assert (passed.json()["secret"], passed.json()["secret_writing"]) == (None, False)
    assert SECRET not in passed.text

    # Staff say Cora found it: now she reads it.
    assert let_read(awarded, sent, awarded.cora, "found").status_code == 200
    assert opened(awarded.cass, sent["id"]).json()["secret"] == SECRET
