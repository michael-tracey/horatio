"""Quick NPCs (#1299): Stock NPCs staff make straight from a scene, pinned there at once,
and left out of the troupe's lists of NPCs until they Keep one; retired with their
scene."""

import io
import json
import uuid
import zipfile
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio.models import Character, Scene
from horatio.permissions import TROUPE_POLICY, TroupeAction
from tests.api_helpers import Person, Troupe
from tests.test_api_checkin import game
from tests.test_api_downtimes import member_character


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def ok(response: Any, code: int = 200) -> Any:
    assert response.status_code == code, response.text
    return response.json() if response.content else None


def new_scene(troupe: Troupe, name: str = "The Rack") -> str:
    made = troupe.storyteller.client.post(f"/troupes/{troupe.id}/scenes", json={"name": name})
    return ok(made, 201)["id"]


def quick(troupe: Troupe, scene_id: str, name: str = "Bouncer", **body: Any) -> Any:
    return troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/scenes/{scene_id}/quick-npcs", json={"name": name, **body}
    )


def made(troupe: Troupe, scene_id: str, name: str = "Bouncer", **body: Any) -> str:
    scene = ok(quick(troupe, scene_id, name, **body), 201)
    return next(p["character_id"] for p in scene["stock"] if p["name"] == name)


def stock_npc(troupe: Troupe, name: str, npc_kind: str = "vampire") -> str:
    """An ordinary Stock NPC, made on the troupe's NPCs."""
    body = {"name": name, "npc_kind": npc_kind, "npc_form": "stock", "stock": {"rating": 2}}
    return ok(troupe.storyteller.client.post(f"/troupes/{troupe.id}/npcs", json=body), 201)["id"]


def quick_npcs(troupe: Troupe, by: Person | None = None) -> list[dict[str, Any]]:
    return ok((by or troupe.storyteller).client.get(f"/troupes/{troupe.id}/quick-npcs"))


def status_of(session: Session, character_id: str) -> str:
    session.expire_all()
    return session.get_one(Character, uuid.UUID(character_id)).status


def logged(troupe: Troupe) -> list[str]:
    return [e["message"] for e in troupe.lead.client.get(f"/troupes/{troupe.id}/log").json()]


# --- making one ------------------------------------------------------------------------------


def test_one_is_made_and_pinned_in_one_go(troupe: Troupe) -> None:
    scene_id = new_scene(troupe)
    first = made(troupe, scene_id, "Pianist")
    scene = ok(quick(troupe, scene_id, "  Thug ", npc_kind="mortal", rating=2, count=3), 201)

    thug = next(p for p in scene["stock"] if p["name"] == "Thug")
    assert scene["characters"] == [first, thug["character_id"]]
    assert (thug["rating"], thug["count"], thug["quick"]) == (2, 3, True)
    # Its own page and Play View, as any Stock NPC's.
    stock = ok(troupe.storyteller.client.get(f"/characters/{thug['character_id']}/npc/stock"))
    assert (stock["npc_kind"], stock["rating"], stock["count"]) == ("mortal", 2, 3)
    play = ok(troupe.storyteller.client.get(f"/characters/{thug['character_id']}/play"))
    assert play["character_name"] == "Thug"
    assert [(q["name"], q["status"], q["scene_name"]) for q in quick_npcs(troupe)] == [
        ("Pianist", "active", "The Rack"),
        ("Thug", "active", "The Rack"),
    ]
    assert "storyteller made the Quick NPC Thug in the scene The Rack." in logged(troupe)


def test_it_defaults_to_a_mortal_of_rating_1_and_takes_only_the_books_kinds(
    troupe: Troupe,
) -> None:
    scene_id = new_scene(troupe)
    made(troupe, scene_id)
    assert [(q["npc_kind_name"], q["rating"], q["count"]) for q in quick_npcs(troupe)] == [
        ("Mortal", 1, 1)
    ]
    assert quick(troupe, scene_id, "Ghost", npc_kind="custom").status_code == 422
    assert quick(troupe, scene_id, "Nobody", npc_kind="dragon").status_code == 422
    assert quick(troupe, scene_id, "   ").status_code == 422
    assert quick(troupe, scene_id, "Giant", npc_kind="mortal", rating=99).status_code == 422


def test_only_staff_who_manage_npcs_make_one(
    troupe: Troupe, monkeypatch: pytest.MonkeyPatch
) -> None:
    scene_id = new_scene(troupe)
    for person in (troupe.narrator, troupe.player, troupe.stranger):
        refused = person.client.post(
            f"/troupes/{troupe.id}/scenes/{scene_id}/quick-npcs", json={"name": "Thug"}
        )
        assert refused.status_code == 403
    # Running the scene isn't enough: it takes managing the troupe's NPCs.
    monkeypatch.setitem(TROUPE_POLICY, TroupeAction.MANAGE_NPCS, frozenset[str]())
    assert quick(troupe, scene_id).status_code == 403
    monkeypatch.undo()
    scene = ok(troupe.storyteller.client.get(f"/troupes/{troupe.id}/scenes/{scene_id}"))
    assert scene["characters"] == []
    assert quick_npcs(troupe) == []
    assert troupe.narrator.client.get(f"/troupes/{troupe.id}/quick-npcs").status_code == 403


# --- Keep ------------------------------------------------------------------------------------


def roster_names(troupe: Troupe) -> list[str]:
    found = ok(troupe.storyteller.client.get(f"/troupes/{troupe.id}/characters"))
    return [e["character_name"] for e in found]


def test_keep_makes_it_one_of_the_troupes_npcs(troupe: Troupe, session: Session) -> None:
    scene_id = new_scene(troupe)
    bouncer = made(troupe, scene_id)
    assert "Bouncer" not in roster_names(troupe)

    kept = troupe.storyteller.client.post(f"/troupes/{troupe.id}/quick-npcs/{bouncer}/keep")
    assert kept.status_code == 200, kept.text

    assert "Bouncer" in roster_names(troupe)
    assert quick_npcs(troupe) == []
    scene = ok(troupe.storyteller.client.get(f"/troupes/{troupe.id}/scenes/{scene_id}"))
    assert scene["stock"][0]["quick"] is False
    # Kept, it stays when its scene goes.
    ok(troupe.storyteller.client.delete(f"/troupes/{troupe.id}/scenes/{scene_id}"), 204)
    assert status_of(session, bouncer) == "active"
    again = troupe.storyteller.client.post(f"/troupes/{troupe.id}/quick-npcs/{bouncer}/keep")
    assert again.status_code == 409
    by_narrator = troupe.narrator.client.post(f"/troupes/{troupe.id}/quick-npcs/{bouncer}/keep")
    assert by_narrator.status_code == 403
    assert "storyteller kept the Quick NPC Bouncer as one of the troupe's NPCs." in logged(troupe)


# --- retired with its scene ------------------------------------------------------------------


def test_removing_its_scene_retires_it(troupe: Troupe, session: Session) -> None:
    scene_id = new_scene(troupe)
    bouncer = made(troupe, scene_id)
    regular = stock_npc(troupe, "Bartender")
    ok(
        troupe.storyteller.client.put(
            f"/troupes/{troupe.id}/scenes/{scene_id}/characters/{regular}"
        )
    )

    ok(troupe.storyteller.client.delete(f"/troupes/{troupe.id}/scenes/{scene_id}"), 204)

    assert status_of(session, bouncer) == "retired"
    assert status_of(session, regular) == "active"
    # Retired, not deleted: still found under Quick NPCs, and its page still opens.
    assert [(q["name"], q["status"], q["scene_id"]) for q in quick_npcs(troupe)] == [
        ("Bouncer", "retired", None)
    ]
    ok(troupe.storyteller.client.get(f"/characters/{bouncer}/npc/stock"))


def test_one_pinned_in_another_scene_goes_on_with_that_one(
    troupe: Troupe, session: Session
) -> None:
    first, second = new_scene(troupe, "The Rack"), new_scene(troupe, "Elysium")
    bouncer = made(troupe, first)
    ok(troupe.storyteller.client.put(f"/troupes/{troupe.id}/scenes/{second}/characters/{bouncer}"))

    ok(troupe.storyteller.client.delete(f"/troupes/{troupe.id}/scenes/{first}"), 204)
    assert status_of(session, bouncer) == "active"
    assert [q["scene_name"] for q in quick_npcs(troupe)] == ["Elysium"]

    ok(troupe.storyteller.client.delete(f"/troupes/{troupe.id}/scenes/{second}"), 204)
    assert status_of(session, bouncer) == "retired"


def test_clearing_old_scenes_retires_theirs(troupe: Troupe, session: Session) -> None:
    old, new = new_scene(troupe, "Last month"), new_scene(troupe, "Tonight")
    gone, staying = made(troupe, old, "Thug"), made(troupe, new, "Doorman")
    session.get_one(Scene, uuid.UUID(old)).last_used_at = datetime.now(UTC) - timedelta(days=60)
    session.flush()

    since = (datetime.now(UTC) - timedelta(days=30)).isoformat()
    cleared = troupe.lead.client.delete(
        f"/troupes/{troupe.id}/scenes", params={"unused_since": since}
    )

    assert ok(cleared)["removed"] == 1
    assert status_of(session, gone) == "retired"
    assert status_of(session, staying) == "active"


# --- left out of the troupe's lists ----------------------------------------------------------


class Lists:
    """A troupe with an ordinary Stock NPC, Bartender, and a Quick NPC, Bouncer, both
    vampires, and Agnes, a player character at home there."""

    def __init__(self, troupe: Troupe) -> None:
        self.troupe = troupe
        self.agnes = member_character(troupe, troupe.player, "Agnes")
        self.regular = stock_npc(troupe, "Bartender")
        self.scene_id = new_scene(troupe)
        self.quick = made(troupe, self.scene_id, "Bouncer", npc_kind="vampire")

    def get(self, path: str, by: Person | None = None, **params: Any) -> Any:
        return ok((by or self.troupe.storyteller).client.get(path, params=params))

    def check(self, found: set[str]) -> None:
        """The ordinary NPC is there, and the Quick NPC isn't."""
        assert self.regular in found
        assert self.quick not in found


@pytest.fixture
def lists(troupe: Troupe) -> Lists:
    return Lists(troupe)


def test_left_out_of_the_roster(lists: Lists) -> None:
    # The roster's Characters and NPCs, and the pickers that read it: titles, the
    # Players tab, feeding territories and a scene's search.
    found = lists.get(f"/troupes/{lists.troupe.id}/characters")
    lists.check({e["character_id"] for e in found})


def test_left_out_of_the_rosters_filter(lists: Lists) -> None:
    body = {"match": "all", "items": [{"what": "status", "op": "is", "value": "npc"}]}
    found = lists.troupe.storyteller.client.post(
        f"/troupes/{lists.troupe.id}/characters/search", json=body
    )
    lists.check({m["character_id"] for m in ok(found)})


def test_left_out_of_printing_the_troupes_sheets(lists: Lists) -> None:
    path = f"/troupes/{lists.troupe.id}/print"
    names = {s["character_name"] for s in lists.get(path)}
    assert "Bartender" in names and "Bouncer" not in names
    named = lists.troupe.storyteller.client.get(path, params={"characters": [lists.quick]})
    assert named.status_code == 404


def test_left_out_of_the_npc_list(lists: Lists) -> None:
    # The list a Retainers background links its NPC from.
    lists.check({n["id"] for n in lists.get(f"/troupes/{lists.troupe.id}/npcs")})


def test_left_out_of_the_whos_who(lists: Lists) -> None:
    for npc in (lists.regular, lists.quick):
        listed = lists.troupe.storyteller.client.put(
            f"/troupes/{lists.troupe.id}/npcs/{npc}/whos-who", json={"listed": True}
        )
        assert listed.status_code == 200, listed.text
    found = lists.get(f"/troupes/{lists.troupe.id}/whos-who")
    lists.check({e["character_id"] for e in found["entries"]})


def test_never_given_to_a_player(lists: Lists) -> None:
    preview = lists.get(f"/characters/{lists.quick}/give-to-player")
    assert "Quick NPC" in preview["refusal"]


def test_never_checked_in(lists: Lists) -> None:
    game_id = game(lists.troupe, timedelta(minutes=-5))
    path = f"/troupes/{lists.troupe.id}/games/{game_id}/attendance"
    by_hand = lists.troupe.storyteller.client.post(path, json={"character_id": lists.quick})
    assert by_hand.status_code == 404


def test_left_out_of_the_bonds_choices(lists: Lists) -> None:
    on = lists.troupe.storyteller.client.put(
        f"/troupes/{lists.troupe.id}/blood-bonds", json={"setting": "staff"}
    )
    assert on.status_code == 200, on.text
    found = lists.get(f"/troupes/{lists.troupe.id}/bonds")
    lists.check({c["id"] for c in found["characters"]})


def test_left_out_of_the_vaulderie_choices(lists: Lists) -> None:
    on = lists.troupe.storyteller.client.put(
        f"/troupes/{lists.troupe.id}/blood-bonds", json={"setting": "staff"}
    )
    assert on.status_code == 200, on.text
    found = lists.get(f"/troupes/{lists.troupe.id}/vinculum")
    lists.check({c["id"] for c in found["characters"]})


def test_left_out_of_the_troupes_export(lists: Lists) -> None:
    response = lists.troupe.storyteller.client.get(
        f"/troupes/{lists.troupe.id}/character-backups", params={"which": "npcs"}
    )
    assert response.status_code == 200, response.text
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        manifest = json.loads(archive.read("manifest.json"))
    assert [c["name"] for c in manifest["characters"]] == ["Bartender"]


def test_left_out_of_search(lists: Lists) -> None:
    def characters(q: str) -> set[str]:
        groups = lists.get("/search", q=q, troupe_id=lists.troupe.id)["groups"]
        return {h["id"] for g in groups if g["kind"] == "characters" for h in g["hits"]}

    assert lists.regular in characters("Bartender")
    assert lists.quick not in characters("Bouncer")


def test_left_out_of_the_story_bible(lists: Lists) -> None:
    found = lists.get(f"/troupes/{lists.troupe.id}/story-bible")
    lists.check({n["id"] for n in found["npcs"]})


def test_left_out_of_the_chronicle(lists: Lists) -> None:
    found = lists.get(f"/troupes/{lists.troupe.id}/chronicle")
    lists.check({e["character_id"] for e in found["events"] if e["character_id"]})


def test_left_out_of_the_boon_ledgers_choices(lists: Lists) -> None:
    on = lists.troupe.storyteller.client.put(
        f"/troupes/{lists.troupe.id}/boon-ledger", json={"on": True}
    )
    assert on.status_code == 200, on.text
    found = lists.get(f"/troupes/{lists.troupe.id}/boon-characters")
    lists.check({c["id"] for c in found})


def test_left_out_of_the_shared_background_choices(lists: Lists) -> None:
    found = lists.get(f"/troupes/{lists.troupe.id}/shared-backgrounds/choices")
    lists.check({c["id"] for c in found["characters"]})


def test_left_out_of_the_influence_log_choices(lists: Lists) -> None:
    found = lists.get(f"/troupes/{lists.troupe.id}/influence-log/choices")
    lists.check({c["id"] for c in found["characters"]})


def test_left_out_of_the_locations_controllers(lists: Lists) -> None:
    found = lists.get(f"/troupes/{lists.troupe.id}/locations/catalogue")
    lists.check({c["id"] for c in found["characters"]})


def test_left_out_of_the_quest_characters(lists: Lists) -> None:
    found = lists.get(f"/troupes/{lists.troupe.id}/quest-characters")
    lists.check({c["id"] for c in found})


def test_left_out_of_the_sire_lines_and_sire_choices(lists: Lists) -> None:
    tree = lists.get(f"/troupes/{lists.troupe.id}/sire-lines")
    lists.check({n["character_id"] for n in tree["nodes"] if n["character_id"]})
    choices = lists.get(f"/characters/{lists.agnes}/sire/choices")
    lists.check({c["character_id"] for c in choices})


def test_left_out_of_who_items_go_to(lists: Lists) -> None:
    found = lists.get(f"/characters/{lists.agnes}/equipment")
    lists.check({r["id"] for r in found["receivers"]})


def test_left_out_of_the_characters_on_its_makers_page(lists: Lists) -> None:
    storyteller = lists.troupe.storyteller
    found = lists.get(f"/players/{storyteller.id}", by=lists.troupe.custodian)
    lists.check({c["id"] for c in found["characters"]})
