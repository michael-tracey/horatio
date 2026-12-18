"""Letters' in-world touches (#1474): written in a language, under an alias or
unsigned, sealed and sent by courier; staff breaking a seal or waylaying a courier as
story; and the guard that an alias's recipient never learns who wrote it."""

import json
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio.models import Retainer
from tests.api_helpers import Person
from tests.test_api_languages import put
from tests.test_letters import Post

LANGUAGES = "linguistics_specializations"


@pytest.fixture
def post(client_for: Callable[[], TestClient], session: Session) -> Post:
    return Post(client_for, session)


def speaks(post: Post, character: str, language: str) -> None:
    put(post.troupe, character, LANGUAGES, language)


def alias(post: Post, character: str, name: str) -> None:
    put(post.troupe, character, "backgrounds", "Alternate Identity", 2, name)


def retainer(post: Post, character: str, name: str, lost: str | None = None) -> None:
    post.session.add(Retainer(character_id=uuid.UUID(character), name=name, dots=1, lost=lost))
    post.session.flush()


def read(post: Post, letter: dict[str, Any], person: Person) -> dict[str, Any]:
    response = person.client.get(f"/letters/{letter['id']}")
    assert response.status_code == 200, response.text
    return response.json()


def export(post: Post, person: Person, character: str) -> dict[str, Any]:
    response = person.client.get(f"/characters/{character}/backup")
    assert response.status_code == 200, response.text
    return response.json()


# --- the settings ----------------------------------------------------------------------------


def test_each_touch_is_off_until_the_storytellers_turn_it_on(post: Post) -> None:
    post.turn_on()
    speaks(post, post.agnes, "Arabic")
    [troupe] = post.mine()["troupes"]
    assert (troupe["languages"], troupe["aliases"], troupe["seals"], troupe["couriers"]) == (
        None,
        None,
        False,
        None,
    )
    for refused in (
        post.write(language="Arabic"),
        post.write(signature="unsigned"),
        post.write(sealed=True),
    ):
        assert refused.status_code == 422, refused.text

    post.turn_on(languages=True, aliases=True, seals=True, couriers=True)
    alias(post, post.agnes, "Lady Ashcombe")
    retainer(post, post.agnes, "Maria")
    retainer(post, post.agnes, "Tobias", lost="killed")

    [troupe] = post.mine()["troupes"]
    assert troupe["languages"] == ["Arabic"]
    assert troupe["aliases"] == ["Lady Ashcombe"]
    assert troupe["seals"] is True
    assert troupe["couriers"] == ["Maria"]
    assert (
        "storyteller set the troupe's letters to open, with no limit, delivered at once, to at"
        " most 8 characters each. In-world touches: in a language, under an alias or unsigned,"
        " sealed, by courier. Awarded from a downtime: none." in post.log()
    )


# --- languages -------------------------------------------------------------------------------


def test_a_letter_in_a_language_is_read_only_by_those_who_know_it(post: Post) -> None:
    post.turn_on(languages=True)
    speaks(post, post.agnes, "Arabic")
    speaks(post, post.cora, "Arabic")
    assert post.write(language="Welsh").json()["detail"] == "Agnes Wren doesn't know Welsh."

    letter = post.wrote(
        to=[post.marcus, post.cora], language="arabic", subject="Secrets", body="The ledger."
    )

    assert letter["language"] == "Arabic"
    marcus = read(post, letter, post.bram)
    assert marcus["language"] == "Arabic"
    assert marcus["unreadable"] is True
    assert (marcus["subject"], marcus["body"], marcus["sender_name"]) == ("", "", "Agnes Wren")
    [listed] = post.mine(post.bram, post.marcus)["received"]
    assert listed["subject"] == ""
    cora = read(post, letter, post.cass)
    assert (cora["unreadable"], cora["subject"], cora["body"]) == (False, "Secrets", "The ledger.")
    staff = read(post, letter, post.troupe.storyteller)
    assert staff["body"] == "The ledger."
    assert "Secrets" not in json.dumps(post.bram.client.get("/notifications").json())
    document = export(post, post.bram, post.marcus)
    [kept] = document["letters"]
    assert (kept["subject"], kept["body"], kept["unreadable"]) == ("", "", True)

    # Decided as it is read: Marcus learns Arabic, and can read it.
    speaks(post, post.marcus, "Arabic")
    assert read(post, letter, post.bram)["body"] == "The ledger."


# --- aliases and unsigned letters -------------------------------------------------------------


def signets_in(found: Any) -> list[dict[str, Any]]:
    """Every signet-shaped part of an answer: its initial, style and wax."""
    if isinstance(found, dict):
        own = [{k: found.get(k) for k in ("initial", "style", "wax")}] if "wax" in found else []
        return own + [s for v in found.values() for s in signets_in(v)]
    if isinstance(found, list):
        return [s for v in found for s in signets_in(v)]
    return []


def test_an_alias_s_recipient_never_learns_who_wrote_it_even_answering(post: Post) -> None:
    """The guard: nothing Marcus's player can reach names Agnes, nor holds her id, nor
    her signet (#1475)."""
    post.turn_on(aliases=True)
    alias(post, post.agnes, "Lady Ashcombe")
    signet = {"initial": "Q", "style": "gothic", "wax": "purple"}
    response = post.troupe.player.client.put(f"/characters/{post.agnes}/signet", json=signet)
    assert response.status_code == 200, response.text
    assert (
        post.write(signature="alias", alias="Mrs Smith").json()["detail"]
        == "Mrs Smith isn't one of Agnes Wren's Alternate Identities."
    )
    letter = post.wrote(signature="alias", alias="lady ashcombe", subject="A warning")

    seen = read(post, letter, post.bram)
    assert (seen["sender_name"], seen["sender_id"], seen["signed_as"]) == (
        "Lady Ashcombe",
        None,
        None,
    )
    assert [c["id"] for c in seen["reply_as"]] == [post.marcus]

    # Marcus answers the alias: it reaches Agnes, and Marcus sees only the alias.
    reply = post.wrote(
        post.bram, post.marcus, to=[], subject="Re: A warning", reply_to_id=letter["id"]
    )
    assert [(r["name"], r["character_id"]) for r in reply["recipients"]] == [
        ("Lady Ashcombe", None)
    ]
    assert reply["reply_to"]["sender_name"] == "Lady Ashcombe"
    reached = post.mine()["received"]
    assert [r["subject"] for r in reached] == ["Re: A warning"]
    answered = read(post, reached[0], post.troupe.player)
    assert [(r["name"], r["character_id"]) for r in answered["recipients"]] == [
        ("Agnes Wren", post.agnes)
    ]
    assert post.bell(post.troupe.player)[0] == "A letter arrived for Agnes Wren from Marcus Vale."
    # Its sender sees the alias it went under; staff see who really wrote it.
    [sent] = post.mine()["sent"]
    assert (sent["sender_name"], sent["signed_as"]) == ("Agnes Wren", "Lady Ashcombe")
    staff = read(post, letter, post.troupe.storyteller)
    assert (staff["sender_name"], staff["sender_id"], staff["signed_as"]) == (
        "Agnes Wren",
        post.agnes,
        "Lady Ashcombe",
    )
    staff_reply = read(post, reply, post.troupe.storyteller)
    assert staff_reply["recipients"][0]["name"] == "Agnes Wren"

    # Everything Marcus's player can reach.
    bram = post.bram.client
    reachable = [
        bram.get(f"/letters/{letter['id']}").json(),
        bram.get(f"/letters/{reply['id']}").json(),
        bram.get(f"/characters/{post.marcus}/letters").json(),
        bram.get("/notifications").json(),
        export(post, post.bram, post.marcus),
    ]
    unsigned = post.wrote(signature="unsigned", subject="Unsigned")
    reachable.append(bram.get(f"/letters/{unsigned['id']}").json())
    for found in reachable:
        dumped = json.dumps(found)
        assert "Agnes" not in dumped, dumped
        assert post.agnes not in dumped, dumped
        assert not any(seal == signet for seal in signets_in(found)), dumped
        assert "purple" not in dumped and "gothic" not in dumped, dumped
    document = reachable[4]
    assert [(lt["sent"], lt["sender"], lt["recipients"]) for lt in document["letters"]] == [
        (False, "Lady Ashcombe", ["Marcus Vale"]),
        (True, "Marcus Vale", ["Lady Ashcombe"]),
    ]

    # Writing to Agnes by name as well is two recipients, and tells him nothing.
    both = post.wrote(
        post.bram, post.marcus, to=[post.agnes], subject="To you both", reply_to_id=letter["id"]
    )
    assert sorted((r["name"], r["character_id"]) for r in both["recipients"]) == [
        ("Agnes Wren", post.agnes),
        ("Lady Ashcombe", None),
    ]


def test_an_unsigned_letter_can_t_be_answered(post: Post) -> None:
    post.turn_on(aliases=True)
    letter = post.wrote(signature="unsigned")

    seen = read(post, letter, post.bram)
    assert (seen["sender_name"], seen["sender_id"], seen["unsigned"]) == ("Unsigned", None, True)
    assert seen["reply_as"] == []
    assert post.bell(post.bram)[0] == "An unsigned letter arrived for Marcus Vale."
    refused = post.write(post.bram, post.marcus, to=[post.agnes], reply_to_id=letter["id"])
    assert refused.status_code == 422
    assert refused.json()["detail"] == "An unsigned letter can't be answered."
    assert read(post, letter, post.troupe.storyteller)["sender_name"] == "Agnes Wren"


# --- seals and couriers ------------------------------------------------------------------------


def test_a_sealed_letter_by_courier_and_staff_breaking_its_seal(post: Post) -> None:
    post.turn_on(seals=True, couriers=True, delivery="by_hand")
    retainer(post, post.agnes, "Maria")
    retainer(post, post.agnes, "Tobias", lost="released")
    assert post.write(courier="Tobias").status_code == 422
    letter = post.wrote(
        sealed=True, seal_description="the Ventrue crest in black wax", courier="maria"
    )
    assert (letter["sealed"], letter["courier_name"]) == (True, "Maria")

    staff = read(post, letter, post.troupe.storyteller)
    assert staff["can_break_seal"] and staff["can_waylay"]
    broken = post.act(letter, "break-seal", note="Opened by the Sheriff's ghoul.")
    assert broken.status_code == 200, broken.text
    assert post.act(letter, "break-seal").status_code == 409
    assert post.act(letter, "deliver").status_code == 200

    seen = read(post, letter, post.bram)
    assert (seen["sealed"], seen["seal_description"], seen["courier_name"]) == (
        True,
        "the Ventrue crest in black wax",
        "Maria",
    )
    assert (seen["seal_broken"], seen["seal_note"]) == (True, None)
    # Its sender isn't told; staff read who opened it.
    assert read(post, letter, post.troupe.player)["seal_broken"] is False
    assert read(post, letter, post.troupe.storyteller)["seal_note"] == (
        "Opened by the Sheriff's ghoul."
    )
    assert any("broke the seal of Agnes Wren's letter" in m for m in post.log())


def test_a_waylaid_courier_loses_the_letter_and_it_isn_t_given_back(post: Post) -> None:
    post.turn_on(couriers=True, delivery="by_hand", allowance="cycle", allowance_count=2)
    retainer(post, post.agnes, "Maria")
    plain = post.wrote(subject="No courier")
    assert post.act(plain, "waylay", fate="lost").status_code == 409
    letter = post.wrote(courier="Maria")

    waylaid = post.act(letter, "waylay", fate="lost")

    assert waylaid.status_code == 200, waylaid.text
    assert waylaid.json()["state"] == "lost"
    assert "Agnes Wren's letter “A favour”: Your courier Maria didn't return." in post.bell(
        post.troupe.player
    )
    mine = post.mine()
    assert [lt["state"] for lt in mine["sent"]] == ["lost"]
    assert mine["troupes"][0]["allowance"] == "0 of 2 letters left this cycle"
    assert post.staff()["ended"][0]["waylaid"] == "lost"
    assert post.troupe.storyteller.client.post(
        f"/troupes/{post.troupe.id}/letters/deliver"
    ).json() == {"delivered": 1}
    assert [lt["subject"] for lt in post.mine(post.bram, post.marcus)["received"]] == ["No courier"]


def test_a_late_courier_waits_for_its_time_whatever_the_delivery(post: Post) -> None:
    post.turn_on(couriers=True, delivery="by_hand")
    retainer(post, post.agnes, "Maria")
    letter = post.wrote(courier="Maria")
    until = datetime.now(UTC) + timedelta(hours=3)

    late = post.act(
        letter, "waylay", fate="late", until=until.isoformat(), message="Maria sends word: rain."
    )

    assert late.status_code == 200, late.text
    assert late.json()["waylaid"] == "late"
    told = "Agnes Wren's letter “A favour”: Maria sends word: rain."
    assert told in post.bell(post.troupe.player)
    # Deliver now leaves it; the worker sends it once its time comes.
    deliver_now = f"/troupes/{post.troupe.id}/letters/deliver"
    assert post.troupe.storyteller.client.post(deliver_now).json() == {"delivered": 0}
    assert post.deliver_due(timedelta(hours=1)) == 0
    assert post.deliver_due(timedelta(hours=4)) == 1
    post.session.expire_all()
    assert read(post, letter, post.bram)["state"] == "delivered"


def test_late_with_the_next_batch_needs_a_troupe_that_batches(post: Post) -> None:
    post.turn_on(couriers=True, delivery="delay")
    retainer(post, post.agnes, "Maria")
    letter = post.wrote(courier="Maria")

    refused = post.act(letter, "waylay", fate="late")

    assert refused.status_code == 422
    assert "choose when it arrives" in refused.json()["detail"]
