"""The custodian moves a character to its home troupe as an NPC (horatio.npc_moves, #1711)."""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import npc_gifts
from horatio.models import AuditEvent, Character, Delivery, Submission, XpEntry
from horatio.models import Troupe as TroupeRecord
from tests.api_helpers import Person, Troupe, new_character, sign_up
from tests.test_api_boons import Ledger, row
from tests.test_api_downtimes import (
    my_downtime,
    new_cycle,
    open_cycle,
    question_id,
    save,
)
from tests.test_api_game_xp import submit
from tests.test_api_leaving import retire
from tests.test_api_npc_assignments import assigned
from tests.test_api_npc_copies import built, character, sheet
from tests.test_api_npc_downtimes import participants
from tests.test_api_npc_gifts import given
from tests.test_api_npc_gifts import preview as give_preview
from tests.test_api_play import send, tap
from tests.test_api_renames import (
    at_home,
    character_log,
    other_troupe,
    summaries,
    troupe_log,
    visit,
)
from tests.test_letters import Post


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture
def ledger(client_for: Callable[[], TestClient], session: Session) -> Ledger:
    return Ledger(Troupe(client_for, session))


@pytest.fixture
def post(client_for: Callable[[], TestClient], session: Session) -> Post:
    return Post(client_for, session)


def preview(person: Person, character_id: str) -> Any:
    return person.client.get(f"/characters/{character_id}/move-to-troupe")


def previewed(troupe: Troupe, character_id: str) -> dict[str, Any]:
    response = preview(troupe.custodian, character_id)
    assert response.status_code == 200, response.text
    return response.json()


def move(person: Person, character_id: str, reason: str = "Moved abroad") -> Any:
    return person.client.post(f"/characters/{character_id}/move-to-troupe", json={"reason": reason})


def moved(troupe: Troupe, character_id: str, reason: str = "Moved abroad") -> None:
    response = move(troupe.custodian, character_id, reason)
    assert response.status_code == 204, response.text


def refused(troupe: Troupe, character_id: str) -> str:
    """Why it is refused, which the preview says too."""
    response = move(troupe.custodian, character_id)
    assert response.status_code == 409, response.text
    detail: str = response.json()["detail"]
    assert previewed(troupe, character_id)["refusal"] == detail
    return detail


def xp(person: Person, character_id: str) -> list[dict[str, Any]]:
    response = person.client.get(f"/characters/{character_id}/xp")
    assert response.status_code == 200, response.text
    return response.json()


def rated(troupe: Troupe, npc: str, category: str, name: str, rating: int) -> None:
    response = troupe.storyteller.client.put(
        f"/characters/{npc}/npc/ratings",
        json={"category": category, "name": name, "rating": rating},
    )
    assert response.status_code == 200, response.text


# --- the move -------------------------------------------------------------------------------


def test_the_same_character_becomes_an_npc_of_its_home_troupe(troupe: Troupe) -> None:
    viktor = built(troupe)
    before = sheet(troupe.player, viktor)
    log_before = character_log(troupe.storyteller, viktor)

    moved(troupe, viktor)

    npc = character(troupe.storyteller, viktor)
    assert (npc["name"], npc["kind"], npc["npc_kind"], npc["npc_form"], npc["status"]) == (
        "Viktor",
        "npc",
        "vampire",
        "sheeted",
        "active",
    )
    assert (npc["owner_troupe_id"], npc["home_troupe_id"]) == (troupe.id, troupe.id)
    assert sheet(troupe.storyteller, viktor) == before
    sire = troupe.storyteller.client.get(f"/characters/{viktor}/sire").json()
    assert (sire["name"], sire["clan"]) == ("Salvador", "Brujah")
    listed = troupe.lead.client.get(f"/troupes/{troupe.id}/npcs").json()
    assert [(n["id"], n["on_whos_who"]) for n in listed] == [(viktor, False)]
    # Its history is still there, under who did it.
    log = character_log(troupe.storyteller, viktor)
    assert len(log) > len(log_before)
    line = (
        f"The custodian, custodian, moved Viktor from @{troupe.player.handle} to Lords of the"
        " Night, as an NPC of the troupe: Moved abroad"
    )
    assert line in log
    assert line in troupe_log(troupe.lead, troupe.id)


def test_the_chronicle_still_says_it_was_accepted_as_home(troupe: Troupe) -> None:
    agnes = at_home(troupe)

    def arrival() -> list[str]:
        response = troupe.lead.client.get(f"/troupes/{troupe.id}/chronicle")
        assert response.status_code == 200, response.text
        events = response.json()["events"]
        return [e["label"] for e in events if e["kind"] == "arrival" and e["character_id"] == agnes]

    assert arrival() == ["Accepted as home"]
    moved(troupe, agnes)
    assert arrival() == ["Accepted as home"]


def test_its_boons_titles_and_status_stay_with_it(ledger: Ledger) -> None:
    troupe = ledger.troupe
    made = ledger.register(row(ledger.agnes, ledger.bram, kind="major"))
    assert made.status_code == 201, made.text
    title = troupe.storyteller.client.post(
        f"/characters/{ledger.agnes}/titles", json={"name": "Harpy"}
    )
    held = troupe.storyteller.client.get(f"/characters/{ledger.agnes}/status").json()

    moved(troupe, ledger.agnes)

    parties = {
        party["character_id"]
        for boon in ledger.ledger(view="all")["boons"]
        for party in (boon["debtor"], boon["creditor"])
    }
    assert ledger.agnes in parties
    after = troupe.storyteller.client.get(f"/characters/{ledger.agnes}/status").json()
    assert title.status_code < 500
    assert after["held"] == held["held"]


def test_its_player_keeps_nothing_and_sees_nothing_of_it(troupe: Troupe) -> None:
    agnes = at_home(troupe)
    # Another character of theirs keeps them a member of the troupe.
    at_home(troupe, name="Beatrix Holm")
    player = troupe.player.client

    moved(troupe, agnes)

    for path in ("", "/sheet", "/log", "/timeline", "/xp", "/play", "/titles", "/backup"):
        assert player.get(f"/characters/{agnes}{path}").status_code in (404, 403, 405), path
    assert player.get(f"/characters/{agnes}").status_code == 404
    assert agnes not in [c["id"] for c in player.get("/characters").json()]
    profile = player.get(f"/players/{troupe.player.id}").json()
    assert agnes not in [c["id"] for c in profile["characters"]]
    found = player.get("/search", params={"q": "Agnes"})
    assert found.status_code == 200, found.text
    assert agnes not in found.text
    whos_who = player.get(f"/troupes/{troupe.id}/whos-who")
    assert whos_who.status_code == 200, whos_who.text
    assert "Agnes Moreau" not in whos_who.text
    renamed = player.patch(f"/characters/{agnes}", json={"name": "Agnes Duval"})
    assert renamed.status_code == 404


def test_the_player_and_the_storytellers_are_told(troupe: Troupe) -> None:
    agnes = at_home(troupe)
    before = summaries(troupe.assistant)

    moved(troupe, agnes, "Moved to another city")

    assert summaries(troupe.player)[0] == (
        "The custodian moved Agnes Moreau to Lords of the Night, as an NPC of the troupe:"
        " Moved to another city"
    )
    line = (
        f"The custodian moved Agnes Moreau from @{troupe.player.handle} to Lords of the Night,"
        " as an NPC: Moved to another city"
    )
    assert summaries(troupe.lead)[0] == line
    assert summaries(troupe.storyteller)[0] == line
    assert summaries(troupe.assistant) == before
    assert summaries(troupe.custodian) == []


def test_its_visits_end(troupe: Troupe) -> None:
    agnes = at_home(troupe)
    elsewhere = other_troupe(troupe)
    visit(troupe.player, agnes, elsewhere)
    assert previewed(troupe, agnes)["visits"] == [
        {"troupe": {"id": elsewhere, "name": "Elsewhere"}, "titles": []}
    ]

    moved(troupe, agnes)

    # The troupe it visited sees that it left, and no more.
    assert troupe.stranger.client.get(f"/characters/{agnes}").status_code == 404
    assert not any("NPC" in line for line in troupe_log(troupe.stranger, elsewhere))
    troupes = troupe.storyteller.client.get(f"/characters/{agnes}/troupes").json()
    assert [t["troupe_id"] for t in troupes] == [troupe.id]


def test_requests_waiting_are_withdrawn(troupe: Troupe) -> None:
    agnes = at_home(troupe)
    elsewhere = other_troupe(troupe)
    asked = troupe.player.client.post(
        f"/characters/{agnes}/home-troupe", json={"troupe_id": elsewhere}
    )
    assert asked.status_code == 201, asked.text
    assert previewed(troupe, agnes)["withdrawn"] == ["Agnes Moreau asks to move Elsewhere its home"]

    moved(troupe, agnes)

    waiting = troupe.stranger.client.get("/notifications/tasks")
    assert "Agnes Moreau" not in waiting.text
    # It is the troupe's still: nothing is left that could move it.
    assert character(troupe.storyteller, agnes)["home_troupe_id"] == troupe.id


def test_a_retired_character_is_active_again_as_an_npc(troupe: Troupe) -> None:
    agnes = at_home(troupe)
    retire(troupe.player, agnes, reason="off_field", listed=True)
    assert previewed(troupe, agnes)["retired"] is True

    moved(troupe, agnes)

    npc = character(troupe.storyteller, agnes)
    assert (npc["status"], npc["kind"], npc["left_reason"]) == ("active", "npc", None)


# --- who may, and refusals ------------------------------------------------------------------


def test_only_the_custodian_with_access_on_moves_one(
    troupe: Troupe, client_for: Callable[[], TestClient], session: Session
) -> None:
    agnes = at_home(troupe)
    off = sign_up(client_for, "nightwatch", custodian=True, session=session, switched_on=False)

    for person in (troupe.lead, troupe.storyteller, troupe.assistant, troupe.player, off):
        assert move(person, agnes).status_code == 403, person.handle
        assert preview(person, agnes).status_code == 403, person.handle
    assert character(troupe.player, agnes)["kind"] == "pc"
    assert move(troupe.custodian, str(uuid.uuid4())).status_code == 404
    unsaid = move(troupe.custodian, agnes, "  ")
    assert unsaid.status_code == 422
    assert unsaid.json()["detail"] == "Give a reason for the move."


def test_one_with_no_home_troupe_is_refused(troupe: Troupe) -> None:
    drifter = new_character(troupe, troupe.player, "Old Tom")
    assert refused(troupe, drifter) == "Old Tom has no home troupe to be an NPC of."


def test_one_whose_home_troupe_is_archived_is_refused(troupe: Troupe) -> None:
    agnes = at_home(troupe)
    troupe.session.get_one(TroupeRecord, uuid.UUID(troupe.id)).archived_at = datetime.now(UTC)
    troupe.session.flush()
    assert refused(troupe, agnes) == "Lords of the Night, its home troupe, is archived."


def test_one_in_a_play_view_game_is_refused(troupe: Troupe) -> None:
    agnes = at_home(troupe)
    send(troupe.player, agnes, tap("blood", -1))
    assert refused(troupe, agnes) == (
        "Agnes Moreau is in a game on the Play View. End it first with Reset for next game,"
        " so the game isn't split between two people."
    )


def test_an_npc_is_refused(troupe: Troupe) -> None:
    agnes = at_home(troupe)
    moved(troupe, agnes)
    assert refused(troupe, agnes) == "Agnes Moreau is an NPC already."


# --- what was open --------------------------------------------------------------------------


def test_a_downtime_sent_stays_and_still_names_who_played_it(
    troupe: Troupe, client_for: Callable[[], TestClient]
) -> None:
    agnes = at_home(troupe)
    cycle = open_cycle(troupe, new_cycle(troupe))
    form = my_downtime(troupe.player, agnes).json()
    action = question_id(form, "Downtime action")
    assert save(
        troupe.player, agnes, [{"question_id": action, "body": "Watch the docks"}]
    ).is_success
    assert submit(troupe.player, agnes).status_code == 200
    assert previewed(troupe, agnes)["downtimes"] == [{"cycle": cycle["name"], "sent": True}]
    submission = troupe.session.scalars(select(Submission)).one()
    queued = Delivery(
        submission_id=submission.id,
        channel="email",
        message="Your results",
        sent_by=uuid.UUID(troupe.lead.id),
    )
    troupe.session.add(queued)
    troupe.session.flush()

    moved(troupe, agnes)

    found = participants(troupe, cycle)["Agnes Moreau"]
    assert (found["npc"], found["submission_status"]) == (True, "submitted")
    assert [p["handle"] for p in found["players"]] == [troupe.player.handle]
    work = troupe.storyteller.client.get(f"/cycles/{cycle['id']}/responses").json()
    mine = [w for w in work if w["character_id"] == agnes]
    assert mine
    assert {tuple(w["npc_played_by"]) for w in mine} == {(troupe.player.handle,)}
    # Even once someone else plays it.
    assigned(troupe, agnes, troupe.narrator)
    found = participants(troupe, cycle)["Agnes Moreau"]
    assert [p["handle"] for p in found["players"]] == [troupe.player.handle]
    # Its player can't open it, nor is anything of it still sent to them.
    assert my_downtime(troupe.player, agnes).status_code == 404
    troupe.session.refresh(queued)
    assert queued.status == "cancelled"


def test_letters_its_player_wrote_are_theirs_no_longer(post: Post) -> None:
    troupe = post.troupe
    post.turn_on()
    sent = post.wrote()
    draft = post.wrote(body="Not yet", send=False)
    assert troupe.player.client.get(f"/letters/{sent['id']}").status_code == 200
    assert previewed(troupe, post.agnes)["withdrawn"] == ["1 letter not sent"]

    moved(troupe, post.agnes)

    assert troupe.player.client.get(f"/letters/{sent['id']}").status_code == 404
    assert troupe.player.client.get(f"/letters/{draft['id']}").status_code == 404
    # Staff read what was sent, and whom it went to has it still.
    assert troupe.storyteller.client.get(f"/letters/{sent['id']}").status_code == 200
    assert post.bram.client.get(f"/letters/{sent['id']}").status_code == 200


# --- its XP, and there and back again ---------------------------------------------------------


def balance(entries: list[dict[str, Any]]) -> int:
    return sum(e["amount"] for e in entries)


def shown_sheet(person: Person, character_id: str) -> Any:
    return person.client.get(f"/characters/{character_id}/sheet").json()["traits"]


def test_moved_and_given_back_it_comes_out_the_same(troupe: Troupe) -> None:
    viktor = built(troupe)
    # Some dots paid for, and some XP unspent.
    awarded = troupe.storyteller.client.post(
        f"/characters/{viktor}/xp", json={"amount": 9, "reason": "A good night"}
    )
    assert awarded.status_code == 201, awarded.text
    traits, history = shown_sheet(troupe.player, viktor), xp(troupe.player, viktor)
    assert history

    moved(troupe, viktor)
    # An NPC has no XP to show, but its own is kept.
    assert xp(troupe.storyteller, viktor) == []
    shown = troupe.storyteller.client.get(f"/characters/{viktor}/sheet").json()["xp"]
    assert (shown["earned"], shown["balance"]) == (0, 0)
    npc = troupe.session.get_one(Character, uuid.UUID(viktor))
    assert npc_gifts.balance_as_npc(troupe.session, npc) == 0
    kept = troupe.session.scalars(
        select(XpEntry).where(XpEntry.character_id == uuid.UUID(viktor))
    ).all()
    assert len(kept) == len(history)
    told = give_preview(troupe.lead, viktor, troupe.player.handle).json()
    assert (told["xp"], told["own_xp"], told["free"]) == (0, balance(history), [])

    given(troupe.lead, viktor, troupe.player)

    back = character(troupe.player, viktor)
    assert (back["kind"], back["player_id"], back["status"]) == ("pc", troupe.player.id, "active")
    assert back["home_troupe_id"] == troupe.id
    assert shown_sheet(troupe.player, viktor) == traits
    assert xp(troupe.player, viktor) == history
    line = (
        f"lead gave the NPC Viktor (player) to @{troupe.player.handle}, at home here and"
        " accepted, going on from its own XP history."
    )
    assert line in character_log(troupe.player, viktor)
    # And its log says what happened to it, there and back.
    assert any("as an NPC of the troupe" in m for m in character_log(troupe.player, viktor))


def test_dots_staff_added_as_an_npc_are_paid_for_when_it_is_given_back(troupe: Troupe) -> None:
    viktor = built(troupe)
    history = xp(troupe.player, viktor)
    moved(troupe, viktor)
    rated(troupe, viktor, "skills", "Brawl", 4)
    told = give_preview(troupe.lead, viktor).json()
    assert told["xp"] > 0
    assert told["own_xp"] == balance(history)

    given(troupe.lead, viktor, troupe.player)

    after = xp(troupe.player, viktor)
    assert after[: len(history)] == history
    assert [(e["kind"], e["reason"], e["amount"]) for e in after[len(history) :]] == [
        ("purchase", "Brawl 3 → 4, as an NPC", -told["xp"]),
        (
            "award",
            "Changes to Viktor's sheet as an NPC, at Lords of the Night's prices",
            told["xp"],
        ),
    ]
    assert balance(after) == balance(history)


def test_dots_staff_took_off_as_an_npc_give_their_xp_back(troupe: Troupe) -> None:
    viktor = built(troupe)
    history = xp(troupe.player, viktor)
    moved(troupe, viktor)
    rated(troupe, viktor, "skills", "Brawl", 2)
    told = give_preview(troupe.lead, viktor).json()
    assert told["xp"] == 0
    assert told["own_xp"] > balance(history)

    given(troupe.lead, viktor, troupe.player)

    after = xp(troupe.player, viktor)
    assert [(e["kind"], e["reason"]) for e in after[len(history) :]] == [
        ("purchase", "Brawl 3 → 2, as an NPC")
    ]
    assert balance(after) == told["own_xp"]


def test_its_tally_as_an_npc_counts_the_whole_sheet(troupe: Troupe) -> None:
    viktor = built(troupe)
    moved(troupe, viktor)
    total = troupe.storyteller.client.get(f"/characters/{viktor}/npc/tally").json()["total"]
    assert total > 0


def test_given_to_someone_else_its_old_player_still_sees_nothing(
    post: Post,
) -> None:
    troupe = post.troupe
    post.turn_on()
    sent = post.wrote()
    moved(troupe, post.agnes)

    given(troupe.lead, post.agnes, post.cass)

    assert troupe.player.client.get(f"/characters/{post.agnes}").status_code == 404
    assert troupe.player.client.get(f"/letters/{sent['id']}").status_code == 404
    assert post.cass.client.get(f"/letters/{sent['id']}").status_code == 200


def test_who_it_was_moved_from_is_kept(troupe: Troupe) -> None:
    agnes = at_home(troupe)
    moved(troupe, agnes)
    event = troupe.session.scalars(
        select(AuditEvent).where(AuditEvent.action == "character.moved_to_troupe")
    ).one()
    assert event.data["from_player_id"] == troupe.player.id
    npc = troupe.session.get_one(Character, uuid.UUID(agnes))
    troupe.session.refresh(npc)
    assert str(npc.player_id) == troupe.custodian.id
