"""Sects: a faction only for the Sabbat, troupes that take only some sects, and their
NPCs of other sects."""

import uuid
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import clan_merits
from horatio.models import Character
from tests.api_helpers import Person, Troupe, new_character


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def choose(person: Person, character_id: str, category: str, name: str) -> Any:
    return person.client.put(
        f"/characters/{character_id}/traits",
        json={"category": category, "name": name, "rating": None},
    )


def chosen(person: Person, character_id: str) -> dict[str, str]:
    sheet = person.client.get(f"/characters/{character_id}/sheet").json()
    return {t["category"]: t["name"] for t in sheet["traits"] if t["rating"] is None}


def limit(troupe: Troupe, person: Person, sects: list[str]) -> Any:
    return person.client.patch(f"/troupes/{troupe.id}", json={"allowed_sects": sects})


# --- faction ----------------------------------------------------------------------------------


def test_only_the_sabbat_have_a_faction(troupe: Troupe) -> None:
    character_id = new_character(troupe, troupe.player)

    assert choose(troupe.player, character_id, "faction", "Orthodox").status_code == 422
    choose(troupe.player, character_id, "sect", "Camarilla")
    assert choose(troupe.player, character_id, "faction", "Orthodox").status_code == 422

    choose(troupe.player, character_id, "sect", "Sabbat")
    assert choose(troupe.player, character_id, "faction", "Orthodox").status_code == 200
    assert chosen(troupe.player, character_id) == {"sect": "Sabbat", "faction": "Orthodox"}


def test_leaving_the_sabbat_drops_the_faction(troupe: Troupe) -> None:
    character_id = new_character(troupe, troupe.player)
    choose(troupe.player, character_id, "sect", "Sabbat")
    choose(troupe.player, character_id, "faction", "Loyalist")

    choose(troupe.player, character_id, "sect", "Anarch")

    assert chosen(troupe.player, character_id) == {"sect": "Anarch"}


def test_npc_factions_follow_the_same_rule(troupe: Troupe) -> None:
    npc = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/npcs", json={"name": "Bishop Moreau"}
    ).json()["id"]

    def rate(category: str, name: str) -> int:
        return troupe.storyteller.client.put(
            f"/characters/{npc}/npc/ratings",
            json={"category": category, "name": name, "rating": None},
        ).status_code

    assert rate("faction", "Ultra-Conservative") == 422
    assert (rate("sect", "Sabbat"), rate("faction", "Ultra-Conservative")) == (200, 200)
    rate("sect", "Inconnu")
    assert chosen(troupe.storyteller, npc) == {"sect": "Inconnu"}


def test_the_catalogue_says_faction_needs_the_sabbat(troupe: Troupe) -> None:
    categories = troupe.player.client.get("/rules/vampire").json()["categories"]

    faction = next(c for c in categories if c["key"] == "faction")
    assert faction["requires"] == {"category": "sect", "name": "Sabbat"}


# --- which sects a troupe takes ---------------------------------------------------------------


def test_storytellers_choose_which_sects_may_join(troupe: Troupe) -> None:
    assert limit(troupe, troupe.assistant, ["Camarilla"]).status_code == 403
    assert limit(troupe, troupe.storyteller, ["Atlantean"]).status_code == 422

    changed = limit(troupe, troupe.storyteller, ["Camarilla", "Anarch", "Camarilla"])

    assert changed.json()["allowed_sects"] == ["Anarch", "Camarilla"]
    assert troupe.player.client.get(f"/troupes/{troupe.id}").json()["allowed_sects"] == [
        "Anarch",
        "Camarilla",
    ]
    messages = [e["message"] for e in troupe.lead.client.get(f"/troupes/{troupe.id}/log").json()]
    assert messages[0] == "storyteller set which sects may join: Anarch, Camarilla."


def test_pcs_of_other_sects_cannot_join(troupe: Troupe) -> None:
    limit(troupe, troupe.lead, ["Camarilla"])
    sabbat = new_character(troupe, troupe.player, "Sabbat")
    choose(troupe.player, sabbat, "sect", "Sabbat")
    nobody = new_character(troupe, troupe.player, "Unsure")
    camarilla = new_character(troupe, troupe.player, "Camarilla")
    choose(troupe.player, camarilla, "sect", "Camarilla")

    def join(character_id: str) -> Any:
        return troupe.player.client.post(
            f"/characters/{character_id}/troupes", json={"troupe_id": troupe.id}
        )

    refused = join(sabbat)
    assert refused.status_code == 409
    assert refused.json()["detail"].endswith("does not take Sabbat characters.")
    assert join(nobody).status_code == 409
    assert join(camarilla).status_code == 201
    home = troupe.player.client.post(
        f"/characters/{sabbat}/home-troupe", json={"troupe_id": troupe.id, "settlements": []}
    )
    assert home.status_code == 409


def test_any_sect_may_join_when_none_are_ticked(troupe: Troupe) -> None:
    limit(troupe, troupe.lead, ["Camarilla"])
    limit(troupe, troupe.lead, [])
    character_id = new_character(troupe, troupe.player)

    joined = troupe.player.client.post(
        f"/characters/{character_id}/troupes", json={"troupe_id": troupe.id}
    )

    assert joined.status_code == 201


def test_npcs_are_not_limited_by_sect(troupe: Troupe) -> None:
    limit(troupe, troupe.lead, ["Camarilla"])

    made = troupe.storyteller.client.post(f"/troupes/{troupe.id}/npcs", json={"name": "Anarch"})

    assert made.status_code == 201


# --- an NPC of a sect the troupe does not take (#1238) -------------------------------------------


def sabbat_npc(troupe: Troupe, clan: str | None = None) -> str:
    """A Sabbat NPC of a troupe that takes Camarilla characters only."""
    limit(troupe, troupe.lead, ["Camarilla"])
    npc: str = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/npcs", json={"name": "Bishop Alvaro"}
    ).json()["id"]
    for category, name in (("sect", "Sabbat"), ("clan", clan)):
        if name is not None:
            rated = rate(troupe, npc, category, name, None)
            assert rated.status_code == 200, rated.text
    return npc


def rate(troupe: Troupe, npc: str, category: str, name: str, rating: int | None) -> Any:
    return troupe.storyteller.client.put(
        f"/characters/{npc}/npc/ratings",
        json={"category": category, "name": name, "rating": rating},
    )


def catalogue(person: Person, troupe: Troupe, sect: str | None = None) -> dict[str, set[str]]:
    params = {"troupe_id": troupe.id, **({"sect": sect} if sect else {})}
    response = person.client.get("/rules/vampire", params=params)
    assert response.status_code == 200, response.text
    found: dict[str, set[str]] = {c["key"]: set() for c in response.json()["categories"]}
    for t in response.json()["traits"]:
        found[t["category"]].add(t["name"])
    return found


def test_an_npc_of_another_sect_has_its_sect_s_traits(troupe: Troupe) -> None:
    npc = sabbat_npc(troupe)

    character = troupe.storyteller.client.get(f"/characters/{npc}").json()
    assert character["rules_sect"] == "Sabbat"
    found = catalogue(troupe.storyteller, troupe, character["rules_sect"])
    assert "Acceptance" in found["sabbat_rituals"]
    assert "Rituals" in found["backgrounds"]
    # The Sabbat's status beside the troupe's own sect's, and no other sect's.
    assert {"Glorious", "Initiated", "Acknowledged", "Sovereign"} <= found["status_traits"]
    assert "Mandate" not in found["status_traits"]
    # The NPC takes a ritus.
    assert rate(troupe, npc, "backgrounds", "Rituals", 1).status_code == 200
    taken = rate(troupe, npc, "sabbat_rituals", "Acceptance", 1)
    assert taken.status_code == 200, taken.text

    # The troupe's own catalogue, which its players' characters play by, stays as it was.
    plain = catalogue(troupe.player, troupe)
    assert "sabbat_rituals" not in plain
    assert "Rituals" not in plain["backgrounds"]
    assert "Glorious" not in plain["status_traits"]


def test_only_an_npc_of_a_sect_the_troupe_does_not_take_adds_its_sect(troupe: Troupe) -> None:
    npc = sabbat_npc(troupe)
    pc = new_character(troupe, troupe.player)
    choose(troupe.player, pc, "sect", "Sabbat")

    def rules_sect(person: Person, character_id: str) -> str | None:
        return person.client.get(f"/characters/{character_id}").json()["rules_sect"]

    # A player's character plays by its troupe's sects alone, whatever its own.
    assert rules_sect(troupe.player, pc) is None
    assert rate(troupe, npc, "sect", "Camarilla", None).status_code == 200
    assert rules_sect(troupe.storyteller, npc) is None
    rate(troupe, npc, "sect", "Anarch", None)
    assert rules_sect(troupe.storyteller, npc) == "Anarch"
    # A troupe of every sect sees every sect's traits already.
    limit(troupe, troupe.lead, [])
    assert rules_sect(troupe.storyteller, npc) is None


def test_an_npc_s_clan_rarity_is_its_own_sect_s(troupe: Troupe, session: Session) -> None:
    """Lasombra are rare in the Camarilla's setting and common in the Sabbat's
    (MET: VTM pp. 403-404, 450-451)."""
    npc = sabbat_npc(troupe, clan="Lasombra")
    pc = new_character(troupe, troupe.player, finished=False, clan="Lasombra")
    built_here = troupe.player.client.put(
        f"/characters/{pc}/building-troupe", json={"troupe_id": troupe.id}
    )
    assert built_here.status_code == 200, built_here.text

    def needs(character_id: str) -> tuple[str | None, list[str]]:
        character = session.get_one(Character, uuid.UUID(character_id))
        return (
            clan_merits.setting_of(session, character).sect,
            [m.name for m in clan_merits.clan_merits(session, character).merits],
        )

    assert needs(npc) == ("Sabbat", [])
    # A player's character here is in the Camarilla's setting, whatever its sect.
    choose(troupe.player, pc, "sect", "Sabbat")
    assert needs(pc) == ("Camarilla", ["Rare Clan"])
    # Nothing extra on the NPC's tally for its clan.
    tally = troupe.storyteller.client.get(f"/characters/{npc}/npc/tally").json()
    assert tally["total"] == 0
    assert not [line for line in tally["lines"] if line["category"] == "merits"]


def test_the_rules_browser_shows_an_npc_s_sect(troupe: Troupe) -> None:
    """#1243: the sheet's "See all … in the rules" link for an NPC of another sect
    carries its `rules_sect`, and the rules browser then shows what the NPC can take:
    its sect's traits, and clan rarity in its sect's setting."""
    sabbat_npc(troupe)

    def browse(sect: str | None = None) -> dict[str, Any]:
        params = {"troupe_id": troupe.id, **({"sect": sect} if sect else {})}
        response = troupe.player.client.get("/rules/vampire/browse", params=params)
        assert response.status_code == 200, response.text
        return response.json()

    def names(found: dict[str, Any], category: str) -> set[str]:
        return {t["name"] for t in found["catalogue"]["traits"] if t["category"] == category}

    def lasombra(found: dict[str, Any]) -> str:
        return next(r["text"] for r in found["rarities"] if r["clan"] == "Lasombra")

    npcs = browse("Sabbat")
    assert "Acceptance" in names(npcs, "sabbat_rituals")
    assert "Rituals" in names(npcs, "backgrounds")
    assert lasombra(npcs) == "Common"
    # The troupe's own, as its players' characters play by it, stays as it was.
    plain = browse()
    assert not names(plain, "sabbat_rituals")
    assert lasombra(plain) == "Rare"
