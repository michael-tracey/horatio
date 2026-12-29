"""Storytellers retire a character and make an NPC of it in one step, choosing what it
takes (horatio.npc_copies.retire_and_copy, horatio.npc_carrying, #1712)."""

import json
import uuid
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import npc_copies
from horatio.models import Boon, BoonEvent, Character, TitleHolding
from tests.api_helpers import Person, Troupe, new_character, sign_up
from tests.test_api_auto_bonds import between, track
from tests.test_api_bonds import Scene
from tests.test_api_boonbreakers import Breakers
from tests.test_api_boons import Ledger
from tests.test_api_embrace import vivian
from tests.test_api_equipment_passing import names as items
from tests.test_api_ghouls import bind, domitor, quote
from tests.test_api_leaving import everywhere, retire, whos_who
from tests.test_api_npc_copies import copy
from tests.test_api_npc_kinds import made as npc_of_kind
from tests.test_api_renames import character_log, summaries, troupe_log
from tests.test_api_sect_status import add, entitle, held, member
from tests.test_api_troupe_equipment import DAGGER
from tests.test_api_troupe_equipment import given as given_item


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture
def scene(client_for: Callable[[], TestClient], session: Session) -> Scene:
    return Scene(Troupe(client_for, session))


@pytest.fixture
def ledger(client_for: Callable[[], TestClient], session: Session) -> Ledger:
    return Ledger(Troupe(client_for, session))


def retire_as_npc(person: Person, character_id: str, **body: Any) -> Any:
    return person.client.post(
        f"/characters/{character_id}/retire-as-npc", json={"reason": "off_field", **body}
    )


def made(person: Person, character_id: str, **body: Any) -> dict[str, Any]:
    response = retire_as_npc(person, character_id, **body)
    assert response.status_code == 201, response.text
    npc: dict[str, Any] = response.json()["character"]
    return npc


def preview(person: Person, character_id: str) -> Any:
    return person.client.get(f"/characters/{character_id}/npc-copy")


def record(session: Session, character_id: str) -> Character:
    found = session.get_one(Character, uuid.UUID(character_id))
    session.refresh(found)
    return found


# --- both parts together --------------------------------------------------------------------


def test_storytellers_retire_a_character_and_make_an_npc_of_it(troupe: Troupe) -> None:
    lena = member(troupe, "Lena", clan="Toreador")

    npc = made(troupe.assistant, lena, reason="final_death", note="Met the sunrise.", listed=True)

    assert (npc["name"], npc["kind"], npc["status"]) == ("[NPC] Lena", "npc", "active")
    original = troupe.player.client.get(f"/characters/{lena}").json()
    assert (original["status"], original["left_reason"], original["left_listed"]) == (
        "retired",
        "final_death",
        True,
    )
    assert (
        "assistant retired Lena (player): Final Death, listed under No longer with us."
        " Met the sunrise." in troupe_log(troupe.lead, troupe.id)
    )


def test_neither_happens_if_the_copy_fails(troupe: Troupe, monkeypatch: pytest.MonkeyPatch) -> None:
    lena = member(troupe, "Lena")
    # The troupe has an NPC of that name.
    taken = troupe.lead.client.post(f"/troupes/{troupe.id}/npcs", json={"name": "[NPC] Lena"})
    assert taken.status_code == 201, taken.text
    before = summaries(troupe.player)

    refused = retire_as_npc(troupe.storyteller, lena)

    assert refused.status_code == 409
    assert refused.json()["detail"] == "The troupe already has an NPC named [NPC] Lena."
    assert record(troupe.session, lena).status == "active"
    assert summaries(troupe.player) == before


def test_neither_happens_if_retiring_fails(troupe: Troupe, monkeypatch: pytest.MonkeyPatch) -> None:
    lena = member(troupe, "Lena")

    def broken(*args: Any) -> None:
        raise npc_copies.conflict("It broke.")

    monkeypatch.setattr(npc_copies.leaving, "retire", broken)
    # What a request that fails leaves undone is undone by its rollback: nothing in the
    # step commits before both are made.
    commits: list[int] = []
    monkeypatch.setattr(troupe.session, "commit", lambda: commits.append(1))

    assert retire_as_npc(troupe.storyteller, lena).status_code == 409
    assert commits == []


def test_a_retired_character_is_not_retired_again(troupe: Troupe) -> None:
    lena = member(troupe, "Lena")
    retire(troupe.player, lena, reason="off_field", listed=False)
    refused = retire_as_npc(troupe.storyteller, lena)
    assert refused.status_code == 409
    assert refused.json()["detail"] == "Lena is retired already: make an NPC of it instead."


# --- who may --------------------------------------------------------------------------------


def test_only_its_home_troupes_running_staff_do_it(
    troupe: Troupe, client_for: Callable[[], TestClient]
) -> None:
    lena = member(troupe, "Lena")
    for person in (troupe.player, troupe.narrator):
        assert retire_as_npc(person, lena).status_code in (403, 404), person.handle
        assert preview(person, lena).status_code in (403, 404), person.handle
    stranger = sign_up(client_for, "passerby")
    assert retire_as_npc(stranger, lena).status_code == 404
    assert record(troupe.session, lena).status == "active"
    # Retiring alone stays its player's.
    alone = troupe.storyteller.client.post(
        f"/characters/{lena}/retire", json={"reason": "inactive", "note": "", "listed": False}
    )
    assert alone.status_code == 403
    assert preview(troupe.assistant, lena).status_code == 200


def test_one_with_no_home_troupe_cannot(troupe: Troupe) -> None:
    drifter = new_character(troupe, troupe.player, "Old Tom")
    assert retire_as_npc(troupe.custodian, drifter).status_code == 409


# --- what its player is told ------------------------------------------------------------------


def test_its_player_is_told_it_was_retired_and_nothing_of_the_npc(troupe: Troupe) -> None:
    lena = member(troupe, "Lena", clan="Toreador")
    # Another character keeps them in the troupe, where they read what players read.
    member(troupe, "Mara", clan="Toreador")
    entitle(troupe, lena, "Harpy")
    assert add(troupe.storyteller, lena, "Loyal", reason="Held the door").status_code == 200
    given_item(troupe, lena, **DAGGER)
    for setting in ("chronicle_players", "court_history_players"):
        troupe.storyteller.client.patch(f"/troupes/{troupe.id}", json={setting: True})

    npc = made(
        troupe.storyteller,
        lena,
        reason="off_field",
        note="Gone to another city.",
        titles=True,
        status=True,
        equipment=True,
        boons=True,
        bonds=True,
    )

    assert (
        summaries(troupe.player)[0] == "storyteller retired Lena: Off-field. Gone to another city."
    )
    player = troupe.player.client
    assert player.get(f"/characters/{npc['id']}").status_code == 404
    read = [
        f"/characters/{lena}/log",
        f"/characters/{lena}/timeline",
        f"/characters/{lena}/status",
        f"/characters/{lena}/equipment",
        f"/characters/{lena}/titles",
        f"/troupes/{troupe.id}/whos-who",
        f"/troupes/{troupe.id}/chronicle",
        f"/troupes/{troupe.id}/court-history",
        "/notifications",
        "/characters",
    ]
    for path in read:
        response = player.get(path)
        assert "[NPC]" not in response.text, path
        assert "as an NPC" not in response.text, path
        assert "the NPC" not in response.text, path
    log = character_log(troupe.player, lena)
    assert any(m.startswith("storyteller retired Lena") for m in log)
    assert "Lena (player) gave up Harpy on retiring." in log
    # The chronicle doesn't tell players of someone of that name arriving again.
    chronicle = player.get(f"/troupes/{troupe.id}/chronicle").json()["events"]
    arrivals = [e for e in chronicle if e["kind"] == "arrival"]
    assert npc["id"] not in [e["character_id"] for e in arrivals]


def test_staff_who_play_it_themselves_are_not_told(troupe: Troupe) -> None:
    lena = member(troupe, "Lena", player=troupe.storyteller)
    before = summaries(troupe.storyteller)
    made(troupe.storyteller, lena)
    assert summaries(troupe.storyteller) == before


# --- the boxes --------------------------------------------------------------------------------


def test_nothing_ticked_leaves_all_of_it_with_the_original(ledger: Ledger) -> None:
    troupe = ledger.troupe
    boon = ledger.one(ledger.agnes, ledger.bram)
    given_item(troupe, ledger.agnes, **DAGGER)
    found = preview(troupe.storyteller, ledger.agnes).json()
    assert found == {"titles": [], "status": 0, "equipment": 1, "boons": 1, "bonds": 0}

    npc = made(troupe.storyteller, ledger.agnes)

    assert npc["name"] == "[NPC] Agnes"
    assert items(troupe.player, ledger.agnes) == ["Silver Dagger"]
    assert items(troupe.storyteller, npc["id"]) == []
    assert ledger.get(boon).json()["debtor"]["character_id"] == ledger.agnes


def test_its_titles_pass_to_the_npc_and_the_history_reads_rightly(troupe: Troupe) -> None:
    lena = member(troupe, "Lena", clan="Toreador")
    entitle(troupe, lena, "Harpy")
    assert preview(troupe.lead, lena).json()["titles"] == ["Harpy"]

    npc = made(troupe.storyteller, lena, listed=False, titles=True)

    # It is named as the original, for everyone on the Who's Who reads its name.
    assert npc["name"] == "Lena"
    shown = whos_who(troupe.lead, troupe)
    assert set(everywhere(shown)) == {"Lena"}
    assert [e["character_id"] for e in shown["entries"]] == [npc["id"]]
    holdings = troupe.session.scalars(
        select(TitleHolding).order_by(TitleHolding.began_at, TitleHolding.id)
    ).all()
    assert [(str(h.character_id), h.name, h.began_how, h.ended_how) for h in holdings] == [
        (lena, "Harpy", "given", "retired"),
        (npc["id"], "Harpy", "given", None),
    ]
    assert any("which took its titles (Harpy)" in m for m in character_log(troupe.lead, lena))
    assert not any("titles (Harpy)" in m for m in character_log(troupe.player, lena))


def test_titles_not_ticked_are_given_up(troupe: Troupe) -> None:
    lena = member(troupe, "Lena", clan="Toreador")
    entitle(troupe, lena, "Harpy")
    made(troupe.storyteller, lena)
    assert everywhere(whos_who(troupe.lead, troupe)) == []


@pytest.mark.parametrize("ticked", [True, False])
def test_its_status_goes_only_if_ticked(troupe: Troupe, ticked: bool) -> None:
    lena = member(troupe, "Lena")
    assert add(troupe.storyteller, lena, "Loyal", reason="Held the door").status_code == 200

    npc = made(troupe.storyteller, lena, status=ticked)

    on_npc, on_original = held(troupe.storyteller, npc["id"]), held(troupe.storyteller, lena)
    assert (on_npc, on_original) == ((["Loyal"], []) if ticked else ([], ["Loyal"]))
    assert npc["name"] == "[NPC] Lena"


def test_a_boonbreakers_mark_and_its_disgraced_stay(
    client_for: Callable[[], TestClient], session: Session
) -> None:
    breakers = Breakers(Troupe(client_for, session))
    staff = breakers.troupe.storyteller
    owes = breakers.one(breakers.cosima, breakers.agnes)
    declared = breakers.declare(breakers.cosima, refused_boon_id=owes["id"])
    assert declared.status_code == 201, declared.text
    assert preview(staff, breakers.cosima).json()["status"] == 0

    npc = made(staff, breakers.cosima, status=True, boons=True)

    assert held(staff, breakers.cosima) == ["Disgraced"]
    assert held(staff, npc["id"]) == []


def test_its_equipment_goes_if_ticked_with_its_history(troupe: Troupe) -> None:
    lena = member(troupe, "Lena")
    given_item(troupe, lena, **DAGGER)

    npc = made(troupe.storyteller, lena, equipment=True)

    assert items(troupe.storyteller, npc["id"]) == ["Silver Dagger"]
    assert items(troupe.player, lena) == []


def test_its_boons_go_if_ticked_and_the_other_side_sees_no_change(ledger: Ledger) -> None:
    troupe = ledger.troupe
    see = troupe.storyteller.client.put(
        f"/troupes/{troupe.id}/boon-players", json={"see": "owed", "settle": False}
    )
    assert see.status_code == 200, see.text
    owed = ledger.one(ledger.agnes, ledger.bram, kind="major")
    held_by = ledger.one(ledger.vidal, ledger.agnes)
    settled = ledger.one(ledger.agnes, ledger.bram, kind="trivial")
    assert ledger.act(settled, "settle", how="called_in").status_code == 200
    bram = f"/characters/{ledger.bram}/play-boons"
    before = ledger.other.client.get(bram)
    assert before.status_code == 200, before.text

    npc = made(troupe.storyteller, ledger.agnes, reason="final_death", listed=True, boons=True)

    assert npc["name"] == "Agnes"
    after = ledger.other.client.get(bram).json()
    for side in ("owes", "owed"):
        assert [{**b, "other_id": None} for b in after[side]] == [
            {**b, "other_id": None} for b in before.json()[side]
        ]
    assert ledger.get(owed).json()["debtor"]["character_id"] == npc["id"]
    assert ledger.get(held_by).json()["creditor"]["character_id"] == npc["id"]
    # One settled was the original's, and stays so.
    kept = troupe.session.get_one(Boon, uuid.UUID(settled["id"]))
    troupe.session.refresh(kept)
    assert str(kept.debtor_id) == ledger.agnes
    # Its own log says it, in a line the Harpy never reads.
    line = troupe.session.scalars(
        select(BoonEvent)
        .where(BoonEvent.boon_id == uuid.UUID(owed["id"]))
        .order_by(BoonEvent.id.desc())
    ).first()
    assert line is not None
    assert (line.kind, line.role) == ("edited", "staff")
    assert line.changes == {"debtor": ["Agnes", "Agnes (NPC)"]}


def test_a_harpy_does_not_read_that_a_boon_went_to_an_npc(ledger: Ledger) -> None:
    troupe = ledger.troupe
    access = troupe.storyteller.client.put(
        f"/troupes/{troupe.id}/boon-harpy", json={"access": "full"}
    )
    assert access.status_code == 200, access.text
    choose_sect = {"category": "sect", "name": "Camarilla", "rating": None}
    ledger.other.client.put(f"/characters/{ledger.bram}/traits", json=choose_sect)
    entitle(troupe, ledger.bram, "Harpy")
    boon = ledger.one(ledger.agnes, ledger.vidal)
    seen = ledger.get(boon, by=ledger.other)
    assert seen.status_code == 200, seen.text

    made(troupe.storyteller, ledger.agnes, boons=True)

    after = ledger.get(boon, by=ledger.other).json()
    assert after["debtor"]["name"] == "Agnes"
    assert after["debtor"]["kind"] is None
    assert len(after["events"]) == len(seen.json()["events"])
    assert "NPC" not in json.dumps(after)


def test_ticked_a_dead_regnants_bond_goes_on_and_not_ticked_it_fades(scene: Scene) -> None:
    troupe = scene.troupe
    scene.drunk(scene.bram, scene.agnes, "2026-10-03", "2026-10-04")
    card = scene.card(scene.bram, scene.other).json()
    log = scene.character_log(scene.bram, scene.other)

    npc = made(troupe.storyteller, scene.agnes, reason="final_death", bonds=True)

    assert npc["name"] == "Agnes"
    (bond,) = scene.bonds()
    assert (bond["status"], bond["regnant"]["character_id"]) == ("active", npc["id"])
    # The thrall's player sees what they saw, and is told nothing.
    assert scene.card(scene.bram, scene.other).json() == card
    assert scene.character_log(scene.bram, scene.other) == log

    scene.drunk(scene.cora, scene.bram, "2026-10-05")
    made(troupe.storyteller, scene.bram, reason="final_death")
    fading = [b["status"] for b in scene.bonds() if b["regnant"]["character_id"] == scene.bram]
    assert fading == ["fading"]


def test_ticked_a_thralls_bond_goes_with_it(scene: Scene) -> None:
    scene.drunk(scene.agnes, scene.bram, "2026-10-03")
    npc = made(scene.troupe.storyteller, scene.agnes, reason="final_death", bonds=True)
    (bond,) = scene.bonds()
    assert (bond["status"], bond["thrall"]["character_id"]) == ("active", npc["id"])


@pytest.mark.usefixtures("ghoul_rules")
@pytest.mark.parametrize("ticked", [True, False])
def test_a_ghouls_domitor_goes_with_its_bond(troupe: Troupe, ticked: bool) -> None:
    """Its player plays the domitor too, so could open it from the ghoul's page (#1732)."""
    track(troupe)
    ghoul, lena = vivian(troupe), member(troupe, "Lena", clan="Toreador")
    assert bind(troupe.storyteller, ghoul, {"character_id": lena}).status_code == 200
    # Bound by its sheet, but to no blood: its bond was broken.
    other = npc_of_kind(troupe, name="Igor", npc_kind="ghoul")["id"]
    assert bind(troupe.storyteller, other, {"character_id": lena}).status_code == 200
    (bond,) = between(troupe, "Igor", "Lena")
    broken = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/bonds/{bond['id']}/break", json={"reason": "A year apart"}
    )
    assert broken.status_code == 200, broken.text

    def shown() -> list[Any]:
        paths = ("domitor", "sheet", "log", "timeline", "bonds", "play/reference")
        found = [troupe.player.client.get(f"/characters/{ghoul}/{path}") for path in paths]
        assert [r.status_code for r in found] == [200] * len(paths)
        return [
            *(r.json() for r in found),
            quote(troupe.player, ghoul, "disciplines", "Auspex", 4).json(),
        ]

    before = shown()

    npc = made(troupe.storyteller, lena, reason="off_field", bonds=ticked)

    has = npc["id"] if ticked else lena
    assert domitor(troupe.storyteller, ghoul)["character_id"] == has
    assert domitor(troupe.storyteller, other)["character_id"] == lena
    # Nothing its player reads has changed, the link to the domitor included.
    assert shown() == before
    assert record(troupe.session, ghoul).domitor_id == uuid.UUID(has)


# --- one its player retired already -------------------------------------------------------------


def test_an_npc_of_a_retired_character_takes_what_is_ticked(scene: Scene) -> None:
    troupe = scene.troupe
    scene.drunk(scene.bram, scene.agnes, "2026-10-03")
    given_item(troupe, scene.agnes, **DAGGER)
    retire(troupe.player, scene.agnes, reason="final_death", listed=False)
    assert [b["status"] for b in scene.bonds()] == ["fading"]
    assert preview(troupe.storyteller, scene.agnes).json() == {
        "titles": [],
        "status": 0,
        "equipment": 1,
        "boons": 0,
        "bonds": 1,
    }
    before = summaries(troupe.player)

    response = troupe.storyteller.client.post(
        f"/characters/{scene.agnes}/npc-copy", json={"equipment": True, "bonds": True}
    )

    assert response.status_code == 201, response.text
    npc = response.json()["character"]
    assert items(troupe.storyteller, npc["id"]) == ["Silver Dagger"]
    # Its regnant is in play after all, so the bond is felt again.
    assert [(b["status"], b["regnant"]["character_id"]) for b in scene.bonds()] == [
        ("active", npc["id"])
    ]
    assert summaries(troupe.player) == before
    assert not any("NPC" in m for m in character_log(troupe.player, scene.agnes))


def test_an_active_one_is_still_not_copied_without_retiring_it(troupe: Troupe) -> None:
    lena = member(troupe, "Lena")
    assert copy(troupe.storyteller, lena).status_code == 409


def test_what_the_troupe_does_not_track_is_neither_offered_nor_moved(ledger: Ledger) -> None:
    boon = ledger.one(ledger.agnes, ledger.bram)
    assert ledger.switch(False).status_code == 200
    assert preview(ledger.troupe.storyteller, ledger.agnes).json()["boons"] == 0
    made(ledger.troupe.storyteller, ledger.agnes, boons=True)
    assert ledger.switch(True).status_code == 200
    assert ledger.get(boon).json()["debtor"]["character_id"] == ledger.agnes
