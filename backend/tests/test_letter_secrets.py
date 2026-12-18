"""Secret writing on letters (#1496): with "May use secret writing", awarded from a
downtime where the troupe turned it on, a character adds a part in cipher or invisible
ink beneath what anyone can read, says how it is hidden and names the recipients it
gave the key to. Only those staff say read it: nobody else gets anything of it, in the
letters' answers, notifications, Discord or exports. Staff read it all, and confirm
the key holders or let anyone else who found or broke it read it."""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio.config import get_settings
from tests.test_discord_dms import link, turn_on, waiting
from tests.test_letter_awards import Awarded

SECRET = "The ledger is under the third stone of the crypt."
METHOD = "Lemon juice between the lines; it shows over a candle."


@pytest.fixture
def awarded(client_for: Callable[[], TestClient], session: Session) -> Awarded:
    return Awarded(client_for, session)


def secret_writing(awarded: Awarded, **more: Any) -> Any:
    """Agnes writes to Marcus and Cora, with secret writing, Marcus given the key."""
    values: dict[str, Any] = {
        "to": [awarded.marcus, awarded.cora],
        "secret": SECRET,
        "secret_method": METHOD,
        "secret_keys": [awarded.marcus],
    }
    return awarded.write(**{**values, **more})


def wrote_secret(awarded: Awarded, **more: Any) -> dict[str, Any]:
    response = secret_writing(awarded, **more)
    assert response.status_code == 200, response.text
    return response.json()


def seen(awarded: Awarded, letter: dict[str, Any], person: Any) -> Any:
    response = person.client.get(f"/letters/{letter['id']}")
    assert response.status_code == 200, response.text
    return response


def let_read(awarded: Awarded, letter: dict[str, Any], character: str, how: str) -> Any:
    return awarded.troupe.storyteller.client.put(
        f"/letters/{letter['id']}/secret-readers/{character}", json={"how": how}
    )


def write_award(awarded: Awarded) -> None:
    response = awarded.award(award="secret")
    assert response.status_code == 200, response.text


# --- the award -------------------------------------------------------------------------------


def test_secret_writing_needs_the_troupe_option_and_the_award(awarded: Awarded) -> None:
    awarded.turn_on()
    assert awarded.award(award="secret").status_code == 422
    assert secret_writing(awarded).status_code == 422

    awarded.turn_on(secret_writing=True)
    assert awarded.effects().json()["letter_awards"] == [
        {"kind": "secret", "name": "May use secret writing"}
    ]
    refused = secret_writing(awarded)
    assert refused.status_code == 409
    assert "holds no “May use secret writing” award now" in refused.json()["detail"]

    write_award(awarded)
    assert awarded.awards() == ["secret"]
    [effect] = awarded.effects().json()["applied"]
    assert effect["text"] == "May use secret writing: Agnes Wren, until the next cycle opens"


def test_it_is_written_says_how_it_is_hidden_and_uses_the_award(awarded: Awarded) -> None:
    awarded.turn_on(secret_writing=True)
    write_award(awarded)

    no_method = secret_writing(awarded, secret_method=" ")
    assert no_method.status_code == 422
    assert "Say how the writing is hidden" in no_method.json()["detail"]
    assert secret_writing(awarded, secret="").status_code == 422
    # The key goes only to those the letter is to.
    outsider = secret_writing(awarded, to=[awarded.cora])
    assert outsider.status_code == 422
    assert outsider.json()["detail"] == "Only those the letter is to can be given the key."
    # A draft may be finished later.
    draft = wrote_secret(awarded, send=False, secret="", secret_method="")
    assert (draft["secret"], draft["secret_keys"]) == ("", [awarded.marcus])

    sent = wrote_secret(awarded)
    assert (sent["state"], sent["secret"], sent["secret_method"]) == ("delivered", SECRET, METHOD)
    assert sent["secret_writing"] is True
    # One letter each award.
    assert awarded.awards() == []
    assert secret_writing(awarded).status_code == 409
    [effect] = awarded.effects().json()["applied"]
    assert effect["text"] == "May use secret writing: Agnes Wren (used)"


def test_a_refused_letter_gives_its_award_back(awarded: Awarded) -> None:
    awarded.turn_on(mode="approval", secret_writing=True)
    write_award(awarded)
    sent = wrote_secret(awarded)
    assert sent["state"] == "waiting"
    assert awarded.awards() == []
    assert awarded.act(sent, "refuse", note="Not now.").status_code == 200
    assert awarded.awards() == ["secret"]


# --- withheld from everyone staff haven't marked ----------------------------------------------


def test_nobody_staff_havent_marked_learns_anything_of_it(
    awarded: Awarded, session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "discord_client_id", "123")
    monkeypatch.setattr(settings, "discord_client_secret", "secret")
    monkeypatch.setattr(settings, "discord_bot_token", "token")
    link(session, awarded.bram)
    turn_on(awarded.bram, "letters", content=("letters",))
    awarded.turn_on(secret_writing=True)
    write_award(awarded)

    sent = wrote_secret(awarded)

    # Marcus holds the key, but staff haven't confirmed it: nothing of it reaches him,
    # nor Cora, not even a sign it is there.
    for person, character in ((awarded.bram, awarded.marcus), (awarded.cass, awarded.cora)):
        page = seen(awarded, sent, person)
        assert SECRET not in page.text
        assert METHOD not in page.text
        shown = page.json()
        assert shown["body"] == "Meet me at the docks."
        assert (shown["secret"], shown["secret_method"], shown["secret_writing"]) == (
            None,
            None,
            False,
        )
        assert (shown["secret_keys"], shown["secret_readers"]) == ([], [])
        listed = person.client.get(f"/characters/{character}/letters")
        assert SECRET not in listed.text
        assert listed.json()["received"][0]["secret_writing"] is False
        backup = person.client.get(f"/characters/{character}/backup")
        assert SECRET not in backup.text
    [notice] = waiting(session)
    assert "Meet me at the docks." in (notice.content or "")
    assert SECRET not in (notice.content or "")
    assert SECRET not in notice.summary

    # Agnes reads it, how it is hidden and whom she gave the key to; never who else reads.
    mine = seen(awarded, sent, awarded.troupe.player).json()
    assert (mine["secret"], mine["secret_method"]) == (SECRET, METHOD)
    assert (mine["secret_keys"], mine["secret_readers"]) == ([awarded.marcus], [])
    assert awarded.mine()["sent"][0]["secret_writing"] is True
    [exported] = awarded.troupe.player.client.get(f"/characters/{awarded.agnes}/backup").json()[
        "letters"
    ]
    assert exported["secret"] == SECRET

    # Staff read both parts and the method, and each recipient's standing.
    theirs = seen(awarded, sent, awarded.troupe.storyteller).json()
    assert (theirs["secret"], theirs["secret_method"], theirs["can_let_read"]) == (
        SECRET,
        METHOD,
        True,
    )
    assert theirs["secret_readers"] == [
        {"character_id": awarded.cora, "name": "Cora Lind", "named": False, "how": None},
        {"character_id": awarded.marcus, "name": "Marcus Vale", "named": True, "how": None},
    ]


# --- staff let them read it -----------------------------------------------------------------


def test_staff_confirm_the_key_holder_and_let_one_who_broke_it_read(awarded: Awarded) -> None:
    awarded.turn_on(secret_writing=True)
    write_award(awarded)
    sent = wrote_secret(awarded)

    # Only staff say who reads it, and only of those it is to.
    assert let_read(awarded, sent, awarded.marcus, "key").status_code == 200
    mine = awarded.bram.client.put(
        f"/letters/{sent['id']}/secret-readers/{awarded.marcus}", json={"how": "key"}
    )
    assert mine.status_code == 403
    assert let_read(awarded, sent, awarded.agnes, "found").status_code == 422

    # Marcus reads it now, and hears so; Cora still doesn't.
    marcus = seen(awarded, sent, awarded.bram).json()
    assert (marcus["secret"], marcus["secret_writing"]) == (SECRET, True)
    # How it is hidden stays with Agnes and staff.
    assert marcus["secret_method"] is None
    assert awarded.bell(awarded.bram)[0] == (
        "Marcus Vale can read the secret writing in the letter from Agnes Wren."
    )
    assert seen(awarded, sent, awarded.cass).json()["secret"] is None
    backup = awarded.bram.client.get(f"/characters/{awarded.marcus}/backup").json()
    assert backup["letters"][0]["secret"] == SECRET

    # Cora broke the cipher: staff let her read it too. Agnes never learns of it.
    assert let_read(awarded, sent, awarded.cora, "broke").status_code == 200
    assert seen(awarded, sent, awarded.cass).json()["secret"] == SECRET
    mine_now = seen(awarded, sent, awarded.troupe.player).json()
    assert (mine_now["secret_keys"], mine_now["secret_readers"]) == ([awarded.marcus], [])
    assert not any("secret writing" in b for b in awarded.bell(awarded.troupe.player))
    staff = seen(awarded, sent, awarded.troupe.storyteller).json()["secret_readers"]
    assert [(r["name"], r["named"], r["how"]) for r in staff] == [
        ("Cora Lind", False, "broke"),
        ("Marcus Vale", True, "key"),
    ]
    assert any(
        "let Cora Lind read the secret writing in Agnes Wren's letter “A favour” to Cora"
        " Lind and Marcus Vale, having broken it." in m
        for m in awarded.log()
    )

    # Taken back, she reads it no more; Marcus stays the key holder Agnes named.
    path = f"/letters/{sent['id']}/secret-readers"
    client = awarded.troupe.storyteller.client
    assert client.delete(f"{path}/{awarded.cora}").status_code == 200
    assert seen(awarded, sent, awarded.cass).json()["secret"] is None
    assert client.delete(f"{path}/{awarded.cora}").status_code == 409
    assert client.delete(f"{path}/{awarded.marcus}").status_code == 200
    assert seen(awarded, sent, awarded.bram).json()["secret"] is None
    staff = seen(awarded, sent, awarded.troupe.storyteller).json()["secret_readers"]
    assert [(r["name"], r["named"], r["how"]) for r in staff] == [
        ("Cora Lind", False, None),
        ("Marcus Vale", True, None),
    ]

    # A letter without secret writing has none to read.
    plain = awarded.wrote(subject="Plain")
    assert let_read(awarded, plain, awarded.marcus, "found").status_code == 409


def test_confirmed_before_delivery_the_key_holder_reads_it_as_it_arrives_and_on_discord(
    awarded: Awarded, session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "discord_client_id", "123")
    monkeypatch.setattr(settings, "discord_client_secret", "secret")
    monkeypatch.setattr(settings, "discord_bot_token", "token")
    link(session, awarded.bram, "4242")
    link(session, awarded.cass, "4343")
    turn_on(awarded.bram, "letters", content=("letters",))
    turn_on(awarded.cass, "letters", content=("letters",))
    awarded.turn_on(delivery="by_hand", secret_writing=True)
    write_award(awarded)
    sent = wrote_secret(awarded)
    assert sent["state"] == "queued"

    assert let_read(awarded, sent, awarded.marcus, "key").status_code == 200
    # Not delivered yet: no word of it.
    assert awarded.bell(awarded.bram) == []
    assert awarded.act(sent, "deliver").status_code == 200

    notices = {str(n.user_id): n for n in waiting(session)}
    assert SECRET in (notices[awarded.bram.id].content or "")
    assert SECRET not in (notices[awarded.cass.id].content or "")
    assert METHOD not in (notices[awarded.bram.id].content or "")
