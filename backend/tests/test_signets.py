"""A character's signet (#1475): the seal on its letters, with a default from its name;
offered only where its troupe uses letters, changed by its player and the troupe's
running staff; in its export and import; and its Computer rating, for the sending
animation."""

import uuid
from collections.abc import Callable
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import signets
from horatio.models import Character, Letter
from tests.test_api_character_backup import imported
from tests.test_api_sect_status import logged, put_trait
from tests.test_letter_touches import alias
from tests.test_letters import Post


@pytest.fixture
def post(client_for: Callable[[], TestClient], session: Session) -> Post:
    return Post(client_for, session)


def choose(post: Post, person: Any = None, character: str | None = None, **chosen: Any) -> Any:
    return (person or post.troupe.player).client.put(
        f"/characters/{character or post.agnes}/signet", json=chosen
    )


def test_the_default_signet_is_the_first_letter_of_the_name() -> None:
    assert signets.default_initial("agnes Wren") == "A"
    assert signets.default_initial("“Doc” Holloway") == "D"
    assert signets.default_initial("1999") is None
    agnes = Character(name="Agnes Wren", signet={})
    assert signets.of(agnes) == signets.Signet(
        initial="A", style="decorative", wax="red", default=True
    )


def test_a_signet_is_offered_only_where_the_troupe_uses_letters(post: Post) -> None:
    mine = post.mine()
    assert mine["signet"] == {"initial": "A", "style": "decorative", "wax": "red", "default": True}
    assert mine["can_change_signet"] is False
    refused = choose(post, initial="W")
    assert refused.status_code == 403
    assert "uses letters" in refused.json()["detail"]

    post.turn_on()
    assert post.mine()["can_change_signet"] is True
    response = choose(post, initial="w", style="gothic", wax="navy")
    assert response.status_code == 200, response.text
    assert response.json() == {"initial": "W", "style": "gothic", "wax": "navy", "default": False}
    assert post.mine()["signet"]["initial"] == "W"
    [event] = logged(post.session, post.agnes, "letter.signet")
    assert event | {} == {
        "character_name": "Agnes Wren",
        "initial": "W",
        "style": "gothic",
        "wax": "navy",
    }

    # Turned off again, it is kept, but not offered.
    post.settings(mode="off")
    mine = post.mine()
    assert mine["signet"]["initial"] == "W"
    assert mine["can_change_signet"] is False


def test_its_player_and_running_staff_change_it_and_nobody_else(post: Post) -> None:
    post.turn_on()
    assert choose(post, post.bram, wax="black").status_code in (403, 404)
    assert choose(post, post.troupe.storyteller, wax="black").status_code == 200
    assert choose(post, post.troupe.assistant, wax="gold").status_code == 200
    assert post.mine()["signet"]["wax"] == "gold"


def test_choosing_the_defaults_again_keeps_nothing(post: Post, session: Session) -> None:
    post.turn_on()
    choose(post, initial="Q", wax="green")
    response = choose(post, initial="A", style="decorative", wax="red")
    assert response.json()["default"] is True
    character = session.get(Character, uuid.UUID(post.agnes))
    assert character is not None
    session.refresh(character)
    assert character.signet == {}
    # A follows the name when it changes.
    assert choose(post).json()["default"] is True


def test_an_initial_is_one_letter_and_the_style_and_wax_from_the_lists(post: Post) -> None:
    post.turn_on()
    assert choose(post, initial="AB").status_code == 422
    assert choose(post, initial="7").status_code == 422
    assert choose(post, style="comic").status_code == 422
    assert choose(post, wax="orange").status_code == 422


def test_a_letter_comes_sealed_with_its_senders_signet_and_opens_unread_once(
    post: Post, session: Session
) -> None:
    """#1477: the seal those it came to see, and `unread` true only the first time one it
    came to opens it, so the opening plays once and never for the troupe's staff."""
    post.turn_on()
    choose(post, initial="W", style="gothic", wax="navy")
    sent = post.wrote()
    seal = {"initial": "W", "style": "gothic", "wax": "navy"}
    assert sent["seal"] == seal

    staff = post.troupe.storyteller.client.get(f"/letters/{sent['id']}").json()
    assert (staff["seal"], staff["unread"]) == (seal, False)
    first = post.bram.client.get(f"/letters/{sent['id']}").json()
    assert (first["seal"], first["unread"]) == (seal, True)
    assert post.bram.client.get(f"/letters/{sent['id']}").json()["unread"] is False

    # Under an alias (#1474), the alias's initial in the default style and wax; unsigned, a
    # plain seal: never her own.
    post.turn_on(aliases=True)
    alias(post, post.agnes, "Lady Ashcombe")
    masked = post.wrote(signature="alias", alias="Lady Ashcombe")
    assert post.bram.client.get(f"/letters/{masked['id']}").json()["seal"] == {
        "initial": "L",
        "style": "decorative",
        "wax": "red",
    }
    unsigned = post.wrote(signature="unsigned")
    assert post.bram.client.get(f"/letters/{unsigned['id']}").json()["seal"] == {
        "initial": None,
        "style": "decorative",
        "wax": "red",
    }

    # A sender since gone: the default seal of the name it went under.
    gone = Letter(sender_id=None, sender_name="“Doc” Holloway")
    assert signets.seal_of(session, gone) == signets.Seal(
        initial="D", style="decorative", wax="red"
    )


def test_a_letter_keeps_the_seal_it_was_sent_with(post: Post, session: Session) -> None:
    """#1491: a change to the signet reaches the letters sent after it, never those
    before, for its recipient, staff and its sender alike; a letter waiting for its
    courier was sealed as it was sent, not as it is delivered."""
    post.turn_on(delivery="delay", delay_hours=1)
    choose(post, initial="W", style="gothic", wax="navy")
    sent = post.wrote()
    assert sent["state"] == "queued"
    old = {"initial": "W", "style": "gothic", "wax": "navy"}
    choose(post, initial="R", style="roman", wax="purple")
    assert post.deliver_due(timedelta(hours=2)) == 1

    for person in (post.bram, post.troupe.storyteller, post.troupe.player):
        assert person.client.get(f"/letters/{sent['id']}").json()["seal"] == old
    later = post.wrote()
    assert later["seal"] == {"initial": "R", "style": "roman", "wax": "purple"}


def test_an_alias_or_unsigned_letter_keeps_nothing_of_the_real_signet(
    post: Post, session: Session
) -> None:
    """#1491: the alias and unsigned rules apply as the seal is pressed, so what is kept
    on the letter is the alias's or a plain seal, never the character's."""
    post.turn_on(aliases=True)
    choose(post, initial="W", style="gothic", wax="navy")
    alias(post, post.agnes, "Lady Ashcombe")
    masked = post.wrote(signature="alias", alias="Lady Ashcombe")
    unsigned = post.wrote(signature="unsigned")
    draft = post.wrote(send=False)

    def kept(found: dict[str, Any]) -> Any:
        letter = session.get(Letter, uuid.UUID(found["id"]))
        assert letter is not None
        return letter.seal

    assert kept(masked) == {"initial": "L", "style": "decorative", "wax": "red"}
    assert kept(unsigned) == {"initial": None, "style": "decorative", "wax": "red"}
    assert kept(draft) is None


def test_the_signet_goes_with_the_character_in_its_export(post: Post) -> None:
    post.turn_on()
    exported = post.troupe.player.client.get(f"/characters/{post.agnes}/backup").json()
    assert exported["signet"] is None
    choose(post, initial="R", style="roman", wax="purple")
    document = post.troupe.player.client.get(f"/characters/{post.agnes}/backup").json()
    assert document["signet"] == {"initial": "R", "style": "roman", "wax": "purple"}

    again = imported(post.troupe.player, document)
    found = post.session.get(Character, uuid.UUID(again))
    assert found is not None
    assert found.signet == {"initial": "R", "style": "roman", "wax": "purple"}


def test_the_letters_tab_has_the_computer_rating_and_how_letters_go(
    post: Post, session: Session
) -> None:
    post.turn_on(delivery="before_due")
    mine = post.mine()
    assert mine["computer"] == 0
    assert mine["troupes"][0]["delivery"] == "before_due"
    put_trait(session, post.agnes, "skills", "Computer", 3)
    assert post.mine()["computer"] == 3
