"""Letters between characters (#1473): the troupe's settings Between characters,
writing and drafts, who reads what, the allowance, approval, each way of delivery,
holding and stopping, characters who die or retire, replies, the players stopped,
staff writing on a character's behalf, the character's export and the settings
export."""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import letters
from horatio.models import Letter
from tests.api_helpers import Person, Troupe, sign_up
from tests.test_api_downtimes import member_character, new_cycle, open_cycle
from tests.test_api_npc_assignments import assigned, npc
from tests.test_api_troupe_settings_share import apply
from tests.test_conversation_departures import retire


class Post:
    """A troupe with letters, and three characters: Agnes (the troupe's player's),
    Marcus (Bram's) and Cora (Cass's)."""

    def __init__(self, client_for: Callable[[], TestClient], session: Session) -> None:
        self.troupe = Troupe(client_for, session)
        self.session = session
        self.bram = sign_up(client_for, "bram")
        self.cass = sign_up(client_for, "cass")
        self.agnes = member_character(self.troupe, self.troupe.player, "Agnes Wren")
        self.marcus = member_character(self.troupe, self.bram, "Marcus Vale")
        self.cora = member_character(self.troupe, self.cass, "Cora Lind")

    def settings(self, person: Person | None = None, **values: Any) -> Any:
        return (person or self.troupe.storyteller).client.put(
            f"/troupes/{self.troupe.id}/letters/settings", json={"mode": "open", **values}
        )

    def turn_on(self, **values: Any) -> None:
        response = self.settings(**values)
        assert response.status_code == 204, response.text

    def write(
        self,
        person: Person | None = None,
        character: str | None = None,
        to: list[str] | None = None,
        subject: str = "A favour",
        body: str = "Meet me at the docks.",
        send: bool = True,
        **more: Any,
    ) -> Any:
        person = person or self.troupe.player
        return person.client.post(
            f"/characters/{character or self.agnes}/letters",
            json={
                "troupe_id": self.troupe.id,
                "to": to if to is not None else [self.marcus],
                "subject": subject,
                "body": body,
                "send": send,
                **more,
            },
        )

    def wrote(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
        response = self.write(*args, **kwargs)
        assert response.status_code == 200, response.text
        return response.json()

    def mine(self, person: Person | None = None, character: str | None = None) -> dict[str, Any]:
        response = (person or self.troupe.player).client.get(
            f"/characters/{character or self.agnes}/letters"
        )
        assert response.status_code == 200, response.text
        return response.json()

    def staff(self, person: Person | None = None, **params: Any) -> dict[str, Any]:
        response = (person or self.troupe.storyteller).client.get(
            f"/troupes/{self.troupe.id}/letters", params=params
        )
        assert response.status_code == 200, response.text
        return response.json()

    def act(
        self, letter: dict[str, Any], action: str, person: Person | None = None, **body: Any
    ) -> Any:
        return (person or self.troupe.storyteller).client.post(
            f"/letters/{letter['id']}/{action}", json=body
        )

    def bell(self, person: Person) -> list[str]:
        return [n["summary"] for n in person.client.get("/notifications").json()["items"]]

    def log(self) -> list[str]:
        found = self.troupe.lead.client.get(f"/troupes/{self.troupe.id}/log").json()
        return [e["message"] for e in found]

    def deliver_due(self, later: timedelta = timedelta()) -> int:
        return letters.deliver_due(self.session, letters.now() + later)


@pytest.fixture
def post(client_for: Callable[[], TestClient], session: Session) -> Post:
    return Post(client_for, session)


# --- the settings --------------------------------------------------------------------------


def test_letters_are_off_until_the_storytellers_turn_them_on(post: Post) -> None:
    between = post.troupe.storyteller.client.get(
        f"/troupes/{post.troupe.id}/between-characters"
    ).json()
    assert between["letters"]["mode"] == "off"
    assert between["conversations"]["mode"] == "open"
    assert between["conversations"]["needs"]
    [troupe] = post.mine()["troupes"]
    assert troupe["why_not"] == "Lords of the Night doesn't use letters."
    assert post.write().status_code == 409

    # Assistants and narrators read the settings; only storytellers change them.
    assert post.settings(post.troupe.assistant).status_code == 403
    assert (
        post.troupe.narrator.client.get(f"/troupes/{post.troupe.id}/between-characters").status_code
        == 403
    )
    post.turn_on(allowance="cycle", allowance_count=2, delivery="delay", delay_hours=12)

    between = post.troupe.assistant.client.get(
        f"/troupes/{post.troupe.id}/between-characters"
    ).json()
    assert between["letters"] | {} == {
        "mode": "open",
        "most_recipients": 8,
        "allowance": "cycle",
        "allowance_count": 2,
        "delivery": "delay",
        "delay_hours": 12,
        "days_before": 3,
        "languages": False,
        "aliases": False,
        "seals": False,
        "couriers": False,
        "hidden": False,
        "secret_writing": False,
        "burning": False,
        "packages": False,
        "package_downtime": True,
        "forgery": False,
    }
    assert any(
        "set the troupe's letters to open, with 2 letters each downtime cycle, delivered 12"
        " hours after sending, to at most 8 characters each" in m
        for m in post.log()
    )
    assert post.settings(delay_hours=200).status_code == 422


# --- writing and reading -------------------------------------------------------------------


def test_a_player_writes_and_the_other_reads_it_at_once(post: Post) -> None:
    post.turn_on()

    sent = post.wrote(to=[post.marcus, post.cora])

    assert sent["state"] == "delivered"
    assert [r["name"] for r in sent["recipients"]] == ["Cora Lind", "Marcus Vale"]
    assert post.bell(post.bram) == ["A letter arrived for Marcus Vale from Agnes Wren."]
    theirs = post.mine(post.bram, post.marcus)
    [received] = theirs["received"]
    assert (received["subject"], received["unread"], theirs["unread"]) == ("A favour", True, 1)
    # No read receipts, and nothing of the staff's for its readers.
    opened = post.bram.client.get(f"/letters/{sent['id']}").json()
    assert opened["body"] == "Meet me at the docks."
    assert [c["name"] for c in opened["reply_as"]] == ["Marcus Vale"]
    assert post.mine(post.bram, post.marcus)["unread"] == 0
    agnes = post.mine()
    assert [s["subject"] for s in agnes["sent"]] == ["A favour"]
    assert agnes["received"] == []

    # The troupe's staff read it; a stranger and its other players don't, and opening
    # it doesn't make it read for Cora.
    assert post.troupe.assistant.client.get(f"/letters/{sent['id']}").status_code == 200
    assert post.troupe.stranger.client.get(f"/letters/{sent['id']}").status_code == 404
    narrator = post.troupe.narrator.client.get(f"/letters/{sent['id']}")
    assert narrator.status_code == 404
    assert post.mine(post.cass, post.cora)["unread"] == 1


def test_drafts_count_for_nothing_and_only_their_writer_sees_them(post: Post) -> None:
    post.turn_on(allowance="cycle", allowance_count=1)
    draft = post.wrote(send=False, subject="", body="")

    assert draft["state"] == "draft"
    assert [d["id"] for d in post.mine()["drafts"]] == [draft["id"]]
    assert post.mine()["troupes"][0]["allowance"] == "1 of 1 letter left this cycle"
    assert post.troupe.storyteller.client.get(f"/letters/{draft['id']}").status_code == 404
    assert post.staff()["waiting"] == post.staff()["queued"] == []
    # Sending needs a subject and a body.
    assert post.act(draft, "send", post.troupe.player).status_code == 422

    edited = post.troupe.player.client.put(
        f"/letters/{draft['id']}",
        json={"to": [post.cora], "subject": "Tonight", "body": "Come alone."},
    )
    assert edited.status_code == 200, edited.text
    sent = post.act(draft, "send", post.troupe.player)
    assert sent.status_code == 200, sent.text
    assert [r["name"] for r in sent.json()["recipients"]] == ["Cora Lind"]
    assert post.mine()["troupes"][0]["allowance"] == "0 of 1 letter left this cycle"
    assert post.troupe.player.client.delete(f"/letters/{draft['id']}").status_code == 409


def test_a_letter_goes_only_to_the_troupes_characters_and_never_to_itself(post: Post) -> None:
    post.turn_on(most_recipients=1)
    assert post.write(to=[post.agnes]).status_code == 422
    assert post.write(to=[post.marcus, post.cora]).status_code == 422
    assert post.write(to=[str(uuid.uuid4())]).status_code == 404
    # Only its player, or the troupe's staff, write as it.
    assert post.write(post.bram).status_code in (403, 404)


# --- the allowance -------------------------------------------------------------------------


def test_the_cycle_allowance_runs_out_renews_as_a_cycle_opens_and_can_be_raised(
    post: Post,
) -> None:
    post.turn_on(allowance="cycle", allowance_count=2)
    post.wrote()
    post.wrote(to=[post.cora])
    refused = post.write()
    assert refused.status_code == 409
    assert refused.json()["detail"] == "Agnes Wren has no letters left this cycle."
    # Letters to Agnes, and Marcus's own, are another matter.
    post.wrote(post.bram, post.marcus, to=[post.agnes])

    # A storyteller gives Agnes one more for this period.
    extra = post.troupe.assistant.client.post(
        f"/troupes/{post.troupe.id}/letters/extra",
        json={"character_id": post.agnes, "count": 1, "reason": "A sealed summons."},
    )
    assert extra.status_code == 201, extra.text
    assert post.mine()["troupes"][0]["allowance"] == "1 of 3 letters left this cycle"
    post.wrote()
    assert post.write().status_code == 409
    assert any(
        "gave Agnes Wren" in m and "1 extra letters (A sealed summons.)" in m for m in post.log()
    )

    # A cycle opening renews it, and the extra letters were for the period before.
    open_cycle(post.troupe, new_cycle(post.troupe))
    assert post.mine()["troupes"][0]["allowance"] == "2 of 2 letters left this cycle"


def test_the_week_allowance_renews_at_midnight_on_monday(
    post: Post, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A Sunday evening, UTC (the troupe has no zone of its own).
    sunday = datetime(2026, 12, 20, 22, 0, tzinfo=UTC)
    monkeypatch.setattr(letters, "now", lambda: sunday)
    post.turn_on(allowance="week", allowance_count=1)
    post.wrote()
    assert post.write().status_code == 409
    assert post.mine()["troupes"][0]["allowance"] == "0 of 1 letter left this week"

    monkeypatch.setattr(letters, "now", lambda: sunday + timedelta(hours=3))
    assert post.mine()["troupes"][0]["allowance"] == "1 of 1 letter left this week"
    post.wrote()


# --- approval ------------------------------------------------------------------------------


def test_letters_wait_for_approval_and_a_refused_one_gives_its_letter_back(post: Post) -> None:
    post.turn_on(mode="approval", allowance="cycle", allowance_count=1)
    first = post.wrote()
    assert first["state"] == "waiting"
    assert post.bell(post.troupe.storyteller) == [
        "Agnes Wren wrote a letter to Marcus Vale: it waits for your approval."
    ]
    waiting = post.troupe.storyteller.client.get(f"/troupes/{post.troupe.id}/waiting").json()
    assert {"kind": "letter_requests", "count": 1} in [
        {"kind": w["kind"], "count": w["count"]} for w in waiting
    ]
    assert [w["subject"] for w in post.staff()["waiting"]] == ["A favour"]
    # Assistants read it but don't decide.
    assert post.act(first, "approve", post.troupe.assistant).status_code == 403

    refused = post.act(first, "refuse", note="Marcus is out of town.")
    assert refused.status_code == 200, refused.text
    assert refused.json()["state"] == "refused"
    assert post.bell(post.troupe.player)[0] == (
        "The storytellers refused Agnes Wren's letter “A favour”. They said: Marcus is out of town."
    )
    seen = post.troupe.player.client.get(f"/letters/{first['id']}").json()
    assert seen["note"] == "Marcus is out of town."

    second = post.wrote(subject="Again")
    approved = post.act(second, "approve")
    assert approved.json()["state"] == "delivered"
    assert post.mine(post.bram, post.marcus)["received"][0]["subject"] == "Again"
    assert post.mine()["troupes"][0]["allowance"] == "0 of 1 letter left this cycle"
    assert any("refused Agnes Wren's letter “A favour” to Marcus Vale" in m for m in post.log())


# --- delivery ------------------------------------------------------------------------------


def test_after_a_delay_the_worker_delivers_them(post: Post) -> None:
    post.turn_on(delivery="delay", delay_hours=24)
    sent = post.wrote()
    assert sent["state"] == "queued"
    assert post.mine()["waiting"][0]["id"] == sent["id"]
    assert post.mine(post.bram, post.marcus)["received"] == []
    assert post.troupe.player.client.get(f"/letters/{sent['id']}").status_code == 200
    assert post.bram.client.get(f"/letters/{sent['id']}").status_code == 404

    assert post.deliver_due(timedelta(hours=23)) == 0
    assert post.deliver_due(timedelta(hours=25)) == 1
    assert [r["subject"] for r in post.mine(post.bram, post.marcus)["received"]] == ["A favour"]
    assert post.mine()["waiting"] == []


def test_before_downtimes_are_due_they_go_together_and_later_ones_wait(post: Post) -> None:
    post.turn_on(delivery="before_due", days_before=3)
    post.wrote(subject="One")
    post.wrote(to=[post.cora], subject="Two")
    post.wrote(post.bram, post.marcus, to=[post.agnes], subject="Three")
    assert "once a downtime cycle opens" in post.staff()["next_delivery"]["words"]
    assert post.deliver_due(timedelta(days=30)) == 0

    # A cycle due in ten days: its batch goes out seven days from now.
    open_cycle(post.troupe, new_cycle(post.troupe, closes_in=timedelta(days=10)))
    staff = post.staff()
    assert len(staff["queued"]) == 3
    assert staff["next_delivery"]["at"] is not None
    assert post.deliver_due(timedelta(days=6)) == 0
    assert post.deliver_due(timedelta(days=7, minutes=1)) == 3
    # Agnes's player hears once for each of her characters: here, one.
    assert post.bell(post.bram) == ["A letter arrived for Marcus Vale from Agnes Wren."]

    # Sent after the batch, a letter waits for the next cycle's.
    troupe = post.session.get_one(letters.Troupe, uuid.UUID(post.troupe.id))
    batch = letters.batch_at(post.session, troupe, letters.settings_of(troupe))
    assert batch is not None
    later = post.wrote(subject="Late")
    late = post.session.get_one(Letter, uuid.UUID(later["id"]))
    late.queued_at = batch + timedelta(hours=1)
    post.session.flush()
    assert post.deliver_due(timedelta(days=8)) == 0


def test_by_hand_they_wait_for_a_storyteller_to_deliver_them(post: Post) -> None:
    post.turn_on(delivery="by_hand")
    one = post.wrote(subject="One")
    post.wrote(to=[post.cora], subject="Two")
    post.wrote(to=[post.cora], subject="Three")
    assert post.deliver_due(timedelta(days=365)) == 0

    # One at a time, or all at once.
    assert post.act(one, "deliver").json()["state"] == "delivered"
    done = post.troupe.storyteller.client.post(f"/troupes/{post.troupe.id}/letters/deliver")
    assert done.json() == {"delivered": 2}
    # Cass hears once for both of Cora's.
    assert post.bell(post.cass) == ["2 letters arrived for Cora Lind."]
    assert any("delivered the 2 letters waiting to go out" in m for m in post.log())
    assert (
        post.troupe.player.client.post(f"/troupes/{post.troupe.id}/letters/deliver").status_code
        == 403
    )


def when(row: dict[str, Any]) -> tuple[str, datetime | None]:
    at = row["goes_out_at"]
    return row["goes_out"], datetime.fromisoformat(at) if at else None


def test_staff_see_when_each_letter_goes_out_soonest_first(post: Post) -> None:
    """#1483: each letter waiting has its own time, worked out on the server, whatever
    the troupe's delivery, and the queue is in the order they go."""
    post.turn_on(delivery="delay", delay_hours=24)
    first = post.wrote(subject="First")
    second = post.wrote(to=[post.cora], subject="Second")
    held = post.wrote(subject="Held")
    late = post.wrote(subject="Late")
    assert post.act(held, "hold", note="Not yet.").status_code == 200
    # The courier made late, until two days from now.
    row = post.session.get_one(Letter, uuid.UUID(late["id"]))
    row.waylaid = "late"
    row.late_until = letters.now() + timedelta(days=2)
    # The second sent an hour before the first.
    earlier = post.session.get_one(Letter, uuid.UUID(second["id"]))
    assert earlier.queued_at is not None
    second_at = earlier.queued_at - timedelta(hours=1)
    earlier.queued_at = second_at
    post.session.flush()

    queued = post.staff()["queued"]
    assert [r["subject"] for r in queued] == ["Second", "First", "Late", "Held"]
    kinds = [when(r) for r in queued]
    assert kinds[0] == ("at", second_at + timedelta(hours=24))
    by_id = {r["id"]: r for r in queued}
    sent = datetime.fromisoformat(by_id[first["id"]]["queued_at"])
    assert when(by_id[first["id"]]) == ("at", sent + timedelta(hours=24))
    assert when(by_id[late["id"]]) == ("late", row.late_until)
    assert when(by_id[held["id"]]) == ("held", None)
    # Players never see when: it's for staff.
    assert "goes_out" not in post.mine()["waiting"][0]


def test_goes_out_by_hand_with_the_batch_and_once_approved(post: Post) -> None:
    post.turn_on(delivery="by_hand")
    post.wrote(subject="By hand")
    assert when(post.staff()["queued"][0]) == ("by_hand", None)

    # Before downtimes are due: with no cycle open, with the next batch; once one opens,
    # at its batch's time; sent after that time, with the next cycle's.
    post.turn_on(delivery="before_due", days_before=3)
    assert when(post.staff()["queued"][0]) == ("batch", None)
    open_cycle(post.troupe, new_cycle(post.troupe, closes_in=timedelta(days=10)))
    troupe = post.session.get_one(letters.Troupe, uuid.UUID(post.troupe.id))
    batch = letters.batch_at(post.session, troupe, letters.settings_of(troupe))
    assert batch is not None
    assert when(post.staff()["queued"][0]) == ("batch", batch)
    after = post.wrote(subject="After the batch")
    row = post.session.get_one(Letter, uuid.UUID(after["id"]))
    row.queued_at = batch + timedelta(hours=1)
    post.session.flush()
    queued = post.staff()["queued"]
    assert [(r["subject"], when(r)) for r in queued] == [
        ("By hand", ("batch", batch)),
        ("After the batch", ("batch", None)),
    ]

    # Waiting for approval: once approved, oldest first.
    post.turn_on(mode="approval", delivery="at_once")
    post.wrote(subject="Ask one")
    post.wrote(subject="Ask two")
    waiting = post.staff()["waiting"]
    assert [(r["subject"], when(r)) for r in waiting] == [
        ("Ask one", ("approval", None)),
        ("Ask two", ("approval", None)),
    ]


def test_a_late_courier_whose_time_has_come_goes_at_the_next_round() -> None:
    found = letters.LetterSettings(delivery="by_hand")
    at = datetime(2026, 12, 17, 12, tzinfo=UTC)
    letter = Letter(state=letters.QUEUED, queued_at=at - timedelta(days=1))
    letter.late_until = at - timedelta(minutes=5)
    assert letters.goes_out(letter, found, None, at) == letters.GoesOut("at", letter.late_until)
    # Late until the next batch, by hand: when a storyteller delivers it.
    letter.late_until = None
    letter.waylaid = "late"
    assert letters.goes_out(letter, found, None, at) == letters.GoesOut("late")
    # At once: now.
    letter.waylaid = None
    now_found = letters.LetterSettings(delivery="at_once")
    assert letters.goes_out(letter, now_found, None, at) == letters.GoesOut("at", letter.queued_at)


# --- holding and stopping ------------------------------------------------------------------


def test_staff_hold_release_and_stop_letters_before_delivery(post: Post) -> None:
    post.turn_on(delivery="by_hand", allowance="cycle", allowance_count=2)
    held = post.wrote(subject="Held")
    stopped = post.wrote(subject="Stopped")

    holding = post.act(held, "hold", post.troupe.assistant, note="We need to talk first.")
    assert holding.status_code == 200, holding.text
    assert post.troupe.player.client.get(f"/letters/{held['id']}").json()["held"] is True
    assert "We need to talk first." in post.bell(post.troupe.player)[0]
    gone = post.act(stopped, "stop", note="This would break the Masquerade.")
    assert gone.json()["state"] == "stopped"
    assert post.mine()["troupes"][0]["allowance"] == "1 of 2 letters left this cycle"
    # Held letters stay when the rest go.
    post.troupe.storyteller.client.post(f"/troupes/{post.troupe.id}/letters/deliver")
    assert post.mine(post.bram, post.marcus)["received"] == []
    # Staff never edit a letter.
    edit = post.troupe.storyteller.client.put(
        f"/letters/{held['id']}", json={"to": [post.marcus], "subject": "x", "body": "y"}
    )
    assert edit.status_code == 409

    assert post.act(stopped, "release").status_code == 409

    assert post.act(held, "release").status_code == 200
    assert post.act(held, "deliver").json()["state"] == "delivered"
    log = post.log()
    assert any("held Agnes Wren's letter “Held” to Marcus Vale (We need to talk" in m for m in log)
    assert any("stopped Agnes Wren's letter “Stopped”" in m for m in log)
    assert any("released Agnes Wren's letter “Held”" in m for m in log)


# --- characters leaving ----------------------------------------------------------------------


def test_a_dead_recipient_sends_it_back_and_the_others_still_get_it(post: Post) -> None:
    post.turn_on(delivery="by_hand", allowance="cycle", allowance_count=1)
    sent = post.wrote(to=[post.marcus, post.cora])
    retire(post.bram, post.marcus)

    post.act(sent, "deliver")

    seen = post.troupe.player.client.get(f"/letters/{sent['id']}").json()
    assert seen["state"] == "delivered"
    assert {r["name"]: r["returned_why"] for r in seen["recipients"]} == {
        "Cora Lind": None,
        "Marcus Vale": "final_death",
    }
    assert post.mine(post.cass, post.cora)["received"][0]["subject"] == "A favour"
    assert "couldn't be delivered to Marcus Vale" in post.bell(post.troupe.player)[0]
    # Given back.
    assert post.mine()["troupes"][0]["allowance"] == "1 of 1 letter left this cycle"


def test_a_dead_sender_s_letters_still_go(post: Post) -> None:
    post.turn_on(delivery="by_hand")
    sent = post.wrote()
    retire(post.troupe.player, post.agnes, "off_field")
    assert post.act(sent, "deliver").json()["state"] == "delivered"


# --- replies ---------------------------------------------------------------------------------


def test_a_reply_is_a_new_letter_naming_the_one_it_answers(post: Post) -> None:
    post.turn_on()
    first = post.wrote()

    reply = post.wrote(
        post.bram,
        post.marcus,
        to=[post.agnes],
        subject="Re: A favour",
        body="> Meet me at the docks.\n\nI'll be there.",
        reply_to_id=first["id"],
    )

    assert reply["reply_to"] == {
        "id": first["id"],
        "subject": "A favour",
        "sender_name": "Agnes Wren",
        "readable": True,
    }
    # Only one it came to answers it.
    cora = post.write(post.cass, post.cora, to=[post.agnes], reply_to_id=first["id"])
    assert cora.status_code == 404


# --- stopped, and staff on behalf ------------------------------------------------------------


def test_a_stopped_player_sends_no_letters(post: Post) -> None:
    post.turn_on()
    url = f"/troupes/{post.troupe.id}/between-characters/stopped/{post.troupe.player.id}"
    assert post.troupe.storyteller.client.put(url, json={"reason": "Spam."}).status_code == 204

    refused = post.write()
    assert refused.status_code == 403
    assert "sending letters off for you" in refused.json()["detail"]
    assert "Spam" not in str(post.mine())
    # Others still write to Agnes.
    post.wrote(post.bram, post.marcus, to=[post.agnes])


def test_staff_write_on_a_characters_behalf_whatever_the_setting(post: Post) -> None:
    post.turn_on(mode="approval", allowance="cycle", allowance_count=1)
    post.settings(mode="off", allowance="cycle", allowance_count=1)
    lucien = npc(post.troupe, "Lucien")
    assigned(post.troupe, lucien, post.troupe.narrator)

    sent = post.wrote(post.troupe.storyteller, post.agnes, to=[lucien])

    assert sent["state"] == "delivered"
    assert sent["on_behalf"] is True
    assert post.bell(post.troupe.narrator)[0] == "A letter arrived for Lucien from Agnes Wren."
    # It doesn't count against Agnes's allowance.
    staff = post.staff()
    [agnes] = [c for c in staff["characters"] if c["name"] == "Agnes Wren"]
    assert agnes["allowance"] == "1 of 1 letter left this cycle"
    assert any("sent Agnes Wren's letter “A favour” to Lucien on the" in m for m in post.log())

    # The narrator Lucien is assigned to answers as him, and that never counts.
    narrator = post.troupe.narrator
    assert [
        c["name"] for c in narrator.client.get(f"/letters/{sent['id']}").json()["reply_as"]
    ] == ["Lucien"]
    post.settings(mode="open")
    reply = post.wrote(narrator, lucien, to=[post.agnes], reply_to_id=sent["id"])
    assert reply["state"] == "delivered"


# --- exports -------------------------------------------------------------------------------


def test_the_characters_export_holds_its_letters(post: Post) -> None:
    post.turn_on()
    post.wrote()
    post.wrote(post.bram, post.marcus, to=[post.agnes], subject="Answer")
    post.wrote(send=False, subject="Never sent")

    document = post.troupe.player.client.get(f"/characters/{post.agnes}/backup").json()

    assert [
        (lt["sent"], lt["subject"], lt["sender"], lt["recipients"]) for lt in document["letters"]
    ] == [
        (True, "A favour", "Agnes Wren", ["Marcus Vale"]),
        (False, "Answer", "Marcus Vale", ["Agnes Wren"]),
    ]


def test_the_settings_export_carries_both_and_never_the_players_stopped(post: Post) -> None:
    post.turn_on(allowance="week", allowance_count=5)
    assert (
        post.troupe.storyteller.client.put(
            f"/troupes/{post.troupe.id}/conversations/settings",
            json={"mode": "approval", "most_characters": 4, "most_open": 20},
        ).status_code
        == 204
    )
    url = f"/troupes/{post.troupe.id}/between-characters/stopped/{post.bram.id}"
    assert post.troupe.storyteller.client.put(url, json={"reason": "x"}).status_code == 204

    document = post.troupe.storyteller.client.get(f"/troupes/{post.troupe.id}/settings-share")
    assert document.status_code == 200, document.text
    exported = document.json()["document"]
    found = {i["key"]: i["value"] for i in exported["sections"]["between_characters"]}

    assert found == {
        "conversation_rules": {"mode": "approval", "most_characters": 4},
        "letters": {"mode": "open", "allowance": "week", "allowance_count": 5},
    }
    assert "stopped" not in document.text

    # Imported again after a change, it puts both back as they were.
    post.settings(mode="off")
    applied = apply(post.troupe.storyteller, post.troupe.id, exported)
    assert applied.status_code == 200, applied.text
    between = post.troupe.storyteller.client.get(
        f"/troupes/{post.troupe.id}/between-characters"
    ).json()
    assert (between["letters"]["mode"], between["letters"]["allowance_count"]) == ("open", 5)
    assert between["conversations"]["mode"] == "approval"
    assert [s["name"] for s in between["stopped"]] == ["bram"]
