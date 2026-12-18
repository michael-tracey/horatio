"""Forged letters (#1495): with "May forge a letter", awarded from a downtime where the
troupe turned forgery on, a character writes as another character of the troupe,
saying how it is forged. Its recipients see the forged name and seal; the forged
character never sees it, nor hears of it; staff always see the truth, and approve
every one first. A recipient has a letter examined as a downtime action, and what
staff find shows on the letter for that character alone."""

import uuid
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import letters
from horatio.config import get_settings
from horatio.models import Character, Letter
from tests.test_api_downtimes import my_downtime, question_id, save
from tests.test_api_feeding import submit
from tests.test_discord_dms import link, turn_on, waiting
from tests.test_letter_awards import Awarded

HOW = "A scribe copied Cora's hand from her letters to the Prince; the seal is cast from wax."
BODY = "Bring the ledger to the docks at midnight. Tell no one."
# Cora's signet, of her own choosing.
LILY = {"initial": "L", "style": "gothic", "wax": "black"}


class Forged(Awarded):
    """Agnes's downtime asked to forge a letter; Cora's signet is her own choosing."""

    def turn_on(self, **values: Any) -> None:
        super().turn_on(**values)
        chosen = self.troupe.storyteller.client.put(f"/characters/{self.cora}/signet", json=LILY)
        assert chosen.status_code < 300, chosen.text

    def forge(self, how: str = HOW, **more: Any) -> Any:
        return self.write(forged_as=self.cora, forged_how=how, body=BODY, **more)

    def forged(self, **more: Any) -> dict[str, Any]:
        response = self.forge(**more)
        assert response.status_code == 200, response.text
        return response.json()

    def ready(self, **settings: Any) -> None:
        """Forgery on, and Agnes awarded it."""
        self.turn_on(forgery=True, **settings)
        self.awarded_forge()

    def awarded_forge(self) -> dict[str, Any]:
        response = self.award(award="forge")
        assert response.status_code == 200, response.text
        return response.json()

    def letter(self, letter: dict[str, Any], person: Any) -> Any:
        return person.client.get(f"/letters/{letter['id']}")


@pytest.fixture
def forged(client_for: Callable[[], TestClient], session: Session) -> Forged:
    return Forged(client_for, session)


# --- the award --------------------------------------------------------------------------------


def test_forging_needs_the_troupe_option_and_the_award(forged: Forged) -> None:
    forged.turn_on()
    assert forged.effects().json()["letter_awards"] == []
    assert forged.forge().status_code == 422

    forged.turn_on(forgery=True)
    assert forged.effects().json()["letter_awards"] == [
        {"kind": "forge", "name": "May forge a letter"}
    ]
    missing = forged.forge()
    assert missing.status_code == 409
    assert "holds no “May forge a letter” award" in missing.json()["detail"]

    applied = forged.awarded_forge()["applied"]
    assert [a["text"] for a in applied] == [
        "May forge a letter: Agnes Wren, until the next cycle opens"
    ]
    assert forged.awards() == ["forge"]
    forged.forged()
    # Good for one letter.
    assert forged.awards() == []
    assert forged.forge().status_code == 409


def test_a_forgery_is_checked_as_it_is_written(forged: Forged) -> None:
    forged.ready(aliases=True)

    itself = forged.write(forged_as=forged.agnes, forged_how=HOW)
    assert itself.status_code == 422
    assert "can't forge a letter as themselves" in itself.json()["detail"]
    to_them = forged.forge(to=[forged.marcus, forged.cora])
    assert to_them.status_code == 422
    assert "can't go to them" in to_them.json()["detail"]
    unsigned = forged.forge(signature="unsigned")
    assert unsigned.status_code == 422
    assert "signed as Cora Lind" in unsigned.json()["detail"]
    no_how = forged.forge(how="  ")
    assert no_how.status_code == 422
    assert "Say how the letter is forged" in no_how.json()["detail"]

    # A draft keeps it without saying how, until it is sent.
    draft = forged.forged(how="", send=False)
    assert (draft["forged_as"], draft["state"]) == ("Cora Lind", "draft")
    assert forged.awards() == ["forge"]

    # Cora gone before it's sent, it never goes as Agnes's own.
    later = forged.forged(send=False)
    forged.session.get_one(Letter, uuid.UUID(later["id"])).forged_as_id = None
    forged.session.flush()
    gone = forged.act(later, "send", forged.troupe.player)
    assert gone.status_code == 409
    assert "Cora Lind, whom it is forged as, is gone" in gone.json()["detail"]


# --- staff approve every one -------------------------------------------------------------------


def test_it_can_t_skip_approval_and_staff_see_the_truth(forged: Forged) -> None:
    # The troupe's letters go at once, with no approval; a forgery waits all the same.
    forged.ready()

    sent = forged.forged()

    assert sent["state"] == "waiting"
    assert forged.mine(forged.bram, forged.marcus)["received"] == []
    assert forged.act(sent, "deliver").status_code == 409
    [waiting_row] = forged.staff()["waiting"]
    assert (waiting_row["sender_name"], waiting_row["forged_as"]) == ("Agnes Wren", "Cora Lind")
    assert waiting_row["forged_how"] == HOW
    assert forged.bell(forged.troupe.storyteller) == [
        "Agnes Wren forged a letter as Cora Lind to Marcus Vale: it waits for your approval."
    ]
    # Agnes sees what she did.
    [mine] = forged.mine()["waiting"]
    assert (mine["sender_name"], mine["forged_as"], mine["forged_how"]) == (
        "Agnes Wren",
        "Cora Lind",
        HOW,
    )

    # Refused, it gives the award back.
    assert forged.act(sent, "refuse", note="Too soon.").status_code == 200
    assert forged.awards() == ["forge"]

    again = forged.forged()
    approved = forged.act(again, "approve")
    assert approved.json()["state"] == "delivered"
    staff_view = forged.letter(again, forged.troupe.storyteller).json()
    assert (staff_view["sender_name"], staff_view["sender_id"]) == ("Agnes Wren", forged.agnes)
    assert (staff_view["forged_as"], staff_view["forged_how"]) == ("Cora Lind", HOW)
    assert any(
        "approved Agnes Wren's letter “A favour”, forged as Cora Lind, to Marcus Vale" in m
        for m in forged.log()
    )


# --- its recipient, and the character it is forged as -------------------------------------


def test_the_recipient_sees_the_forged_name_and_seal_and_cora_nothing(
    forged: Forged, session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "discord_client_id", "123")
    monkeypatch.setattr(settings, "discord_client_secret", "secret")
    monkeypatch.setattr(settings, "discord_bot_token", "token")
    link(session, forged.bram, "4242")
    link(session, forged.cass, "4343")
    turn_on(forged.bram, "letters", content=("letters",))
    turn_on(forged.cass, "letters", content=("letters",))
    forged.ready()

    sent = forged.forged()
    forged.act(sent, "approve")

    # Marcus reads a letter from Cora, under her seal, as one from her would look.
    theirs = forged.letter(sent, forged.bram).json()
    assert (theirs["sender_name"], theirs["sender_id"]) == ("Cora Lind", forged.cora)
    assert theirs["seal"] == LILY
    assert (theirs["forged_as"], theirs["forged_how"]) == (None, None)
    assert theirs["reply_as"][0]["id"] == forged.marcus
    [received] = forged.mine(forged.bram, forged.marcus)["received"]
    assert (received["sender_name"], received["sender_id"]) == ("Cora Lind", forged.cora)
    assert forged.bell(forged.bram) == ["A letter arrived for Marcus Vale from Cora Lind."]
    [notice] = waiting(session)
    assert "Agnes" not in notice.summary + (notice.content or "")
    assert "**From:** Cora Lind" in (notice.content or "")
    assert HOW not in (notice.content or "")

    # Cora's player never sees it, nor hears of it.
    assert forged.letter(sent, forged.cass).status_code == 404
    cora = forged.mine(forged.cass, forged.cora)
    assert (cora["received"], cora["sent"], cora["waiting"]) == ([], [], [])
    assert forged.bell(forged.cass) == []

    # The seal is the one pressed as it went: Cora changing hers later doesn't reach it.
    changed = forged.cass.client.put(f"/characters/{forged.cora}/signet", json={"wax": "gold"})
    assert changed.status_code < 300, changed.text
    assert forged.letter(sent, forged.bram).json()["seal"] == LILY


# --- examining a letter -------------------------------------------------------------------


def examine(forged: Forged, letter_id: str, body: str = "Is this really Cora's hand?") -> Any:
    form = my_downtime(forged.bram, forged.marcus).json()
    general = question_id(form, "Downtime action")
    answer = {
        "question_id": general,
        "slot": 1,
        "body": body,
        "structured": {"keyword": "examine_letter", "letter_id": letter_id},
    }
    return save(forged.bram, forged.marcus, [answer])


def offered_keys(forged: Forged) -> list[str]:
    form = my_downtime(forged.bram, forged.marcus).json()
    return form["question_keywords"][question_id(form, "Downtime action")]


def test_examining_takes_a_downtime_action_and_shows_only_to_the_examiner(
    forged: Forged,
) -> None:
    forged.turn_on()
    assert "examine_letter" not in offered_keys(forged)

    forged.ready()
    sent = forged.forged()
    forged.act(sent, "approve")
    other = forged.wrote(forged.troupe.player, to=[forged.cora], subject="Not to Marcus")

    assert "examine_letter" in offered_keys(forged)
    form = my_downtime(forged.bram, forged.marcus).json()
    assert [(lt["id"], lt["sender_name"]) for lt in form["letters"]] == [(sent["id"], "Cora Lind")]
    # Only a letter Marcus holds.
    refused = examine(forged, other["id"])
    assert refused.status_code == 422
    assert "choose a letter your character holds" in refused.json()["detail"]
    saved = examine(forged, sent["id"])
    assert saved.status_code == 200, saved.text
    submit(forged.bram, forged.marcus)

    responses = forged.troupe.storyteller.client.get(f"/cycles/{forged.cycle['id']}/responses")
    found = next(r for r in responses.json() if r["answer"] == "Is this really Cora's hand?")
    assert "Letter: “A favour”, from Cora Lind" in found["keyword_details"]
    effects_url = f"/responses/{found['id']}/effects"
    effects = forged.troupe.storyteller.client.get(effects_url).json()
    assert effects["examining"] == {
        "letter_id": sent["id"],
        "subject": "A favour",
        "shown_sender": "Cora Lind",
        "sender_name": "Agnes Wren",
        "forged_as": "Cora Lind",
        "found": False,
    }

    # Staff find who really wrote it.
    applied = forged.troupe.storyteller.client.post(
        effects_url, json={"kind": "letter_examined", "finding": "writer"}
    )
    assert applied.status_code == 200, applied.text
    assert [a["text"] for a in applied.json()["applied"]] == [
        "Examining “A favour” (Marcus Vale): It's a forgery, written by Agnes Wren."
    ]
    assert applied.json()["examining"]["found"] is True
    again = forged.troupe.storyteller.client.post(
        effects_url, json={"kind": "letter_examined", "finding": "nothing"}
    )
    assert again.status_code == 409

    # Marcus reads what was found on the letter; Agnes, its writer, doesn't, nor Cora.
    theirs = forged.letter(sent, forged.bram).json()
    assert theirs["examined"] == [
        {
            "character_name": "Marcus Vale",
            "finding": "writer",
            "words": "It's a forgery, written by Agnes Wren.",
        }
    ]
    assert forged.letter(sent, forged.troupe.player).json()["examined"] == []
    assert forged.letter(sent, forged.cass).status_code == 404
    assert len(forged.letter(sent, forged.troupe.storyteller).json()["examined"]) == 1

    # Taken back, it's gone.
    effect_id = applied.json()["applied"][0]["id"]
    removed = forged.troupe.storyteller.client.delete(f"{effects_url}/{effect_id}")
    assert removed.status_code == 200, removed.text
    assert forged.letter(sent, forged.bram).json()["examined"] == []

    # "A forgery" only of one that is.
    plain = forged.troupe.storyteller.client.post(
        effects_url, json={"kind": "letter_examined", "finding": "forgery"}
    )
    assert plain.status_code == 200, plain.text
    assert forged.letter(sent, forged.bram).json()["examined"][0]["words"] == "It's a forgery."


def test_a_genuine_letter_can_t_be_found_a_forgery(forged: Forged) -> None:
    forged.turn_on(forgery=True)
    genuine = forged.wrote(subject="Truly mine")
    assert examine(forged, genuine["id"], "Check Agnes's letter").status_code == 200
    submit(forged.bram, forged.marcus)
    responses = forged.troupe.storyteller.client.get(f"/cycles/{forged.cycle['id']}/responses")
    found = next(r for r in responses.json() if r["answer"] == "Check Agnes's letter")
    effects_url = f"/responses/{found['id']}/effects"

    wrong = forged.troupe.storyteller.client.post(
        effects_url, json={"kind": "letter_examined", "finding": "forgery"}
    )
    assert wrong.status_code == 422
    assert (
        forged.troupe.narrator.client.post(
            effects_url, json={"kind": "letter_examined", "finding": "nothing"}
        ).status_code
        == 403
    )
    right = forged.troupe.storyteller.client.post(
        effects_url, json={"kind": "letter_examined", "finding": "nothing"}
    )
    assert right.status_code == 200, right.text
    words = forged.letter(genuine, forged.bram).json()["examined"][0]["words"]
    assert words == "Nothing out of the ordinary was found."


def test_a_forged_letter_burns_like_any_other_and_tells_nobody(forged: Forged) -> None:
    forged.ready(burning=True)
    sent = forged.forged()
    forged.act(sent, "approve")
    agnes_bell, cass_bell = forged.bell(forged.troupe.player), forged.bell(forged.cass)
    assert [lt["id"] for lt in my_downtime(forged.bram, forged.marcus).json()["letters"]] == [
        sent["id"]
    ]

    burned = forged.bram.client.post(
        f"/letters/{sent['id']}/burn", json={"character_id": forged.marcus}
    )
    assert burned.status_code == 204, burned.text

    # Gone for Marcus, and from what he can have examined.
    assert forged.letter(sent, forged.bram).status_code == 404
    assert my_downtime(forged.bram, forged.marcus).json()["letters"] == []
    # Neither Agnes nor Cora hears of it; staff still see the truth.
    assert forged.bell(forged.troupe.player) == agnes_bell
    assert forged.bell(forged.cass) == cass_bell
    assert forged.letter(sent, forged.cass).status_code == 404
    staff_view = forged.letter(sent, forged.troupe.storyteller).json()
    assert (staff_view["sender_name"], staff_view["forged_as"]) == ("Agnes Wren", "Cora Lind")


# --- with secret writing (#1496) -----------------------------------------------------------


def test_a_forgery_s_secret_writing_is_read_by_its_real_writer_never_the_forged(
    forged: Forged,
) -> None:
    secret = "The ledger is under the third stone."
    forged.ready(secret_writing=True)
    assert forged.award(award="secret").status_code == 200
    sent = forged.forged(
        secret=secret, secret_method="Lemon juice between the lines.", secret_keys=[forged.marcus]
    )
    forged.act(sent, "approve")

    # The sender's side that always reads it is Agnes, who really wrote it.
    agnes = forged.letter(sent, forged.troupe.player).json()
    assert (agnes["secret"], agnes["secret_writing"]) == (secret, True)
    row = forged.session.get_one(Letter, uuid.UUID(sent["id"]))
    assert letters.secret_read_by(
        forged.session, row, forged.session.get_one(Character, uuid.UUID(forged.agnes))
    )
    assert not letters.secret_read_by(
        forged.session, row, forged.session.get_one(Character, uuid.UUID(forged.cora))
    )
    # Cora's player gets nothing of it, nor does Marcus until staff say.
    assert forged.letter(sent, forged.cass).status_code == 404
    marcus = forged.letter(sent, forged.bram).json()
    assert (marcus["secret"], marcus["secret_writing"]) == (None, False)

    let = forged.troupe.storyteller.client.put(
        f"/letters/{sent['id']}/secret-readers/{forged.marcus}", json={"how": "key"}
    )
    assert let.status_code == 200, let.text
    marcus = forged.letter(sent, forged.bram).json()
    assert (marcus["secret"], marcus["sender_name"]) == (secret, "Cora Lind")
    assert "Marcus Vale can read the secret writing in the letter from Cora Lind." in forged.bell(
        forged.bram
    )
    assert forged.bell(forged.cass) == []
