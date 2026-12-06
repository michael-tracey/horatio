"""NPCs assigned to narrators and players to view and play (issue #1341,
horatio.npc_assignments): who may assign them, what the person sees and does, and every
path that ends one, each logged and told."""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio.models import NpcAssignment, TroupeStaff
from tests.api_helpers import Person, Troupe, new_character, sign_up
from tests.test_api_boon_status import Court
from tests.test_api_npc_gifts import built, given
from tests.test_api_npc_kinds import made, stock
from tests.test_api_renames import character_log, other_troupe, summaries, troupe_log, visit


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def npc(troupe: Troupe, name: str = "Lucien", **body: Any) -> str:
    npc_id: str = made(troupe, name=name, **body)["id"]
    return npc_id


def playing(troupe: Troupe, player: Person | None = None, name: str = "Agnes") -> str:
    """A character of `player` (the troupe's player) visiting the troupe: a member."""
    player = player or troupe.player
    character_id = new_character(troupe, player, name)
    visit(player, character_id, troupe.id)
    return character_id


def assign(by: Person, troupe: Troupe, npc_id: str, to: Person) -> Any:
    return by.client.post(
        f"/troupes/{troupe.id}/npc-assignments", json={"character_id": npc_id, "user_id": to.id}
    )


def assigned(troupe: Troupe, npc_id: str, to: Person, by: Person | None = None) -> str:
    response = assign(by or troupe.storyteller, troupe, npc_id, to)
    assert response.status_code == 201, response.text
    assignment_id: str = response.json()["id"]
    return assignment_id


def take_back(by: Person, troupe: Troupe, *ids: str) -> Any:
    return by.client.post(f"/troupes/{troupe.id}/npc-assignments/take-back", json={"ids": ids})


def sees(person: Person, npc_id: str) -> bool:
    """Whether the person sees the NPC: its character, its sheet (empty for a Stock NPC)
    and its Play View all answer, or none does."""
    answers = {
        person.client.get(f"/characters/{npc_id}").status_code,
        person.client.get(f"/characters/{npc_id}/sheet").status_code,
        person.client.get(f"/characters/{npc_id}/play").status_code,
    }
    assert len(answers) == 1, answers
    return answers == {200}


def holds(troupe: Troupe, npc_id: str) -> list[str]:
    """The handles the NPC is assigned to, as its troupe's staff see them."""
    response = troupe.storyteller.client.get(
        f"/troupes/{troupe.id}/npc-assignments", params={"character_id": npc_id}
    )
    assert response.status_code == 200, response.text
    return [a["handle"] for a in response.json()]


def note(text: str) -> dict[str, Any]:
    return {
        "id": str(uuid.uuid4()),
        "happened_at": datetime.now(UTC).isoformat(),
        "kind": "note",
        "note": text,
    }


# --- assigning --------------------------------------------------------------------------------


def test_a_storyteller_assigns_an_npc_to_a_narrator_who_sees_and_plays_it(
    troupe: Troupe,
) -> None:
    lucien = npc(troupe)
    assert not sees(troupe.narrator, lucien)

    assigned(troupe, lucien, troupe.narrator)

    assert sees(troupe.narrator, lucien)
    character = troupe.narrator.client.get(f"/characters/{lucien}").json()
    assert character["assigned_to_you"] is True
    assert troupe.storyteller.client.get(f"/characters/{lucien}").json()["assigned_to_you"] is False
    assert troupe.narrator.client.get(f"/characters/{lucien}/play/reference").status_code == 200
    played = troupe.narrator.client.post(
        f"/characters/{lucien}/play/taps", json={"taps": [note("Spoke to the Prince")]}
    )
    assert played.status_code == 200, played.text
    assert "Spoke to the Prince" in [e["note"] for e in played.json()["log"]]
    assert holds(troupe, lucien) == [troupe.narrator.handle]
    assert (
        f"storyteller assigned the NPC Lucien to the narrator @{troupe.narrator.handle}, to"
        " view and play." in troupe_log(troupe.lead, troupe.id)
    )
    assert any("assigned the NPC Lucien" in m for m in character_log(troupe.lead, lucien))
    assert "storyteller assigned you Lucien in Lords of the Night, to view and play." in summaries(
        troupe.narrator
    )


@pytest.mark.usefixtures("ghoul_rules")
def test_any_kind_and_form_of_npc_can_be_assigned(troupe: Troupe) -> None:
    bites = npc(troupe, "Bites", npc_kind="werewolf", npc_form="stock")
    mortal = npc(troupe, "Gloria", npc_kind="mortal")
    ghoul = npc(troupe, "Renfield", splat="ghoul")

    for npc_id in (bites, mortal, ghoul):
        assigned(troupe, npc_id, troupe.narrator)
        assert sees(troupe.narrator, npc_id)


def test_the_person_never_sees_staffs_notes_on_a_stock_npc(troupe: Troupe) -> None:
    bites = npc(troupe, "Bites", npc_kind="werewolf", npc_form="stock")
    changed = stock(troupe.storyteller, bites, npc_kind="werewolf", rating=2, notes="A traitor.")
    assert changed.status_code == 200, changed.text
    assigned(troupe, bites, troupe.narrator)

    theirs = troupe.narrator.client.get(f"/characters/{bites}/npc/stock")

    assert theirs.status_code == 200, theirs.text
    assert (theirs.json()["notes"], theirs.json()["rating"]) == ("", 2)
    staffs = troupe.storyteller.client.get(f"/characters/{bites}/npc/stock").json()
    assert staffs["notes"] == "A traitor."
    # Nor on its Play View, which carries its stat block.
    played = troupe.narrator.client.get(f"/characters/{bites}/play").json()
    assert (played["stock"]["notes"], played["assigned_to_you"]) == ("", True)
    run = troupe.storyteller.client.get(f"/characters/{bites}/play").json()
    assert (run["stock"]["notes"], run["assigned_to_you"]) == ("A traitor.", False)


def test_a_player_can_be_assigned_one_too(troupe: Troupe) -> None:
    playing(troupe)
    lucien = npc(troupe)

    assigned(troupe, lucien, troupe.player)

    assert sees(troupe.player, lucien)
    found = troupe.storyteller.client.get(f"/troupes/{troupe.id}/npc-assignments").json()
    assert [(a["handle"], a["as_role"]) for a in found] == [(troupe.player.handle, "player")]


def test_the_picker_lists_narrators_then_players(troupe: Troupe) -> None:
    playing(troupe)

    people = troupe.lead.client.get(f"/troupes/{troupe.id}/npc-assignments/people").json()

    assert [p["handle"] for p in people["narrators"]] == [troupe.narrator.handle]
    assert [p["handle"] for p in people["players"]] == [troupe.player.handle]


def test_running_staff_assign_and_take_back_and_no_one_else(troupe: Troupe) -> None:
    lucien = npc(troupe)
    for person in (troupe.narrator, troupe.player, troupe.stranger):
        assert assign(person, troupe, lucien, troupe.narrator).status_code == 403
        assert person.client.get(f"/troupes/{troupe.id}/npc-assignments/people").status_code == 403
    # An assistant storyteller assigns and takes back, as storytellers do.
    assignment = assigned(troupe, lucien, troupe.narrator, by=troupe.assistant)
    for person in (troupe.narrator, troupe.player):
        assert take_back(person, troupe, assignment).status_code == 403
    assert troupe.assistant.client.get(f"/troupes/{troupe.id}/npc-assignments").status_code == 200
    assert troupe.narrator.client.get(f"/troupes/{troupe.id}/npc-assignments").status_code == 403
    assert take_back(troupe.assistant, troupe, assignment).status_code == 204
    assert holds(troupe, lucien) == []
    assert f"assistant took back the NPC Lucien from @{troupe.narrator.handle}." in troupe_log(
        troupe.lead, troupe.id
    )


def test_it_goes_only_to_the_troupes_narrators_and_players(troupe: Troupe) -> None:
    lucien = npc(troupe)

    assert assign(troupe.storyteller, troupe, lucien, troupe.assistant).status_code == 409
    assert assign(troupe.storyteller, troupe, lucien, troupe.stranger).status_code == 422
    assigned(troupe, lucien, troupe.narrator)
    assert assign(troupe.storyteller, troupe, lucien, troupe.narrator).status_code == 409


def test_an_npc_goes_to_several_people_and_a_person_holds_several(troupe: Troupe) -> None:
    playing(troupe)
    lucien, marcel = npc(troupe), npc(troupe, "Marcel")

    assigned(troupe, lucien, troupe.narrator)
    assigned(troupe, lucien, troupe.player)
    assigned(troupe, marcel, troupe.narrator)

    assert sorted(holds(troupe, lucien)) == sorted([troupe.narrator.handle, troupe.player.handle])
    mine = troupe.narrator.client.get("/npc-assignments/mine").json()
    assert [(n["name"], n["troupe_name"]) for n in mine] == [
        ("Lucien", "Lords of the Night"),
        ("Marcel", "Lords of the Night"),
    ]


# --- what the person can and can't do ---------------------------------------------------------


def test_the_person_never_changes_retires_or_deletes_it(troupe: Troupe) -> None:
    lucien = built(troupe)
    assigned(troupe, lucien, troupe.narrator)
    client = troupe.narrator.client

    assert client.patch(f"/characters/{lucien}", json={"name": "Lucius"}).status_code in (403, 404)
    assert client.post(f"/characters/{lucien}/retire").status_code in (403, 404)
    assert client.delete(f"/characters/{lucien}").status_code in (403, 404)
    rated = client.put(
        f"/characters/{lucien}/npc/ratings",
        json={"category": "skills", "name": "Brawl", "rating": 1},
    )
    assert rated.status_code in (403, 404)
    assert client.get(f"/characters/{lucien}/log").status_code == 404
    assert client.get(f"/characters/{lucien}/xp").status_code == 404
    assert client.get(f"/characters/{lucien}/backstory").status_code in (403, 404)
    assert client.put(f"/characters/{lucien}/picture/crop", json={}).status_code in (
        403,
        404,
        422,
    )


def test_no_other_sheet_opens_to_them(troupe: Troupe) -> None:
    agnes = playing(troupe)
    lucien, marcel = npc(troupe), npc(troupe, "Marcel")

    assigned(troupe, lucien, troupe.narrator)

    assert not sees(troupe.narrator, marcel)
    assert not sees(troupe.narrator, agnes)


def test_the_roster_shows_them_only_their_npcs(troupe: Troupe) -> None:
    playing(troupe)
    lucien, _ = npc(troupe), npc(troupe, "Marcel")
    assert troupe.narrator.client.get(f"/troupes/{troupe.id}/characters").status_code == 403

    assigned(troupe, lucien, troupe.narrator)

    theirs = troupe.narrator.client.get(f"/troupes/{troupe.id}/characters")
    assert theirs.status_code == 200, theirs.text
    assert [(e["character_name"], e["assigned_to"]) for e in theirs.json()] == [("Lucien", [])]
    staffs = troupe.storyteller.client.get(f"/troupes/{troupe.id}/characters").json()
    by_name = {e["character_name"]: e for e in staffs}
    assert [a["handle"] for a in by_name["Lucien"]["assigned_to"]] == [troupe.narrator.handle]
    assert by_name["Marcel"]["assigned_to"] == []
    troupes = troupe.narrator.client.get(f"/troupes/{troupe.id}").json()
    assert troupes["my_npcs"] == 1
    # Searching and printing the troupe's characters stay staff's.
    assert troupe.narrator.client.get(f"/troupes/{troupe.id}/print").status_code == 403


def test_their_npcs_never_count_among_their_own_characters(troupe: Troupe) -> None:
    lucien = npc(troupe)
    assigned(troupe, lucien, troupe.narrator)

    assert troupe.narrator.client.get("/characters").json() == []


# --- taking back ------------------------------------------------------------------------------


def test_a_storyteller_takes_back_several_at_once(troupe: Troupe) -> None:
    playing(troupe)
    lucien = npc(troupe)
    one = assigned(troupe, lucien, troupe.narrator)
    two = assigned(troupe, lucien, troupe.player)

    response = take_back(troupe.storyteller, troupe, one, two)

    assert response.status_code == 204, response.text
    assert holds(troupe, lucien) == []
    assert not sees(troupe.narrator, lucien)
    assert not sees(troupe.player, lucien)
    assert f"storyteller took back the NPC Lucien from @{troupe.narrator.handle}." in troupe_log(
        troupe.lead, troupe.id
    )
    assert any("took back the NPC Lucien" in m for m in character_log(troupe.lead, lucien))
    assert (
        "storyteller took back Lucien in Lords of the Night. You can no longer see or play it."
        in summaries(troupe.narrator)
    )


def test_taking_back_one_not_the_troupes_takes_back_none(troupe: Troupe) -> None:
    lucien = npc(troupe)
    one = assigned(troupe, lucien, troupe.narrator)

    assert take_back(troupe.storyteller, troupe, one, str(uuid.uuid4())).status_code == 404
    assert holds(troupe, lucien) == [troupe.narrator.handle]


# --- every path that ends one -----------------------------------------------------------------


def ended(troupe: Troupe, npc_id: str, person: Person, why: str) -> None:
    """The assignment is gone, logged, and the person told why."""
    assert person.handle not in holds(troupe, npc_id)
    assert not sees(person, npc_id)
    assert any(
        f"no longer assigned to @{person.handle}" in m for m in character_log(troupe.lead, npc_id)
    )
    assert any(why in s and "You can no longer see or play it." in s for s in summaries(person))


def test_a_narrator_given_another_role_loses_it_and_getting_it_back_restores_nothing(
    troupe: Troupe,
) -> None:
    lucien = npc(troupe)
    assigned(troupe, lucien, troupe.narrator)

    made_assistant = troupe.lead.client.put(
        f"/troupes/{troupe.id}/staff",
        json={"handle": troupe.narrator.handle, "role": "assistant_storyteller"},
    )
    assert made_assistant.status_code == 200, made_assistant.text
    assert troupe.narrator.handle not in holds(troupe, lucien)
    assert any("who is no longer a narrator here" in m for m in character_log(troupe.lead, lucien))

    narrator_again = troupe.lead.client.put(
        f"/troupes/{troupe.id}/staff", json={"handle": troupe.narrator.handle, "role": "narrator"}
    )
    assert narrator_again.status_code == 200, narrator_again.text
    ended(troupe, lucien, troupe.narrator, "you are no longer a narrator there")


def test_a_narrator_removed_from_the_staff_loses_it(troupe: Troupe) -> None:
    lucien = npc(troupe)
    assigned(troupe, lucien, troupe.narrator)

    removed = troupe.lead.client.delete(f"/troupes/{troupe.id}/staff/{troupe.narrator.id}")

    assert removed.status_code == 204, removed.text
    ended(troupe, lucien, troupe.narrator, "you are no longer a narrator there")


def test_a_narrator_made_lead_loses_it(troupe: Troupe) -> None:
    lucien = npc(troupe)
    assigned(troupe, lucien, troupe.narrator)

    appointed = troupe.custodian.client.put(
        f"/troupes/{troupe.id}/lead", json={"handle": troupe.narrator.handle}
    )

    assert appointed.status_code == 200, appointed.text
    assert troupe.narrator.handle not in holds(troupe, lucien)


def test_a_narrator_who_plays_too_still_loses_it_with_the_role(troupe: Troupe) -> None:
    playing(troupe, troupe.narrator, "Nadia")
    lucien = npc(troupe)
    assigned(troupe, lucien, troupe.narrator)

    troupe.lead.client.delete(f"/troupes/{troupe.id}/staff/{troupe.narrator.id}")

    ended(troupe, lucien, troupe.narrator, "you are no longer a narrator there")


def test_a_player_whose_character_leaves_loses_it(troupe: Troupe) -> None:
    agnes = playing(troupe)
    lucien = npc(troupe)
    assigned(troupe, lucien, troupe.player)

    left = troupe.player.client.delete(f"/characters/{agnes}/troupes/{troupe.id}")

    assert left.status_code == 204, left.text
    ended(troupe, lucien, troupe.player, "you are no longer a member of the troupe")


def test_a_player_keeps_it_while_another_character_plays_there(troupe: Troupe) -> None:
    agnes = playing(troupe)
    playing(troupe, name="Bea")
    lucien = npc(troupe)
    assigned(troupe, lucien, troupe.player)

    troupe.player.client.delete(f"/characters/{agnes}/troupes/{troupe.id}")

    assert holds(troupe, lucien) == [troupe.player.handle]


def test_a_player_whose_character_retires_loses_it(troupe: Troupe) -> None:
    agnes = playing(troupe)
    lucien = npc(troupe)
    assigned(troupe, lucien, troupe.player)

    retired = troupe.player.client.post(f"/characters/{agnes}/retire")

    assert retired.status_code == 200, retired.text
    ended(troupe, lucien, troupe.player, "you are no longer a member of the troupe")


def test_a_player_whose_character_is_moved_away_loses_it(troupe: Troupe) -> None:
    agnes = playing(troupe)
    lucien = npc(troupe)
    assigned(troupe, lucien, troupe.player)

    moved = troupe.custodian.client.post(
        f"/characters/{agnes}/move", json={"handle": troupe.stranger.handle, "reason": "Test"}
    )

    assert moved.status_code == 204, moved.text
    ended(troupe, lucien, troupe.player, "you are no longer a member of the troupe")


def test_a_suspended_account_loses_them_and_lifting_restores_nothing(troupe: Troupe) -> None:
    lucien = npc(troupe)
    assigned(troupe, lucien, troupe.narrator)

    suspended = troupe.custodian.client.post(
        f"/players/{troupe.narrator.id}/suspension", json={"reason": "Harassing other players"}
    )
    assert suspended.status_code == 201, suspended.text
    assert troupe.narrator.handle not in holds(troupe, lucien)
    assert any("whose account is suspended" in m for m in character_log(troupe.lead, lucien))

    lifted = troupe.custodian.client.post(
        f"/players/{troupe.narrator.id}/suspension/lift", json={"reason": "Sorted"}
    )
    assert lifted.status_code == 200, lifted.text
    assert troupe.narrator.handle not in holds(troupe, lucien)


def test_a_merged_account_loses_them_and_is_told_at_the_staying_one(
    troupe: Troupe, client_for: Callable[[], TestClient]
) -> None:
    twin = sign_up(client_for, "twin")
    lucien = npc(troupe)
    assigned(troupe, lucien, troupe.narrator)

    merged = troupe.custodian.client.post(
        "/accounts/merge",
        json={"keep": twin.handle, "merge": troupe.narrator.handle, "reason": "Signed up twice"},
    )

    assert merged.status_code == 204, merged.text
    assert holds(troupe, lucien) == []
    assert any("was merged into another" in m for m in character_log(troupe.lead, lucien))
    assert any("your account was merged into another" in s for s in summaries(twin))


def test_retiring_deleting_or_giving_the_npc_ends_its_assignments(
    troupe: Troupe, client_for: Callable[[], TestClient]
) -> None:
    retiring, deleting = npc(troupe, "Marcel"), npc(troupe, "Odile")
    giving = built(troupe)
    for npc_id in (retiring, deleting, giving):
        assigned(troupe, npc_id, troupe.narrator)

    assert troupe.storyteller.client.post(f"/characters/{retiring}/retire").status_code == 200
    assert troupe.storyteller.client.delete(f"/characters/{deleting}").status_code == 204
    given(troupe.lead, giving, sign_up(client_for, "heir"))

    assert troupe.narrator.client.get("/npc-assignments/mine").json() == []
    told = summaries(troupe.narrator)
    for why in ("it was retired", "it was deleted", "it was given to a player"):
        assert any(why in s for s in told), why
    assert any("as it was retired" in m for m in troupe_log(troupe.lead, troupe.id))
    assert any("as it was deleted" in m for m in troupe_log(troupe.lead, troupe.id))


def test_archiving_the_troupe_ends_them(troupe: Troupe) -> None:
    lucien = npc(troupe)
    assigned(troupe, lucien, troupe.narrator)

    archived = troupe.lead.client.post(f"/troupes/{troupe.id}/archive", json={"reason": "Done"})

    assert archived.status_code == 200, archived.text
    assert troupe.narrator.client.get("/npc-assignments/mine").json() == []
    assert any("the troupe was archived" in s for s in summaries(troupe.narrator))


def test_the_access_check_asks_for_the_role_again(troupe: Troupe, session: Session) -> None:
    """A backstop: a role ended without settling (as no path should) still shuts it."""
    lucien = npc(troupe)
    assigned(troupe, lucien, troupe.narrator)
    row = session.scalars(
        select(TroupeStaff).where(TroupeStaff.user_id == uuid.UUID(troupe.narrator.id))
    ).one()
    session.delete(row)
    session.flush()

    assert len(session.scalars(select(NpcAssignment)).all()) == 1
    assert not sees(troupe.narrator, lucien)
    assert troupe.narrator.client.get("/npc-assignments/mine").json() == []


def test_leaving_another_troupe_leaves_it_alone(troupe: Troupe) -> None:
    elsewhere = other_troupe(troupe)
    playing(troupe)
    lucien = npc(troupe)
    assigned(troupe, lucien, troupe.player)
    bea = new_character(troupe, troupe.player, "Bea")
    visit(troupe.player, bea, elsewhere)

    left = troupe.player.client.delete(f"/characters/{bea}/troupes/{elsewhere}")

    assert left.status_code == 204, left.text
    assert holds(troupe, lucien) == [troupe.player.handle]


# --- the NPC's boons on the Play View ---------------------------------------------------------


def test_the_person_sees_and_plays_the_npcs_own_boons(
    client_for: Callable[[], TestClient], session: Session
) -> None:
    court = Court(Troupe(client_for, session))
    troupe = court.troupe
    court.boon(court.vidal, court.agnes)
    court.boon(court.bram, court.cosima)
    assert troupe.narrator.client.get(f"/characters/{court.vidal}/play-boons").status_code == 404
    assigned(troupe, court.vidal, troupe.narrator)

    assert "boons" in troupe.narrator.client.get(f"/characters/{court.vidal}/play").json()["tabs"]
    shown = troupe.narrator.client.get(f"/characters/{court.vidal}/play-boons")
    assert shown.status_code == 200, shown.text
    # Its own boons, as staff see them on it: what it owes and is owed, nothing else.
    assert [b["other"] for b in shown.json()["owes"]] == ["Agnes"]
    assert shown.json()["owed"] == []
    assert shown.json()["harpy"] == []
    # Audits given to it are of others' boons: none shows to them.
    audits = troupe.narrator.client.get(f"/characters/{court.vidal}/boon-audits")
    assert (audits.status_code, audits.json()) == (200, [])
    # A report goes in as the NPC's, for review as a player's does.
    reported = troupe.narrator.client.post(
        f"/characters/{court.vidal}/play-boons",
        json={
            "other": {"character_id": court.bram},
            "direction": "owed",
            "kind": "trivial",
            "made_on": "2026-10-03",
            "reason": "A favour at Elysium",
        },
    )
    assert reported.status_code == 201, reported.text
    # Praised is spent from the player characters of its sect, as a player's is.
    claims = troupe.narrator.client.get(f"/characters/{court.vidal}/praised-claims")
    assert claims.status_code == 200, claims.text
    assert {c["kind"] for c in claims.json()["characters"]} <= {"pc"}


def test_the_rest_of_the_ledger_stays_closed_to_them(
    client_for: Callable[[], TestClient], session: Session
) -> None:
    court = Court(Troupe(client_for, session))
    troupe = court.troupe
    boon = court.boon(court.bram, court.cosima)
    assigned(troupe, court.vidal, troupe.narrator)
    client = troupe.narrator.client

    assert client.get(f"/troupes/{troupe.id}/boons").status_code == 403
    assert client.get(f"/troupes/{troupe.id}/boons/{boon['id']}").status_code == 403
    assert client.get(f"/troupes/{troupe.id}/boon-characters").status_code == 403
    settled = client.post(
        f"/troupes/{troupe.id}/boons/{boon['id']}/settle", json={"how": "called_in"}
    )
    assert settled.status_code == 403
    assert client.get(f"/characters/{court.vidal}/apology-boon").status_code == 404
    assert client.get(f"/characters/{court.vidal}/harpy-ledgers").status_code == 404
    for other in (court.agnes, court.bram):
        assert client.get(f"/characters/{other}/play-boons").status_code == 404
        assert client.get(f"/characters/{other}/praised-claims").status_code == 404

    take_back(troupe.storyteller, troupe, holds_id(troupe, court.vidal))
    assert client.get(f"/characters/{court.vidal}/play-boons").status_code == 404


def holds_id(troupe: Troupe, npc_id: str) -> str:
    found = troupe.storyteller.client.get(
        f"/troupes/{troupe.id}/npc-assignments", params={"character_id": npc_id}
    ).json()
    assignment_id: str = found[0]["id"]
    return assignment_id
