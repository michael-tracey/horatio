"""Letter awards and hidden letters (#1494): storytellers award a character a power
over letters from its downtime response, where the troupe turned it on, good for one
letter until the troupe's next cycle opens. With "May hide a letter" the character
hides one away, to be delivered on a date or when staff say, saying how it is hidden;
nothing of it reaches its recipients, nor Discord, before then. Staff deliver it,
change when it goes, or end it."""

from collections.abc import Callable
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import letters
from horatio.config import get_settings
from tests.api_helpers import Person
from tests.test_api_downtimes import my_downtime, new_cycle, open_cycle, question_id, save
from tests.test_api_feeding import submit
from tests.test_discord_dms import link, turn_on, waiting
from tests.test_letters import Post

ANSWER = "Hide a letter for Marcus behind the altar"
HOW = "Under a loose stone behind the altar; Father Tomas hands it on."


class Awarded(Post):
    """A troupe with letters, a cycle open, and Agnes's downtime asking to hide a
    letter."""

    def __init__(self, client_for: Callable[[], TestClient], session: Session) -> None:
        super().__init__(client_for, session)
        self.cycle = open_cycle(self.troupe, new_cycle(self.troupe))
        form = my_downtime(self.troupe.player, self.agnes).json()
        general = question_id(form, "Downtime action")
        answers = [{"question_id": general, "slot": 1, "body": ANSWER}]
        assert save(self.troupe.player, self.agnes, answers).status_code == 200
        submit(self.troupe.player, self.agnes)

    def response(self) -> str:
        found = self.troupe.storyteller.client.get(f"/cycles/{self.cycle['id']}/responses")
        return str(next(r["id"] for r in found.json() if r["answer"] == ANSWER))

    def effects(self, person: Person | None = None) -> Any:
        return (person or self.troupe.storyteller).client.get(
            f"/responses/{self.response()}/effects"
        )

    def award(self, person: Person | None = None, award: str = "hide") -> Any:
        return (person or self.troupe.storyteller).client.post(
            f"/responses/{self.response()}/effects", json={"kind": "letter_award", "award": award}
        )

    def awarded(self) -> dict[str, Any]:
        response = self.award()
        assert response.status_code == 200, response.text
        return response.json()

    def awards(self) -> list[str]:
        return self.mine()["troupes"][0]["awards"]

    def hide(self, trigger: str = "staff", how: str = HOW, **more: Any) -> Any:
        return self.write(hidden=trigger, hidden_how=how, **more)

    def hid(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
        response = self.hide(*args, **kwargs)
        assert response.status_code == 200, response.text
        return response.json()

    def queued(self) -> list[dict[str, Any]]:
        return self.staff()["queued"]


@pytest.fixture
def awarded(client_for: Callable[[], TestClient], session: Session) -> Awarded:
    return Awarded(client_for, session)


# --- the award -------------------------------------------------------------------------------


def test_staff_award_it_from_a_downtime_only_where_the_troupe_turned_it_on(
    awarded: Awarded,
) -> None:
    awarded.turn_on()
    assert awarded.effects().json()["letter_awards"] == []
    off = awarded.award()
    assert off.status_code == 422
    assert "doesn't award “May hide a letter”" in off.json()["detail"]

    awarded.turn_on(hidden=True)
    assert awarded.effects().json()["letter_awards"] == [
        {"kind": "hide", "name": "May hide a letter"}
    ]
    assert awarded.award(awarded.troupe.narrator).status_code == 403
    assert awarded.awards() == []
    applied = awarded.awarded()["applied"]
    assert [a["text"] for a in applied] == [
        "May hide a letter: Agnes Wren, until the next cycle opens"
    ]
    assert awarded.awards() == ["hide"]
    # Once from each response.
    assert awarded.award().status_code == 409
    assert any(
        "applied May hide a letter (until the next cycle opens) to Agnes Wren" in m
        for m in awarded.log()
    )
    # Nobody else holds it.
    assert awarded.mine(awarded.bram, awarded.marcus)["troupes"][0]["awards"] == []

    # Taken back, it's gone.
    removed = awarded.troupe.storyteller.client.delete(
        f"/responses/{awarded.response()}/effects/{applied[0]['id']}"
    )
    assert removed.status_code == 200, removed.text
    assert removed.json()["applied"] == []
    assert awarded.awards() == []


def test_the_award_lapses_unused_when_the_next_cycle_opens(awarded: Awarded) -> None:
    awarded.turn_on(hidden=True)
    awarded.awarded()
    draft = awarded.hid(send=False)

    awarded.troupe.storyteller.client.post(f"/cycles/{awarded.cycle['id']}/close")
    open_cycle(awarded.troupe, new_cycle(awarded.troupe))

    assert awarded.awards() == []
    [shown] = awarded.effects().json()["applied"]
    assert shown["text"] == "May hide a letter: Agnes Wren (lapsed)"
    assert awarded.hide().status_code == 409
    # A draft hidden while it held one can't go hidden now.
    refused = awarded.act(draft, "send", awarded.troupe.player)
    assert refused.status_code == 409
    assert "holds no “May hide a letter” award now" in refused.json()["detail"]


# --- writing one -----------------------------------------------------------------------------


def test_a_hidden_letter_needs_the_award_and_says_how_it_is_hidden(awarded: Awarded) -> None:
    awarded.turn_on(hidden=True)
    assert awarded.hide().status_code == 409

    awarded.awarded()
    no_how = awarded.hide(how="  ")
    assert no_how.status_code == 422
    assert no_how.json()["detail"] == "Say how the letter is hidden: where it is, who holds it."
    past = (letters.now() - timedelta(days=1)).isoformat()
    assert awarded.hide("date", hidden_until=past).status_code == 422
    assert awarded.hide("date").status_code == 422
    # A draft may say how later.
    draft = awarded.hid(send=False, how="")
    assert draft["hidden"] == "staff"

    sent = awarded.hid()
    assert (sent["state"], sent["hidden"], sent["hidden_how"]) == ("queued", "staff", HOW)
    # The award went on it: one letter each.
    assert awarded.awards() == []
    assert awarded.hide().status_code == 409
    assert awarded.act(draft, "send", awarded.troupe.player).status_code == 409
    [effect] = awarded.effects().json()["applied"]
    assert effect["text"] == "May hide a letter: Agnes Wren (used)"
    taken = awarded.troupe.storyteller.client.delete(
        f"/responses/{awarded.response()}/effects/{effect['id']}"
    )
    assert taken.status_code == 409


def test_a_refused_hidden_letter_gives_its_award_back(awarded: Awarded) -> None:
    awarded.turn_on(mode="approval", hidden=True)
    awarded.awarded()
    first = awarded.hid()
    assert first["state"] == "waiting"
    assert awarded.awards() == []
    assert awarded.act(first, "refuse", note="Not like this.").status_code == 200
    assert awarded.awards() == ["hide"]

    # Approved, it waits hidden: approval doesn't send it.
    second = awarded.hid()
    approved = awarded.act(second, "approve")
    assert approved.status_code == 200, approved.text
    assert approved.json()["state"] == "queued"
    assert awarded.mine(awarded.bram, awarded.marcus)["received"] == []


# --- before release, nothing reaches its recipients ------------------------------------------


def test_nothing_of_it_reaches_its_recipient_before_staff_deliver_it(
    awarded: Awarded, session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "discord_client_id", "123")
    monkeypatch.setattr(settings, "discord_client_secret", "secret")
    monkeypatch.setattr(settings, "discord_bot_token", "token")
    link(session, awarded.bram)
    turn_on(awarded.bram, "letters", content=("letters",))
    awarded.turn_on(hidden=True)
    awarded.awarded()

    sent = awarded.hid(subject="When I am gone", body="The ledger is yours.")

    # Delivered at once is the troupe's way, but a hidden letter waits for staff.
    assert sent["state"] == "queued"
    assert awarded.bell(awarded.bram) == []
    assert waiting(session) == []
    assert awarded.mine(awarded.bram, awarded.marcus)["received"] == []
    assert awarded.bram.client.get(f"/letters/{sent['id']}").status_code == 404
    assert awarded.deliver_due(timedelta(days=400)) == 0
    everything = awarded.troupe.storyteller.client.post(
        f"/troupes/{awarded.troupe.id}/letters/deliver"
    )
    assert everything.json() == {"delivered": 0}

    # Staff see it in the queue, with its trigger and how it's hidden; so does Agnes.
    [queued] = awarded.queued()
    assert (queued["goes_out"], queued["goes_out_at"]) == ("hidden", None)
    assert (queued["hidden"], queued["hidden_how"]) == ("staff", HOW)
    [mine] = awarded.mine()["waiting"]
    assert mine["hidden_how"] == HOW
    staff_view = awarded.troupe.storyteller.client.get(f"/letters/{sent['id']}").json()
    assert (staff_view["can_deliver"], staff_view["can_end"]) == (True, True)

    # Staff deliver it: now it arrives, as any letter, and says nothing of being hidden.
    delivered = awarded.act(sent, "deliver")
    assert delivered.json()["state"] == "delivered"
    assert awarded.bell(awarded.bram) == ["A letter arrived for Marcus Vale from Agnes Wren."]
    [notice] = waiting(session)
    assert HOW not in notice.summary
    assert HOW not in (notice.content or "")
    theirs = awarded.bram.client.get(f"/letters/{sent['id']}").json()
    assert theirs["body"] == "The ledger is yours."
    assert (theirs["hidden"], theirs["hidden_until"], theirs["hidden_how"]) == (None, None, None)
    [received] = awarded.mine(awarded.bram, awarded.marcus)["received"]
    assert received["hidden_how"] is None


def test_on_a_date_it_goes_on_its_own_whatever_the_delivery(awarded: Awarded) -> None:
    awarded.turn_on(delivery="by_hand", hidden=True)
    awarded.awarded()
    on = letters.now() + timedelta(days=2)

    sent = awarded.hid("date", hidden_until=on.isoformat())

    [queued] = awarded.queued()
    assert queued["goes_out"] == "hidden"
    assert queued["goes_out_at"] is not None
    assert awarded.deliver_due(timedelta(days=1)) == 0
    assert awarded.mine(awarded.bram, awarded.marcus)["received"] == []
    assert awarded.deliver_due(timedelta(days=3)) == 1
    [received] = awarded.mine(awarded.bram, awarded.marcus)["received"]
    assert received["id"] == sent["id"]


# --- staff ------------------------------------------------------------------------------------


def test_staff_change_when_it_goes_or_end_it(awarded: Awarded) -> None:
    awarded.turn_on(hidden=True)
    awarded.awarded()
    sent = awarded.hid()
    path = f"/letters/{sent['id']}/hidden"
    on = letters.now() + timedelta(days=5)

    assert awarded.bram.client.put(path, json={"trigger": "date"}).status_code == 404
    assert awarded.troupe.storyteller.client.put(path, json={"trigger": "date"}).status_code == 422
    changed = awarded.troupe.storyteller.client.put(
        path, json={"trigger": "date", "until": on.isoformat()}
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["hidden"] == "date"
    assert any(
        "set Agnes Wren's letter “A favour” to Marcus Vale, hidden, to go on " in m
        for m in awarded.log()
    )
    [queued] = awarded.queued()
    assert (queued["goes_out"], queued["goes_out_at"] is not None) == ("hidden", True)
    assert awarded.deliver_due(timedelta(days=4)) == 0
    assert awarded.deliver_due(timedelta(days=6)) == 1

    # Delivered, it can't be ended or changed.
    assert awarded.act(sent, "end", note="Too late.").status_code == 409
    again = awarded.troupe.storyteller.client.put(path, json={"trigger": "staff"})
    assert again.status_code == 409

    other = awarded.write(subject="Plain")
    assert awarded.act(other.json(), "end").status_code == 409


def test_staff_end_a_hidden_letter_and_it_is_never_delivered(awarded: Awarded) -> None:
    awarded.turn_on(allowance="cycle", allowance_count=2, hidden=True)
    awarded.awarded()
    sent = awarded.hid()

    ended = awarded.act(sent, "end", note="Father Tomas burned it.")

    assert ended.status_code == 200, ended.text
    assert ended.json()["state"] == "ended"
    assert awarded.bell(awarded.troupe.player)[0] == (
        "Agnes Wren's hidden letter “A favour” will never be delivered. The storytellers"
        " said: Father Tomas burned it."
    )
    assert any(
        "ended Agnes Wren's letter “A favour” to Marcus Vale, hidden: it will never be"
        " delivered (Father Tomas burned it.)." in m
        for m in awarded.log()
    )
    # Its letter and its award aren't given back.
    assert awarded.mine()["troupes"][0]["allowance"] == "1 of 2 letters left this cycle"
    assert awarded.awards() == []
    assert [e["id"] for e in awarded.staff()["ended"]] == [sent["id"]]
    assert awarded.deliver_due(timedelta(days=400)) == 0
    assert awarded.mine(awarded.bram, awarded.marcus)["received"] == []
    assert awarded.act(sent, "deliver").status_code == 409


def test_a_hidden_letter_can_be_burned_only_once_delivered(awarded: Awarded) -> None:
    """Burning (#1498) treats a hidden letter as any other, once it is out: before, its
    recipient has nothing to burn."""
    awarded.turn_on(hidden=True, burning=True)
    awarded.awarded()
    sent = awarded.hid()

    burn = f"/letters/{sent['id']}/burn"
    early = awarded.bram.client.post(burn, json={"character_id": awarded.marcus})
    assert early.status_code == 404
    assert awarded.act(sent, "deliver").status_code == 200
    seen = awarded.bram.client.get(f"/letters/{sent['id']}").json()
    assert [c["name"] for c in seen["burn_as"]] == ["Marcus Vale"]

    burned = awarded.bram.client.post(burn, json={"character_id": awarded.marcus})

    assert burned.status_code == 204, burned.text
    assert awarded.mine(awarded.bram, awarded.marcus)["received"] == []
    assert awarded.bell(awarded.bram) == []
    # Staff still read it, burned, and how it was hidden.
    staff = awarded.troupe.storyteller.client.get(f"/letters/{sent['id']}").json()
    assert staff["hidden_how"] == HOW
    assert [r["burned_at"] is not None for r in staff["recipients"]] == [True]
