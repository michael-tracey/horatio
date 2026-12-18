"""Burning letters (#1498): where the troupe lets characters destroy letters, a
character a letter came to burns it. It is gone for that character alone, from its
letters, its export, its bell and the Discord messages still waiting; staff still
read it, marked burned."""

import uuid
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio.models import DiscordNotice
from tests.test_letters import Post


@pytest.fixture
def post(client_for: Callable[[], TestClient], session: Session) -> Post:
    return Post(client_for, session)


def burn(post: Post, letter: dict[str, Any], character: str, person: Any) -> Any:
    return person.client.post(f"/letters/{letter['id']}/burn", json={"character_id": character})


def test_burning_needs_the_troupe_to_allow_it(post: Post) -> None:
    post.turn_on()
    letter = post.wrote()
    seen = post.bram.client.get(f"/letters/{letter['id']}").json()
    assert seen["burn_as"] == []
    refused = burn(post, letter, post.marcus, post.bram)
    assert refused.status_code == 409, refused.text
    assert refused.json()["detail"] == "Lords of the Night doesn't let characters destroy letters."

    post.turn_on(burning=True)
    seen = post.bram.client.get(f"/letters/{letter['id']}").json()
    assert [c["name"] for c in seen["burn_as"]] == ["Marcus Vale"]
    # Only one it came to: not its sender, nor staff, nor as another's character.
    assert post.troupe.player.client.get(f"/letters/{letter['id']}").json()["burn_as"] == []
    assert burn(post, letter, post.marcus, post.troupe.player).status_code == 403
    assert burn(post, letter, post.marcus, post.troupe.storyteller).status_code == 403
    assert burn(post, letter, post.agnes, post.bram).status_code == 403
    assert any(
        "In-world touches: none. Characters may destroy the letters they receive." in m
        for m in post.log()
    )


def test_a_burned_letter_is_gone_for_its_burner_only(post: Post) -> None:
    post.turn_on(burning=True)
    letter = post.wrote(to=[post.marcus, post.cora])
    assert post.bell(post.bram) == ["A letter arrived for Marcus Vale from Agnes Wren."]
    # A Discord message still waiting for each of its readers, and one for a batch.
    for user_id, link in (
        (post.bram.id, f"/letters/{letter['id']}"),
        (post.cass.id, f"/letters/{letter['id']}"),
        (post.bram.id, f"/characters/{post.marcus}/letters"),
    ):
        post.session.add(
            DiscordNotice(
                user_id=uuid.UUID(user_id),
                topic="letters",
                summary="A letter arrived",
                link=link,
                content="Meet me at the docks.",
            )
        )
    post.session.flush()

    burned = burn(post, letter, post.marcus, post.bram)
    assert burned.status_code == 204, burned.text

    # Gone for Marcus: his letters, his page, his bell and his export.
    marcus = post.mine(post.bram, post.marcus)
    assert (marcus["received"], marcus["unread"]) == ([], 0)
    assert post.bram.client.get(f"/letters/{letter['id']}").status_code == 404
    assert post.bell(post.bram) == []
    exported = post.bram.client.get(f"/characters/{post.marcus}/backup").json()
    assert exported["letters"] == []
    waiting = {
        (str(n.user_id), n.link): n.content for n in post.session.scalars(select(DiscordNotice))
    }
    assert waiting == {
        (post.cass.id, f"/letters/{letter['id']}"): "Meet me at the docks.",
        (post.bram.id, f"/characters/{post.marcus}/letters"): None,
    }
    # Burned once, it can't be burned or read again.
    assert burn(post, letter, post.marcus, post.bram).status_code == 404

    # Cora and Agnes keep theirs, and never learn of it.
    cora = post.mine(post.cass, post.cora)
    assert [r["subject"] for r in cora["received"]] == ["A favour"]
    assert post.bell(post.cass) == ["A letter arrived for Cora Lind from Agnes Wren."]
    agnes = post.troupe.player.client.get(f"/letters/{letter['id']}").json()
    assert agnes["body"] == "Meet me at the docks."
    assert [(r["name"], r["burned_at"]) for r in agnes["recipients"]] == [
        ("Cora Lind", None),
        ("Marcus Vale", None),
    ]
    assert [s["subject"] for s in post.mine()["sent"]] == ["A favour"]


def test_staff_see_the_burn_in_the_letters_record(post: Post) -> None:
    post.turn_on(burning=True)
    letter = post.wrote(to=[post.marcus, post.cora])
    assert burn(post, letter, post.marcus, post.bram).status_code == 204

    seen = post.troupe.assistant.client.get(f"/letters/{letter['id']}").json()
    assert seen["body"] == "Meet me at the docks."
    found = {r["name"]: (bool(r["burned_at"]), r["burned_by"]) for r in seen["recipients"]}
    assert found == {"Cora Lind": (False, None), "Marcus Vale": (True, "bram")}
    [delivered] = post.staff()["delivered"]
    assert [r["burned_by"] for r in delivered["recipients"]] == [None, "bram"]
    assert any(
        "bram burned Agnes Wren's letter “A favour” to Cora Lind and Marcus Vale, as Marcus"
        " Vale" in m
        for m in post.log()
    )
