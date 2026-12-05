"""Sect status on the character (horatio.sect_status): derived from titles, social age
and merits; fleeting and negative status held with its patron, as the troupe's Status
on sheets setting allows; the caps, bans, Disgraced, and negative status ending."""

import uuid
from collections.abc import Callable
from copy import copy
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import sect_status, troupe_zones
from horatio.models import (
    AuditEvent,
    Boon,
    Character,
    CharacterTitle,
    CharacterTrait,
    HeldStatus,
    PlayGame,
    TraitCategory,
    TraitDefinition,
    User,
)
from horatio.models import Troupe as TroupeRecord
from horatio.renames import add_months
from horatio.sheets import apply_grants
from tests.api_helpers import Person, Troupe, backstory_optional, new_character, sign_up
from tests.test_troupe_rule_zones import LATE_ON_THE_31ST, in_new_york


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def choose(person: Person, character_id: str, category: str, name: str) -> None:
    response = person.client.put(
        f"/characters/{character_id}/traits",
        json={"category": category, "name": name, "rating": None},
    )
    assert response.status_code == 200, response.text


def make_home(troupe: Troupe, player: Person, character_id: str) -> None:
    asked = player.client.post(
        f"/characters/{character_id}/home-troupe", json={"troupe_id": troupe.id}
    )
    assert asked.status_code == 201, asked.text
    approved = troupe.lead.client.post(f"/approvals/{asked.json()['id']}/approve", json={})
    assert approved.status_code == 200, approved.text


def member(
    troupe: Troupe,
    name: str = "Agnes",
    *,
    sect: str = "Camarilla",
    clan: str = "Ventrue",
    player: Person | None = None,
) -> str:
    """A PC of `sect` whose home troupe is `troupe`."""
    player = player or troupe.player
    character_id = new_character(troupe, player, name, clan=clan)
    choose(player, character_id, "sect", sect)
    make_home(troupe, player, character_id)
    return character_id


def npc(troupe: Troupe, name: str, sect: str) -> str:
    made = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/npcs", json={"name": name, "wizard": False}
    )
    assert made.status_code == 201, made.text
    npc_id: str = made.json()["id"]
    rated = troupe.storyteller.client.put(
        f"/characters/{npc_id}/npc/ratings",
        json={"category": "sect", "name": sect, "rating": None},
    )
    assert rated.status_code == 200, rated.text
    return npc_id


def entitle(troupe: Troupe, character_id: str, *names: str) -> None:
    given = troupe.storyteller.client.put(
        f"/troupes/{troupe.id}/characters/{character_id}/titles", json={"titles": list(names)}
    )
    assert given.status_code == 200, given.text


def status(person: Person, character_id: str) -> dict[str, Any]:
    response = person.client.get(f"/characters/{character_id}/status")
    assert response.status_code == 200, response.text
    return response.json()


def add(person: Person, character_id: str, name: str, **body: Any) -> Any:
    body.setdefault("patron_text", "Prince Varga")
    return person.client.post(f"/characters/{character_id}/status", json={"name": name, **body})


def held(person: Person, character_id: str) -> list[str]:
    return [h["name"] for h in status(person, character_id)["held"]]


def held_id(person: Person, character_id: str, name: str) -> str:
    return next(h["id"] for h in status(person, character_id)["held"] if h["name"] == name)


def remove(person: Person, character_id: str, held: str, reason: str = "") -> Any:
    return person.client.post(
        f"/characters/{character_id}/status/{held}/remove", json={"reason": reason}
    )


def put_trait(session: Session, character_id: str, category: str, name: str, rating: int) -> None:
    definition = session.scalars(
        select(TraitDefinition)
        .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
        .where(TraitCategory.key == category, TraitDefinition.name == name)
    ).one()
    session.add(
        CharacterTrait(
            character_id=uuid.UUID(character_id),
            trait_definition_id=definition.id,
            rating=rating,
        )
    )
    session.flush()


def logged(session: Session, character_id: str, action: str) -> list[dict[str, Any]]:
    return [
        e.data
        for e in session.scalars(
            select(AuditEvent)
            .where(AuditEvent.character_id == uuid.UUID(character_id), AuditEvent.action == action)
            .order_by(AuditEvent.created_at, AuditEvent.id)
        )
    ]


# --- who adds and removes it --------------------------------------------------------------------


def test_a_player_keeps_their_own_status_naming_the_patron(troupe: Troupe) -> None:
    agnes = member(troupe)

    assert add(troupe.player, agnes, "Loyal", patron_text="").status_code == 422
    added = add(troupe.player, agnes, "Loyal", story="For holding the door at Elysium.")

    assert added.status_code == 200, added.text
    [loyal] = added.json()["held"]
    assert (loyal["name"], loyal["type"], loyal["patron"]["words"]) == (
        "Loyal",
        "Fleeting",
        "Prince Varga",
    )
    assert loyal["place"] == "Lords of the Night"
    assert loyal["given_on"] == datetime.now(UTC).date().isoformat()
    assert loyal["can_remove"]

    removed = remove(troupe.player, agnes, loyal["id"])

    assert removed.status_code == 200, removed.text
    assert removed.json()["held"] == []
    log = [e["message"] for e in troupe.player.client.get(f"/characters/{agnes}/log").json()]
    assert "player gave Agnes the fleeting status Loyal, from Prince Varga." in log
    assert "player removed Agnes's Loyal (from Prince Varga)." in log


def test_in_a_staff_only_troupe_only_staff_change_status(troupe: Troupe) -> None:
    agnes = member(troupe)
    set_to = troupe.storyteller.client.patch(f"/troupes/{troupe.id}", json={"status_by": "staff"})
    assert set_to.status_code == 200, set_to.text
    assert set_to.json()["status_by"] == "staff"
    assert (
        troupe.assistant.client.patch(
            f"/troupes/{troupe.id}", json={"status_by": "players"}
        ).status_code
        == 403
    )

    refused = add(troupe.player, agnes, "Loyal")
    assert refused.status_code == 409
    assert "Only staff" in refused.json()["detail"]
    assert status(troupe.player, agnes)["acting"] is None

    # Staff say why, for the log.
    assert add(troupe.assistant, agnes, "Loyal").status_code == 422
    assert add(troupe.assistant, agnes, "Loyal", reason="Defended Elysium").status_code == 200
    loyal = held_id(troupe.player, agnes, "Loyal")

    assert remove(troupe.player, agnes, loyal).status_code == 409
    assert remove(troupe.narrator, agnes, loyal).status_code == 404
    assert remove(troupe.assistant, agnes, loyal, reason="Spent at game").status_code == 200
    assert held(troupe.player, agnes) == []
    assert logged(troupe.session, agnes, "status.removed")[0]["reason"] == "Spent at game"


def test_status_is_not_bought_on_the_sheet(troupe: Troupe) -> None:
    agnes = member(troupe)

    bought = troupe.player.client.put(
        f"/characters/{agnes}/traits",
        json={"category": "status_traits", "name": "Loyal", "rating": 1},
    )

    assert bought.status_code == 422
    assert "Status section" in bought.json()["detail"]


def test_only_its_own_sects_status_and_only_while_accepted(troupe: Troupe) -> None:
    agnes = member(troupe)
    unaligned = new_character(troupe, troupe.player, "Bertrand")
    make_home(troupe, troupe.player, unaligned)

    assert add(troupe.player, unaligned, "Loyal").status_code == 409
    assert status(troupe.player, unaligned)["accepted"] is None
    # Devout is the Sabbat's; abiding status comes from titles alone.
    assert add(troupe.player, agnes, "Devout").status_code == 422
    assert add(troupe.player, agnes, "Authority").status_code == 422
    found = status(troupe.player, agnes)
    assert found["accepted"] == "Acknowledged"
    # What Accepted status does, for the tab's list.
    assert found["about"]["Acknowledged"]["type"] == "Accepted"
    addable = {s["name"] for s in found["addable"]}
    assert {"Loyal", "Warned", "Acclaimed"} <= addable
    assert not addable & {"Devout", "Authority", "Acknowledged"}


def test_changing_sect_clears_held_status(troupe: Troupe) -> None:
    agnes = new_character(troupe, troupe.player, "Agnes", clan="Ventrue")
    choose(troupe.player, agnes, "sect", "Camarilla")
    assert add(troupe.player, agnes, "Loyal").status_code == 200

    choose(troupe.player, agnes, "sect", "Anarch")

    assert held(troupe.player, agnes) == []
    [cleared] = logged(troupe.session, agnes, "status.cleared")
    assert (cleared["statuses"], cleared["sect"]) == ("Loyal", "Anarch")


# --- naming the patron --------------------------------------------------------------------------


def test_the_patron_list_is_the_home_troupes_pcs_and_its_titled_npcs_of_the_sect(
    troupe: Troupe, client_for: Callable[[], TestClient]
) -> None:
    agnes = member(troupe)
    other = sign_up(client_for, "other")
    elena = member(troupe, "Elena Varga", player=other)
    member(troupe, "Tomas Reyes", player=other)
    entitle(troupe, elena, "Prince")
    sheriff = npc(troupe, "Sheriff Okafor", "Camarilla")
    entitle(troupe, sheriff, "Sheriff")
    npc(troupe, "Untitled Udo", "Camarilla")
    bishop = npc(troupe, "Bishop Rook", "Sabbat")
    entitle(troupe, bishop, "Bishop")

    patrons = troupe.player.client.get(f"/characters/{agnes}/status/patrons").json()

    assert [(p["name"], p["kind"], p["title"]) for p in patrons] == [
        ("Elena Varga", "pc", "Prince"),
        ("Sheriff Okafor", "npc", "Sheriff"),
        ("Tomas Reyes", "pc", ""),
    ]

    # A pick alone, with the title held then kept with the record.
    picked = add(troupe.player, agnes, "Loyal", patron_id=elena, patron_text="")
    assert picked.status_code == 200, picked.text
    [loyal] = picked.json()["held"]
    assert loyal["patron"]["words"] == "Elena Varga (Prince at the time)"
    # Not someone off the list.
    assert add(troupe.player, agnes, "Loyal", patron_id=bishop).status_code == 422

    # A rename shows; the title stays the one held then.
    entitle(troupe, elena)
    troupe.session.get_one(Character, uuid.UUID(elena)).name = "Elena Varga-Sforza"
    troupe.session.flush()
    [loyal] = status(troupe.player, agnes)["held"]
    assert loyal["patron"]["words"] == "Elena Varga-Sforza (Prince at the time)"


# --- derived status -----------------------------------------------------------------------------


def test_a_princes_status_comes_from_the_title_and_an_elders_from_social_age(
    troupe: Troupe,
) -> None:
    prince = member(troupe, "Elena")
    entitle(troupe, prince, "Prince")
    elder = member(troupe, "Old Mother")
    put_trait(troupe.session, elder, "backgrounds", "Generation", 3)

    derived = status(troupe.player, prince)["derived"]
    assert [(d["name"], d["source"], d["kind"]) for d in derived] == [
        ("Authority", "Prince", "title"),
        ("Commander", "Prince", "title"),
        ("Sovereign", "Prince", "title"),
    ]
    assert derived[0]["troupe_name"] == "Lords of the Night"
    derived = status(troupe.player, elder)["derived"]
    assert [(d["name"], d["source"]) for d in derived] == [
        ("Confirmed", "Elder"),
        ("Established", "Elder"),
        ("Privileged", "Elder"),
    ]


def test_a_title_of_another_sect_gives_no_status(troupe: Troupe) -> None:
    baron = member(troupe, "Rook", sect="Sabbat", clan="Lasombra")
    # Held from before titles had sects: one can no longer be given (#256).
    troupe.session.add(
        CharacterTitle(troupe_id=uuid.UUID(troupe.id), character_id=uuid.UUID(baron), name="Prince")
    )
    troupe.session.commit()

    assert status(troupe.player, baron)["derived"] == []


def test_carried_takes_one_abiding_source_and_the_cap(troupe: Troupe) -> None:
    agnes = member(troupe)
    entitle(troupe, agnes, "Seneschal", "Primogen")
    put_trait(troupe.session, agnes, "backgrounds", "Generation", 3)
    for _ in range(2):
        assert add(troupe.player, agnes, "Loyal").status_code == 200
    assert add(troupe.player, agnes, "Warned").status_code == 200
    character = troupe.session.get_one(Character, uuid.UUID(agnes))
    troupe_id = uuid.UUID(troupe.id)

    def carried(**options: Any) -> list[tuple[str, str]]:
        found = sect_status.carried(troupe.session, character, troupe_id, **options)
        return [(c.name, c.source) for c in found]

    # Only the active title is a source: the higher, given together; and none of
    # its conditional status.
    assert carried()[:1] == [("Noble", "Seneschal")]
    assert [n for n, _ in carried()] == ["Noble", "Warned", "Loyal", "Loyal"]
    assert carried(abiding_source="Primogen")[:1] == [("Noble", "Seneschal")]
    assert [n for n, _ in carried(abiding_source="Seneschal", absent={"Prince"})][:2] == [
        "Noble",
        "Authority",
    ]
    assert [n for n, _ in carried(abiding_source="Elder")][:3] == [
        "Confirmed",
        "Established",
        "Privileged",
    ]
    switched = troupe.player.client.put(
        f"/characters/{agnes}/titles/active", json={"name": "Primogen"}
    )
    assert switched.status_code == 200, switched.text
    troupe.session.expire_all()
    assert carried()[:1] == [("Noble", "Primogen")]


# --- caps and bans ------------------------------------------------------------------------------


def test_a_sixth_fleeting_status_asks_which_to_give_up(troupe: Troupe) -> None:
    agnes = member(troupe)
    for name in ("Loyal", "Courteous", "Defender", "Favored", "Honorable"):
        assert add(troupe.player, agnes, name).status_code == 200

    asked = add(troupe.player, agnes, "Triumphant")

    assert asked.status_code == 409
    assert "choose one to give up" in asked.json()["detail"]
    favored = held_id(troupe.player, agnes, "Favored")
    given = add(troupe.player, agnes, "Triumphant", give_up=favored)
    assert given.status_code == 200, given.text
    assert sorted(held(troupe.player, agnes)) == [
        "Courteous",
        "Defender",
        "Honorable",
        "Loyal",
        "Triumphant",
    ]
    assert logged(troupe.session, agnes, "status.given_up")[0]["status"] == "Favored"
    # Negative status has no cap.
    assert add(troupe.player, agnes, "Warned").status_code == 200


def test_a_lesser_ban_caps_fleeting_status_at_3_unless_staff_exempt_it(troupe: Troupe) -> None:
    # The Gangrel are no pillar clan of the Camarilla.
    agnes = member(troupe, clan="Gangrel")
    found = status(troupe.player, agnes)
    assert found["fleeting_cap"] == 3
    pillar = next(b for b in found["bans"] if b["applies_to"].startswith("Not Embraced"))
    assert (pillar["level"], pillar["by_sheet"], pillar["applies"]) == ("lesser", True, True)
    for name in ("Loyal", "Courteous", "Defender"):
        assert add(troupe.player, agnes, name).status_code == 200
    assert add(troupe.player, agnes, "Favored").status_code == 409

    path = f"/characters/{agnes}/status/bans"
    exempt = {"ban": pillar["key"], "mark": "exempt", "reason": "The Prince's word"}
    assert troupe.player.client.put(path, json=exempt).status_code == 409
    assert troupe.storyteller.client.put(path, json={**exempt, "reason": ""}).status_code == 422
    marked = troupe.storyteller.client.put(path, json=exempt)

    assert marked.status_code == 200, marked.text
    assert marked.json()["fleeting_cap"] == 5
    assert add(troupe.player, agnes, "Favored").status_code == 200

    # A ban the sheet cannot show, marked by staff.
    caitiff = {"ban": "Has committed diablerie.", "mark": "applies", "reason": "Witnessed"}
    assert troupe.storyteller.client.put(path, json=caitiff).json()["fleeting_cap"] == 1


def test_merits_and_flaws_move_the_fleeting_cap_and_say_why(troupe: Troupe) -> None:
    agnes = member(troupe)
    put_trait(troupe.session, agnes, "flaws", "Tainted Embrace", 2)
    found = status(troupe.player, agnes)
    assert (found["fleeting_cap"], found["cap_why"]) == (4, ["Tainted Embrace: 1 less"])
    for name in ("Loyal", "Courteous", "Defender", "Favored"):
        assert add(troupe.player, agnes, name).status_code == 200
    refused = add(troupe.player, agnes, "Honorable")
    assert refused.status_code == 409
    assert "Tainted Embrace: 1 less" in refused.json()["detail"]

    # Reputation carries one more (p. 252).
    put_trait(troupe.session, agnes, "merits", "Reputation", 2)
    found = status(troupe.player, agnes)
    assert (found["fleeting_cap"], found["cap_why"]) == (
        5,
        ["Reputation: 1 more", "Tainted Embrace: 1 less"],
    )


def boons_ban(person: Person, character_id: str) -> dict[str, Any]:
    found = status(person, character_id)["bans"]
    return next(b for b in found if b["key"] == sect_status.NO_BOONS_BAN)


def register_boon(troupe: Troupe, debtor: Any, creditor: Any) -> str:
    made = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/boons",
        json={
            "boons": [
                {
                    "debtor": debtor,
                    "creditor": creditor,
                    "kind": "minor",
                    "made_on": "2026-10-03",
                    "reason": "Information",
                }
            ],
            "note": "",
        },
    )
    assert made.status_code == 201, made.text
    boon_id: str = made.json()[0]["id"]
    return boon_id


def switch(troupe: Troupe, setting: str, on: bool, by: Person | None = None) -> Any:
    """Switch the boon ledger ("boon-ledger") or its judging the ban ("boon-ban")."""
    return (by or troupe.storyteller).client.put(f"/troupes/{troupe.id}/{setting}", json={"on": on})


def test_the_boon_ledger_judges_the_ban_on_no_boons_registered(troupe: Troupe) -> None:
    # p. 403: a lesser ban on a Camarilla member with no boons registered with the Harpy.
    agnes = member(troupe)
    # Without a ledger the sheet can't tell: staff say, as before.
    ban = boons_ban(troupe.player, agnes)
    assert (ban["by_sheet"], ban["from_ledger"], ban["applies"]) == (None, False, False)

    # A ledger alone doesn't judge it: the troupe's ledger may not hold every boon yet.
    assert switch(troupe, "boon-ledger", True).status_code == 200
    ban = boons_ban(troupe.player, agnes)
    assert (ban["by_sheet"], ban["from_ledger"], ban["applies"]) == (None, False, False)
    assert status(troupe.player, agnes)["fleeting_cap"] == 5

    # Judged by the ledger, none registered: it applies, and cuts fleeting status to 3.
    assert switch(troupe, "boon-ban", True).status_code == 200
    found = status(troupe.player, agnes)
    ban = boons_ban(troupe.player, agnes)
    assert (ban["by_sheet"], ban["from_ledger"], ban["applies"]) == (True, True, True)
    assert found["fleeting_cap"] == 3

    # A pending boon was never registered, nor a void one.
    boon_id = register_boon(troupe, {"character_id": agnes}, {"name": "Vidal"})
    record = troupe.session.get(Boon, uuid.UUID(boon_id))
    assert record is not None
    record.state = "pending"
    troupe.session.commit()
    assert boons_ban(troupe.player, agnes)["applies"] is True
    record.state = "registered"
    troupe.session.commit()
    boons = f"/troupes/{troupe.id}/boons/{boon_id}"
    voided = troupe.storyteller.client.post(f"{boons}/void", json={"note": "Entered twice"})
    assert voided.status_code == 200, voided.text
    assert boons_ban(troupe.player, agnes)["applies"] is True

    # One registered, owed to her or by her, standing or settled: it doesn't.
    reopened = troupe.storyteller.client.post(f"{boons}/reopen", json={"note": "Not twice"})
    assert reopened.status_code == 200, reopened.text
    ban = boons_ban(troupe.player, agnes)
    assert (ban["by_sheet"], ban["applies"]) == (False, False)
    assert status(troupe.player, agnes)["fleeting_cap"] == 5
    settled = troupe.storyteller.client.post(
        f"{boons}/settle", json={"how": "called_in", "note": ""}
    )
    assert settled.status_code == 200, settled.text
    assert boons_ban(troupe.player, agnes)["applies"] is False

    # Staff's mark still overrides the ledger.
    path = f"/characters/{agnes}/status/bans"
    marked = troupe.storyteller.client.put(
        path, json={"ban": sect_status.NO_BOONS_BAN, "mark": "applies", "reason": "Unpaid"}
    )
    assert marked.status_code == 200, marked.text
    ban = boons_ban(troupe.player, agnes)
    assert (ban["by_sheet"], ban["marked"], ban["applies"]) == (False, True, True)

    # Switched off, either setting, the ledger says nothing again: only the mark stands.
    assert switch(troupe, "boon-ban", False).status_code == 200
    ban = boons_ban(troupe.player, agnes)
    assert (ban["by_sheet"], ban["from_ledger"], ban["applies"]) == (None, False, True)
    assert switch(troupe, "boon-ban", True).status_code == 200
    assert switch(troupe, "boon-ledger", False).status_code == 200
    ban = boons_ban(troupe.player, agnes)
    assert (ban["by_sheet"], ban["from_ledger"], ban["applies"]) == (None, False, True)


def test_both_sides_of_a_registered_boon_are_clear_of_the_ban(troupe: Troupe) -> None:
    agnes = member(troupe)
    bram = member(troupe, "Bram", player=sign_up(troupe.client_for, "bramsplayer"))
    for setting in ("boon-ledger", "boon-ban"):
        assert switch(troupe, setting, True).status_code == 200
    register_boon(troupe, {"character_id": bram}, {"character_id": agnes})
    # Both sides of a registered boon are clear of the ban.
    assert boons_ban(troupe.player, agnes)["applies"] is False
    assert boons_ban(troupe.storyteller, bram)["applies"] is False


def test_a_standing_boon_with_someone_gone_counts_until_the_court_knows(
    troupe: Troupe,
) -> None:
    # As the Harpy's standings judge it (horatio.court_knows, #754): gone only once the
    # Who's Who lists them; a settled boon stays on record whoever has left.
    agnes = member(troupe)
    brams_player = sign_up(troupe.client_for, "bramsowner")
    bram = member(troupe, "Bram", player=brams_player)
    for setting in ("boon-ledger", "boon-ban"):
        assert switch(troupe, setting, True).status_code == 200
    boon_id = register_boon(troupe, {"character_id": bram}, {"character_id": agnes})

    def retire(listed: bool) -> None:
        gone = brams_player.client.post(
            f"/characters/{bram}/retire", json={"reason": "final_death", "listed": listed}
        )
        assert gone.status_code < 300, gone.text

    # Retired, but not listed: the court hasn't heard, so the boon still counts.
    retire(listed=False)
    assert boons_ban(troupe.player, agnes)["applies"] is False

    # Listed as Final Death: the boon stands with no one to pay it, so the ban applies.
    record = troupe.session.get(Character, uuid.UUID(bram))
    assert record is not None
    record.left_listed = True
    troupe.session.commit()
    assert boons_ban(troupe.player, agnes)["applies"] is True

    # Settled, it is on record whoever has left.
    settled = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/boons/{boon_id}/settle", json={"how": "forgiven", "note": ""}
    )
    assert settled.status_code == 200, settled.text
    assert boons_ban(troupe.player, agnes)["applies"] is False


def test_only_storytellers_switch_judging_the_ban_and_it_is_logged(troupe: Troupe) -> None:
    for person in (troupe.assistant, troupe.narrator, troupe.player):
        assert switch(troupe, "boon-ban", True, by=person).status_code == 403
    switched = switch(troupe, "boon-ban", True)
    assert switched.status_code == 200, switched.text
    assert switched.json()["boons_judge_ban"] is True
    # The same again isn't logged twice.
    assert switch(troupe, "boon-ban", True).status_code == 200
    log = troupe.lead.client.get(f"/troupes/{troupe.id}/log").json()
    said = [e["message"] for e in log if "judging the ban" in e["message"]]
    assert said == [
        "storyteller switched judging the ban on no boons registered from the boon ledger on."
    ]


def test_the_settings_share_carries_judging_the_ban(troupe: Troupe) -> None:
    from tests.test_api_troupe_settings_share import apply, exported, second

    assert switch(troupe, "boon-ban", True).status_code == 200
    document = exported(troupe.storyteller, troupe.id)
    at_game = document["sections"]["at_game"]
    assert {"type": "setting", "key": "boons_judge_ban", "value": True} in at_game

    fresh = second(troupe)
    applied = apply(troupe.storyteller, fresh, document, from_troupe_id=troupe.id)
    assert applied.status_code == 200, applied.text
    copied = troupe.storyteller.client.get(f"/troupes/{fresh}")
    assert copied.json()["boons_judge_ban"] is True


def test_a_flaws_penalty_adds_to_a_ban(troupe: Troupe) -> None:
    # The Gangrel are no pillar clan of the Camarilla: a lesser ban, 3, and 1 less.
    agnes = member(troupe, clan="Gangrel")
    put_trait(troupe.session, agnes, "flaws", "Tainted Embrace", 2)

    found = status(troupe.player, agnes)

    assert (found["fleeting_cap"], found["cap_why"]) == (
        2,
        ["a lesser ban: 3", "Tainted Embrace: 1 less"],
    )


def test_a_neonate_accused_of_heresy_is_under_the_caitiffs_greater_ban(troupe: Troupe) -> None:
    agnes = member(troupe)
    put_trait(troupe.session, agnes, "flaws", "Accused of Heresy", 2)

    found = status(troupe.player, agnes)

    heresy = next(b for b in found["bans"] if "Accused of Heresy" in b["applies_to"])
    assert (heresy["level"], heresy["page"], heresy["applies"]) == ("greater", "405", True)
    assert (found["fleeting_cap"], found["cap_why"]) == (1, ["a greater ban: 1"])


# --- bans on clans (issue #553) -----------------------------------------------------------------


def ban_on(found: dict[str, Any], key: str) -> dict[str, Any] | None:
    return next((b for b in found["bans"] if b["key"] == key), None)


def ban_clans(troupe: Troupe, key: str, clans: list[str]) -> Any:
    return troupe.storyteller.client.put(
        f"/troupes/{troupe.id}/status-ban-clans", json={"key": key, "clans": clans}
    )


def other_troupe(troupe: Troupe) -> Troupe:
    """A second troupe with the same staff."""
    made = troupe.custodian.client.post(
        "/troupes", json={"name": "Court of Owls", "lead_handle": troupe.lead.handle}
    )
    assert made.status_code == 201, made.text
    other = copy(troupe)
    other.id = made.json()["id"]
    backstory_optional(troupe.session, other.id)
    added = troupe.lead.client.put(
        f"/troupes/{other.id}/staff",
        json={"handle": troupe.storyteller.handle, "role": "storyteller"},
    )
    assert added.status_code == 200, added.text
    return other


def pillar_applies(troupe: Troupe, character_id: str) -> bool:
    pillar = ban_on(status(troupe.player, character_id), "pillar_clans")
    assert pillar is not None
    return pillar["applies"]


def test_the_pillar_clans_are_volume_iis_by_default(troupe: Troupe) -> None:
    """Volume II (pp. 16-17): the Brujah have left the Camarilla, the Assamite stay."""
    brujah = member(troupe, "Bruno", clan="Brujah")
    assamite = member(troupe, "Asha", clan="Assamite")
    gangrel = member(troupe, "Gwen", clan="Gangrel")

    found = status(troupe.player, brujah)

    pillar = ban_on(found, "pillar_clans")
    assert pillar is not None
    assert pillar["applies_to"] == (
        "Not Embraced into a pillar clan: Assamite, Malkavian, Nosferatu, Toreador, Tremere"
        " or Ventrue."
    )
    assert (pillar["level"], pillar["page"], pillar["applies"]) == ("lesser", "403", True)
    assert found["fleeting_cap"] == 3
    assert pillar_applies(troupe, assamite) is False
    assert pillar_applies(troupe, gangrel) is True


def test_a_troupe_that_names_the_gangrel_a_pillar_clan_lifts_their_ban_there_only(
    troupe: Troupe,
) -> None:
    gwen = member(troupe, "Gwen", clan="Gangrel")
    other = other_troupe(troupe)
    elsewhere = member(other, "Garth", clan="Gangrel")
    clans = ["Assamite", "Gangrel", "Malkavian", "Nosferatu", "Toreador", "Tremere", "Ventrue"]

    assert troupe.player.client.put(
        f"/troupes/{troupe.id}/status-ban-clans", json={"key": "pillar_clans", "clans": clans}
    ).status_code in (403, 404)
    changed = ban_clans(troupe, "pillar_clans", clans)

    assert changed.status_code == 200, changed.text
    pillar = next(b for b in changed.json()["bans"] if b["key"] == "pillar_clans")
    assert pillar["clans"] == clans
    assert "Gangrel" in pillar["applies_to"]
    assert "Gangrel" not in pillar["book_applies_to"]
    assert pillar_applies(troupe, gwen) is False
    assert status(troupe.player, gwen)["fleeting_cap"] == 5
    assert pillar_applies(troupe, elsewhere) is True
    [entry] = [
        e.data
        for e in troupe.session.scalars(
            select(AuditEvent).where(AuditEvent.action == "house.status_ban_clans")
        )
    ]
    assert entry == {
        "sect": "Camarilla",
        "ban": "Pillar clans",
        "clans": "Assamite, Gangrel, Malkavian, Nosferatu, Toreador, Tremere, Ventrue",
    }
    # Back to the rule set's list, it goes by the rule set again.
    book = pillar["book"]
    assert ban_clans(troupe, "pillar_clans", book).status_code == 200
    troupe.session.expire_all()
    assert troupe.session.get_one(TroupeRecord, uuid.UUID(troupe.id)).status_ban_clans == {}
    assert pillar_applies(troupe, gwen) is True


def test_the_core_book_preset_keeps_the_brujah_a_pillar_clan(troupe: Troupe) -> None:
    bruno = member(troupe, "Bruno", clan="Brujah")
    # A bloodline follows its clan.
    tiberius = member(troupe, "Tiberius", clan="Brujah: True Brujah")
    assert pillar_applies(troupe, tiberius) is True
    listed = troupe.storyteller.client.get(f"/troupes/{troupe.id}/status-ban-clans")
    pillar = next(b for b in listed.json()["bans"] if b["key"] == "pillar_clans")
    core = next(p for p in pillar["presets"] if p["name"] == "As the core book (2013)")
    assert [p["name"] for p in pillar["presets"]] == ["As Volume II", "As the core book (2013)"]

    assert ban_clans(troupe, "pillar_clans", core["clans"]).status_code == 200

    assert pillar_applies(troupe, bruno) is False
    assert pillar_applies(troupe, tiberius) is False
    assert pillar_applies(troupe, member(troupe, "Gwen", clan="Gangrel")) is True


def test_a_troupe_names_the_sabbats_antitribu_under_a_ban(troupe: Troupe) -> None:
    tremere = member(troupe, "Tomas", sect="Sabbat", clan="Tremere")
    telyav = member(troupe, "Tatiana", sect="Sabbat", clan="Tremere: Telyav")
    toreador = member(troupe, "Tobias", sect="Sabbat", clan="Toreador")
    ventrue = member(troupe, "Victor", sect="Sabbat", clan="Ventrue")

    def applies(character_id: str, key: str) -> bool:
        ban = ban_on(status(troupe.player, character_id), key)
        return ban is not None and ban["applies"]

    assert applies(tremere, "greater_antitribu") and applies(telyav, "greater_antitribu")
    assert applies(toreador, "lesser_antitribu")
    assert not applies(ventrue, "lesser_antitribu")

    assert ban_clans(troupe, "lesser_antitribu", ["Assamite", "Ventrue"]).status_code == 200
    # No clans: no such ban here.
    assert ban_clans(troupe, "greater_antitribu", []).status_code == 200

    assert applies(ventrue, "lesser_antitribu")
    assert not applies(toreador, "lesser_antitribu")
    assert ban_on(status(troupe.player, tremere), "greater_antitribu") is None
    assert ban_on(status(troupe.player, telyav), "greater_antitribu") is None
    lesser = ban_on(status(troupe.player, ventrue), "lesser_antitribu")
    assert lesser is not None and lesser["applies_to"] == "Assamite or Ventrue antitribu."


def test_a_troupe_names_the_clans_the_camarilla_holds_as_caitiff(troupe: Troupe) -> None:
    caitiff = member(troupe, "Cass", clan="Caitiff")
    ravnos = member(troupe, "Rafael", clan="Ravnos")
    assert pillar_applies(troupe, caitiff) is True
    known = ban_on(status(troupe.player, caitiff), "known_caitiff")
    assert known is not None and known["applies"]

    assert ban_clans(troupe, "known_caitiff", ["Caitiff", "Ravnos"]).status_code == 200

    known = ban_on(status(troupe.player, ravnos), "known_caitiff")
    assert known is not None
    assert (known["applies_to"], known["applies"]) == ("A known Caitiff or Ravnos.", True)


def test_a_troupe_names_only_clans_for_a_ban_on_clans(troupe: Troupe) -> None:
    for key, clans in (
        ("pillar_clans", ["Brujah: True Brujah"]),
        ("pillar_clans", ["Kindred"]),
        ("no_such_ban", ["Brujah"]),
    ):
        refused = ban_clans(troupe, key, clans)
        assert refused.status_code == 422, (key, clans)
    assert troupe.session.get_one(TroupeRecord, uuid.UUID(troupe.id)).status_ban_clans == {}


def test_staff_marks_on_a_ban_on_clans_hold_when_the_troupe_changes_its_clans(
    troupe: Troupe,
) -> None:
    bruno = member(troupe, "Bruno", clan="Brujah")
    path = f"/characters/{bruno}/status/bans"
    exempt = {"ban": "pillar_clans", "mark": "exempt", "reason": "A loyalist"}
    assert troupe.storyteller.client.put(path, json=exempt).status_code == 200

    assert ban_clans(troupe, "pillar_clans", ["Ventrue"]).status_code == 200

    pillar = ban_on(status(troupe.player, bruno), "pillar_clans")
    assert pillar is not None
    assert (pillar["by_sheet"], pillar["marked"], pillar["applies"]) == (True, False, False)
    assert pillar["reason"] == "A loyalist"
    [marked] = logged(troupe.session, bruno, "status.ban_marked")
    assert marked["ban"].startswith("Not Embraced into a pillar clan: Assamite")


def test_an_emissary_to_the_camarilla_in_no_sect_holds_one_camarilla_fleeting_status(
    troupe: Troupe,
) -> None:
    agnes = member(troupe, sect="Independent Alliance", clan="Giovanni")
    assert add(troupe.player, agnes, "Loyal").status_code == 409
    put_trait(troupe.session, agnes, "merits", "Emissary to the Camarilla", 1)

    found = status(troupe.player, agnes)

    assert (found["accepted"], found["outsider_sect"], found["outsider_through"]) == (
        None,
        "Camarilla",
        "Emissary to the Camarilla",
    )
    assert (found["fleeting_cap"], found["cap_why"]) == (1, ["Emissary to the Camarilla: 1"])
    assert {a["type"] for a in found["addable"]} == {"Fleeting"}
    assert add(troupe.player, agnes, "Loyal").status_code == 200
    assert "choose one to give up" in add(troupe.player, agnes, "Courteous").json()["detail"]
    assert add(troupe.player, agnes, "Warned").status_code == 422


def test_disgraced_gains_no_status_unless_staff_override(troupe: Troupe) -> None:
    agnes = member(troupe)
    assert (
        add(troupe.storyteller, agnes, "Disgraced", reason="Broke the Masquerade").status_code
        == 200
    )

    refused = add(troupe.player, agnes, "Loyal")

    assert refused.status_code == 409
    assert "Disgraced" in refused.json()["detail"]
    assert add(troupe.player, agnes, "Warned").status_code == 200
    assert status(troupe.player, agnes)["disgraced"]
    overridden = add(troupe.storyteller, agnes, "Loyal", reason="Pardoned", override=True)
    assert overridden.status_code == 200, overridden.text


def test_disgraced_stops_prestigious_sires_loyal(troupe: Troupe) -> None:
    agnes = member(troupe)
    put_trait(troupe.session, agnes, "merits", "Prestigious Sire", 1)
    character = troupe.session.get_one(Character, uuid.UUID(agnes))
    apply_grants(troupe.session, troupe.session.get_one(User, character.player_id), character)
    derived = status(troupe.player, agnes)["derived"]
    assert [(d["name"], d["kind"], d["source"]) for d in derived] == [
        ("Loyal", "merit", "Prestigious Sire")
    ]

    assert add(troupe.storyteller, agnes, "Disgraced", reason="Diablerie").status_code == 200

    assert status(troupe.player, agnes)["derived"] == []


def test_bloodhunted_takes_status_away_and_brings_forsaken(troupe: Troupe) -> None:
    """The blood hunt's sentence (MET: VTM p. 389): the fleeting status held is lost for
    good, the title gives nothing while it lasts, and Forsaken comes with it."""
    agnes = member(troupe)
    entitle(troupe, agnes, "Primogen")
    for _ in range(2):
        assert add(troupe.player, agnes, "Loyal").status_code == 200

    hunted = add(troupe.storyteller, agnes, "Bloodhunted", reason="Diablerie in Elysium")

    assert hunted.status_code == 200, hunted.text
    found = hunted.json()
    assert [(h["name"], h["type"], h["patron"]["words"]) for h in found["held"]] == [
        ("Bloodhunted", "Negative", "Prince Varga"),
        ("Forsaken", "Negative", "Prince Varga"),
    ]
    assert found["taken_by"] == "Bloodhunted"
    assert found["derived"] == []
    assert [(d["name"], d["source"]) for d in found["lost"]] == [("Noble", "Primogen")]
    assert (found["fleeting_cap"], found["cap_why"]) == (0, ["Bloodhunted: none"])
    assert {"Bloodhunted", "Forsaken", "Noble"} <= set(found["about"])
    log = [e["message"] for e in troupe.player.client.get(f"/characters/{agnes}/log").json()]
    assert (
        "storyteller gave Agnes (player) Bloodhunted, so it lost its fleeting status for good:"
        " Loyal, Loyal." in log
    )
    assert (
        "storyteller gave Agnes (player) the negative status Forsaken, from Prince Varga"
        " (with Bloodhunted)." in log
    )
    refused = add(troupe.player, agnes, "Loyal")
    assert refused.status_code == 409
    assert "can hold no fleeting status (Bloodhunted: none)" in refused.json()["detail"]
    character = troupe.session.get_one(Character, uuid.UUID(agnes))
    carried = sect_status.carried(troupe.session, character, uuid.UUID(troupe.id))
    assert [c.name for c in carried] == ["Bloodhunted", "Forsaken"]

    # Lifted, the title gives its status again; the fleeting status lost stays lost,
    # and Forsaken stays until Authority forgives it.
    lifted = remove(
        troupe.storyteller, agnes, held_id(troupe.player, agnes, "Bloodhunted"), "Elysium gala"
    )

    assert lifted.status_code == 200, lifted.text
    found = lifted.json()
    assert [h["name"] for h in found["held"]] == ["Forsaken"]
    assert (found["taken_by"], found["lost"]) == (None, [])
    assert [d["name"] for d in found["derived"]] == ["Noble"]
    assert found["fleeting_cap"] == 5


def test_bloodhunted_does_not_bring_a_second_forsaken(troupe: Troupe) -> None:
    agnes = member(troupe)
    assert add(troupe.storyteller, agnes, "Forsaken", reason="Broke Disgraced").status_code == 200

    hunted = add(troupe.storyteller, agnes, "Bloodhunted", reason="Kin-slaying")

    assert hunted.status_code == 200, hunted.text
    assert sorted(h["name"] for h in hunted.json()["held"]) == ["Bloodhunted", "Forsaken"]
    assert logged(troupe.session, agnes, "status.lost") == []


def test_only_the_camarilla_holds_bloodhunted(troupe: Troupe) -> None:
    rook = member(troupe, "Rook", sect="Sabbat", clan="Lasombra")

    refused = add(troupe.storyteller, rook, "Bloodhunted", reason="Caught in the city")

    assert refused.status_code == 422
    assert "Bloodhunted is Camarilla status" in refused.json()["detail"]


def grant_merit(troupe: Troupe, character_id: str, name: str) -> None:
    """Put a merit on the sheet, and bring what it grants into line."""
    put_trait(troupe.session, character_id, "merits", name, 1)
    character = troupe.session.get_one(Character, uuid.UUID(character_id))
    apply_grants(troupe.session, troupe.session.get_one(User, character.player_id), character)


def enlightened(person: Person, character_id: str) -> list[tuple[str, str, str]]:
    return [
        (d["name"], d["type"], d["source"])
        for d in status(person, character_id)["derived"]
        if d["name"] == "Enlightened"
    ]


def test_an_accepted_paths_merit_gives_enlightened(troupe: Troupe) -> None:
    """Vol. 2, pp. 266-267: the Sabbat Accepts the Path of Caine, so its follower is
    Enlightened; the Camarilla holds every path Heretical, so its follower is not."""
    rook = member(troupe, "Rook", sect="Sabbat", clan="Lasombra")
    agnes = member(troupe)
    grant_merit(troupe, rook, "Path of Caine")
    grant_merit(troupe, agnes, "Path of Caine")

    assert enlightened(troupe.player, rook) == [("Enlightened", "Innate", "Path of Caine")]
    assert status(troupe.player, rook)["about"]["Enlightened"]["page"] == "Vol. 2, p. 267"
    assert enlightened(troupe.player, agnes) == []
    character = troupe.session.get_one(Character, uuid.UUID(rook))
    carried = sect_status.carried(troupe.session, character, uuid.UUID(troupe.id))
    assert ("Enlightened", "Innate") in [(c.name, c.type) for c in carried]


def test_a_path_the_sect_does_not_accept_gives_no_enlightened(troupe: Troupe) -> None:
    rook = member(troupe, "Rook", sect="Sabbat", clan="Lasombra")
    grant_merit(troupe, rook, "Path of Harmony")

    assert enlightened(troupe.player, rook) == []


def test_golconda_seekers_are_enlightened_only_under_the_house_option(troupe: Troupe) -> None:
    """Vol. 2, p. 267's optional rule, off unless the troupe switches it on."""
    agnes = member(troupe)
    grant_merit(troupe, agnes, "Golconda Seeker")
    where = f"/troupes/{troupe.id}/golconda"
    assert not troupe.player.client.get(f"/troupes/{troupe.id}").json()["golconda_enlightened"]
    assert enlightened(troupe.player, agnes) == []
    assert troupe.player.client.put(where, json={"on": True}).status_code == 403

    on = troupe.storyteller.client.put(where, json={"on": True})

    assert on.status_code == 200, on.text
    assert on.json()["golconda_enlightened"]
    assert enlightened(troupe.player, agnes) == [("Enlightened", "Innate", "Golconda Seeker")]
    log = [e["message"] for e in troupe.lead.client.get(f"/troupes/{troupe.id}/log").json()]
    assert "storyteller set the house option: Golconda Seekers are Enlightened." in log

    off = troupe.storyteller.client.put(where, json={"on": False})

    assert off.status_code == 200, off.text
    assert enlightened(troupe.player, agnes) == []


# --- negative status ends -----------------------------------------------------------------------


def test_warned_shows_its_end_and_goes_after_2_games_and_a_month(troupe: Troupe) -> None:
    agnes = member(troupe)
    today = datetime.now(UTC).date()
    assert add(troupe.storyteller, agnes, "Warned", reason="Fed in Elysium").status_code == 200

    [warned] = status(troupe.player, agnes)["held"]
    ending = warned["ending"]
    assert ending["text"].startswith("2 games or 1 month")
    assert (ending["games_left"], ending["not_before"]) == (2, month_on(today).isoformat())
    # The player cannot take it off early; staff can.
    assert not warned["can_remove"]
    assert remove(troupe.player, agnes, warned["id"]).status_code == 409

    row = troupe.session.get_one(HeldStatus, uuid.UUID(warned["id"]))
    row.given_on = today - timedelta(days=40)
    row.created_at = datetime.now(UTC) - timedelta(days=40)
    play_games(troupe.session, agnes, 1)
    assert status(troupe.player, agnes)["held"][0]["ending"]["games_left"] == 1
    play_games(troupe.session, agnes, 1, start=2)

    assert status(troupe.player, agnes)["held"] == []
    [expired] = logged(troupe.session, agnes, "status.expired")
    assert expired["status"] == "Warned"


def test_a_second_warned_adds_the_same_again(troupe: Troupe) -> None:
    agnes = member(troupe)
    today = datetime.now(UTC).date()
    for _ in range(2):
        assert add(troupe.storyteller, agnes, "Warned", reason="Again").status_code == 200

    endings = [h["ending"] for h in status(troupe.player, agnes)["held"]]

    assert [(e["games_left"], e["not_before"]) for e in endings] == [
        (4, month_on(today, 2).isoformat())
    ] * 2


@pytest.mark.parametrize(
    ("zone", "given_on", "not_before"),
    [(None, "2026-11-01", "2026-12-01"), ("America/New_York", "2026-10-31", "2026-11-30")],
)
def test_a_status_is_given_and_ends_on_the_home_troupes_day(
    troupe: Troupe,
    monkeypatch: pytest.MonkeyPatch,
    zone: str | None,
    given_on: str,
    not_before: str,
) -> None:
    """Given at 11 pm on 31 October, Warned is given on the 31st in a New York troupe
    (#1226) and its month is up on 30 November there; with no zone, in UTC, on 1 November
    and 1 December. A Commander's suppression, given then, counts its month the same."""
    agnes = member(troupe)
    if zone:
        in_new_york(troupe)
    monkeypatch.setattr(troupe_zones, "now", lambda: LATE_ON_THE_31ST)
    assert add(troupe.storyteller, agnes, "Warned", reason="Fed in Elysium").status_code == 200
    suppressed = troupe.storyteller.client.post(
        f"/characters/{agnes}/status/suppress",
        json={"kind": "commander", "reason": "Defied the Prince"},
    )
    assert suppressed.status_code == 200, suppressed.text

    [warned] = status(troupe.player, agnes)["held"]
    assert (warned["given_on"], warned["ending"]["not_before"]) == (given_on, not_before)
    assert suppressed.json()["suppressed"][0]["ending"]["not_before"] == not_before

    # Its games played, it goes as its last day begins on the troupe's clock: 5 am UTC
    # on 30 November in New York, with the clocks gone back.
    play_games(troupe.session, agnes, 2)
    last_day = datetime.fromisoformat(not_before).replace(tzinfo=UTC)
    monkeypatch.setattr(troupe_zones, "now", lambda: last_day + timedelta(hours=3, minutes=30))
    assert len(status(troupe.player, agnes)["held"]) == (1 if zone else 0)
    monkeypatch.setattr(troupe_zones, "now", lambda: last_day + timedelta(hours=5, minutes=30))
    assert status(troupe.player, agnes)["held"] == []


def test_the_patrons_player_takes_off_the_negative_status_they_gave(
    troupe: Troupe, client_for: Callable[[], TestClient]
) -> None:
    agnes = member(troupe)
    other = sign_up(client_for, "other")
    elena = member(troupe, "Elena Varga", player=other)
    assert add(troupe.player, agnes, "Warned", patron_id=elena).status_code == 200
    character = troupe.session.get_one(Character, uuid.UUID(agnes))
    patron_player = troupe.session.get_one(User, uuid.UUID(other.id))
    warned = uuid.UUID(held_id(troupe.player, agnes, "Warned"))

    sect_status.remove(troupe.session, patron_player, character, None, warned)

    assert held(troupe.player, agnes) == []


def month_on(day: date, months: int = 1) -> date:
    return add_months(day, months)


def play_games(session: Session, character_id: str, count: int, start: int = 1) -> None:
    """`count` games played and ended, after everything so far."""
    now = datetime.now(UTC)
    for n in range(start, start + count):
        session.add(
            PlayGame(
                character_id=uuid.UUID(character_id),
                number=n,
                started_at=now + timedelta(minutes=n),
                ended_at=now + timedelta(minutes=n, seconds=30),
            )
        )
    session.flush()


# --- the setting and the waiting list ----------------------------------------------------------


def test_status_left_from_before_waits_for_staff_to_resolve(troupe: Troupe) -> None:
    agnes = member(troupe)
    put_trait(troupe.session, agnes, "status_traits", "Noble", 1)

    found = status(troupe.storyteller, agnes)
    assert found["unresolved"] == ["Noble"]
    waiting = troupe.storyteller.client.get(f"/troupes/{troupe.id}/waiting").json()
    line = next(w for w in waiting if w["kind"] == "status_to_resolve")
    assert (line["count"], line["link"]) == (1, f"/characters/{agnes}")

    path = f"/characters/{agnes}/status/resolve"
    assert troupe.player.client.post(path, json={"name": "Noble"}).status_code == 409
    resolved = troupe.storyteller.client.post(path, json={"name": "Noble", "reason": "No title"})

    assert resolved.status_code == 200, resolved.text
    assert resolved.json()["unresolved"] == []


def test_a_loyalist_has_loyalist_status_while_it_holds_no_sabbat_title(troupe: Troupe) -> None:
    rook = member(troupe, "Rook", sect="Sabbat", clan="Lasombra")
    choose(troupe.player, rook, "faction", "Loyalist")

    derived = status(troupe.player, rook)["derived"]
    assert [(d["name"], d["source"], d["kind"]) for d in derived] == [
        ("Loyalist", "Loyalist", "faction")
    ]

    entitle(troupe, rook, "Bishop")
    assert "Loyalist" not in {d["name"] for d in status(troupe.player, rook)["derived"]}


def test_an_elder_title_held_from_before_gives_no_status_beside_social_age(
    troupe: Troupe,
) -> None:
    """Ancilla and Elder are social ages, not titles (#340): one held from before
    stays, giving nothing; the social age gives the status."""
    elder = member(troupe, "Old Mother")
    put_trait(troupe.session, elder, "backgrounds", "Generation", 3)
    troupe.session.add(
        CharacterTitle(troupe_id=uuid.UUID(troupe.id), character_id=uuid.UUID(elder), name="Elder")
    )
    troupe.session.commit()
    refused = troupe.storyteller.client.put(
        f"/troupes/{troupe.id}/characters/{elder}/titles", json={"titles": ["Elder", "Ancilla"]}
    )
    assert refused.status_code == 422
    assert refused.json()["detail"] == "Not a title here: Ancilla. Add it to the troupe first."

    derived = status(troupe.player, elder)["derived"]
    assert sorted(d["name"] for d in derived) == ["Confirmed", "Established", "Privileged"]
