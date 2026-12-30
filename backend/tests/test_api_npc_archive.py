"""Archiving an NPC (#1457): housekeeping outside the story, undone at any time, that
leaves it out of the troupe's lists, search and pickers; and deleting one for good,
with the dialog's preview of every link and what deleting does to it."""

import re
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.routing import iter_route_contexts
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import deletion
from horatio.app import app
from tests.api_helpers import Person, Troupe, new_character
from tests.test_api_boons import Ledger
from tests.test_api_downtimes import new_cycle
from tests.test_api_ghouls import allow, ghoul_of

pytestmark = pytest.mark.usefixtures("ghoul_rules")


def ok(response: Any, code: int = 200) -> Any:
    assert response.status_code == code, response.text
    return response.json() if response.content else None


def vampire_npc(troupe: Troupe, name: str, title: str | None = None) -> str:
    """A sheeted vampire NPC of the troupe's, a Camarilla Toreador, holding `title` if
    given."""
    made = ok(
        troupe.storyteller.client.post(f"/troupes/{troupe.id}/npcs", json={"name": name}), 201
    )
    npc = made["id"]
    ok(
        troupe.storyteller.client.put(
            f"/characters/{npc}/npc/ratings", json={"category": "clan", "name": "Toreador"}
        )
    )
    ok(
        troupe.storyteller.client.put(
            f"/characters/{npc}/npc/ratings", json={"category": "sect", "name": "Camarilla"}
        )
    )
    if title is not None:
        ok(
            troupe.storyteller.client.put(
                f"/troupes/{troupe.id}/characters/{npc}/titles", json={"titles": [title]}
            )
        )
    return npc


def archive(by: Person, npc: str) -> Any:
    return by.client.post(f"/characters/{npc}/archive")


def unarchive(by: Person, npc: str) -> Any:
    return by.client.post(f"/characters/{npc}/unarchive")


def logged(troupe: Troupe) -> list[str]:
    return [e["message"] for e in ok(troupe.lead.client.get(f"/troupes/{troupe.id}/log"))]


@pytest.fixture
def ledger(client_for: Callable[[], TestClient], session: Session) -> Ledger:
    return Ledger(Troupe(client_for, session))


@pytest.fixture
def troupe(ledger: Ledger) -> Troupe:
    return ledger.troupe


# --- archiving and unarchiving -----------------------------------------------------------------


def test_running_staff_archive_an_npc_and_unarchive_it_in_the_log(troupe: Troupe) -> None:
    npc = vampire_npc(troupe, "Archibald")

    archived = ok(archive(troupe.assistant, npc))

    assert archived["archived_at"] is not None
    assert archived["archived_by"] == "assistant"
    assert archived["status"] == "active"
    assert "assistant archived the NPC Archibald." in logged(troupe)
    # Its page stays readable.
    assert ok(troupe.storyteller.client.get(f"/characters/{npc}"))["archived_at"] is not None

    back = ok(unarchive(troupe.storyteller, npc))

    assert (back["archived_at"], back["archived_by"]) == (None, None)
    assert "storyteller unarchived the NPC Archibald." in logged(troupe)
    # The NPC's own log has both.
    timeline = ok(troupe.lead.client.get(f"/characters/{npc}/log"))
    messages = str(timeline)
    assert "archived the NPC Archibald" in messages and "unarchived the NPC" in messages


def test_only_running_staff_and_the_custodian_archive(troupe: Troupe) -> None:
    npc = vampire_npc(troupe, "Archibald")
    for person in (troupe.narrator, troupe.player, troupe.stranger):
        assert archive(person, npc).status_code in (403, 404)
    ok(archive(troupe.lead, npc))
    for person in (troupe.narrator, troupe.player, troupe.stranger):
        assert unarchive(person, npc).status_code in (403, 404)
    ok(unarchive(troupe.custodian, npc))


def test_a_pc_is_never_archived_and_twice_is_refused(troupe: Troupe, ledger: Ledger) -> None:
    assert archive(troupe.player, ledger.agnes).status_code == 409
    npc = vampire_npc(troupe, "Archibald")
    ok(archive(troupe.storyteller, npc))
    assert archive(troupe.storyteller, npc).status_code == 409
    ok(unarchive(troupe.storyteller, npc))
    assert unarchive(troupe.storyteller, npc).status_code == 409


def test_a_retired_npc_can_be_archived(troupe: Troupe) -> None:
    npc = vampire_npc(troupe, "Archibald")
    ok(troupe.storyteller.client.post(f"/characters/{npc}/retire"))
    assert ok(archive(troupe.storyteller, npc))["status"] == "retired"


def test_an_assigned_npc_is_archived_only_once_the_assignment_ends(troupe: Troupe) -> None:
    npc = vampire_npc(troupe, "Archibald")
    made = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/npc-assignments",
        json={"character_id": npc, "user_id": troupe.narrator.id},
    )
    assignment = ok(made, 201)

    refused = archive(troupe.storyteller, npc)

    assert refused.status_code == 409
    assert "assigned to narrator (@narrator)" in refused.json()["detail"]
    assert "hide it from their list" in refused.json()["detail"]
    ok(
        troupe.storyteller.client.post(
            f"/troupes/{troupe.id}/npc-assignments/take-back", json={"ids": [assignment["id"]]}
        ),
        204,
    )
    ok(archive(troupe.storyteller, npc))
    # Nor is an archived one assigned, or given to a player.
    again = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/npc-assignments",
        json={"character_id": npc, "user_id": troupe.narrator.id},
    )
    assert again.status_code == 409
    give = ok(troupe.storyteller.client.get(f"/characters/{npc}/give-to-player"))
    assert "archived" in give["refusal"]


def test_archiving_changes_nothing_in_play(troupe: Troupe, ledger: Ledger) -> None:
    npc = vampire_npc(troupe, "Archibald", title="Prince")
    boon = ledger.one(npc, ledger.agnes)
    ok(archive(troupe.storyteller, npc))

    # Its boon and title stay, and the ledger marks it for staff.
    found = ledger.get(boon).json()
    assert (found["debtor"]["name"], found["debtor"]["archived"]) == ("Archibald", True)
    assert found["debtor"]["standing"] == "active"
    roster = ok(
        troupe.storyteller.client.get(f"/troupes/{troupe.id}/characters", params={"archived": True})
    )
    assert next(e for e in roster if e["character_id"] == npc)["titles"] == ["Prince"]


# --- left out of lists, search and pickers -----------------------------------------------------


def camarilla_member(troupe: Troupe) -> str:
    """Beatrice, the player's Camarilla vampire at home in the troupe, Accepted there."""
    beatrice = new_character(troupe, troupe.player, "Beatrice")
    ok(
        troupe.player.client.put(
            f"/characters/{beatrice}/traits",
            json={"category": "sect", "name": "Camarilla", "rating": None},
        )
    )
    asked = ok(
        troupe.player.client.post(
            f"/characters/{beatrice}/home-troupe", json={"troupe_id": troupe.id}
        ),
        201,
    )
    ok(troupe.lead.client.post(f"/approvals/{asked['id']}/approve", json={}))
    return beatrice


class World:
    """A troupe with Agnes, a player character at home there, and two titled Toreador
    NPCs: Bartholomew, kept, and Archibald, archived. The storyteller has a ghoul of
    their own to find domitors for."""

    def __init__(self, ledger: Ledger) -> None:
        self.ledger = ledger
        self.troupe = troupe = ledger.troupe
        self.agnes = ledger.agnes
        self.kept = vampire_npc(troupe, "Bartholomew", title="Prince")
        self.archived = vampire_npc(troupe, "Archibald", title="Seneschal")
        allow(troupe, ["vampire", "ghoul"])
        self.ghoul = ghoul_of(troupe.storyteller, {"name": "Lady Vasquez", "clan": "Toreador"})
        self.beatrice = camarilla_member(troupe)
        ok(archive(troupe.storyteller, self.archived))

    def get(self, path: str, by: Person | None = None, **params: Any) -> Any:
        return ok((by or self.troupe.storyteller).client.get(path, params=params))

    def check(self, found: Any) -> None:
        """The kept NPC is there, and the archived one isn't."""
        ids = set(re.findall(r"[0-9a-f]{8}-[0-9a-f-]{27}", str(found)))
        assert self.kept in ids
        assert self.archived not in ids


@pytest.fixture
def world(ledger: Ledger) -> World:
    return World(ledger)


def test_left_out_of_the_roster_unless_asked_for(world: World) -> None:
    path = f"/troupes/{world.troupe.id}/characters"
    world.check(world.get(path))
    shown = world.get(path, archived=True)
    assert next(e for e in shown if e["character_id"] == world.archived)["archived"] is True
    assert next(e for e in shown if e["character_id"] == world.kept)["archived"] is False


def test_left_out_of_the_rosters_filter_unless_asked_for(world: World) -> None:
    path = f"/troupes/{world.troupe.id}/characters/search"
    body = {"match": "all", "items": [{"what": "status", "op": "is", "value": "npc"}]}
    client = world.troupe.storyteller.client
    world.check(ok(client.post(path, json=body)))
    found = ok(client.post(path, json=body, params={"archived": True}))
    assert world.archived in {m["character_id"] for m in found}


def test_left_out_of_search_unless_asked_for(world: World) -> None:
    def characters(**params: Any) -> tuple[set[str], int]:
        found = world.get("/search", troupe_id=world.troupe.id, **params)
        hits = {h["id"] for g in found["groups"] if g["kind"] == "characters" for h in g["hits"]}
        return hits, found["archived"]

    assert characters(q="Bartholomew") == ({world.kept}, 0)
    # It says how many it left out, for the search's Show archived.
    assert characters(q="Archibald") == (set(), 1)
    hits, _ = characters(q="Archibald", archived=True)
    assert hits == {world.archived}
    assert world.get("/search", q="Archibald", archived=True)["archived"] == 0


def test_left_out_of_the_troupes_play_tab(world: World) -> None:
    world.check(world.get(f"/troupes/{world.troupe.id}/play"))


def test_printed_only_when_named(world: World) -> None:
    path = f"/troupes/{world.troupe.id}/print"
    names = {s["character_name"] for s in world.get(path)}
    assert "Bartholomew" in names and "Archibald" not in names
    named = world.get(path, characters=[world.archived])
    assert [s["character_name"] for s in named] == ["Archibald"]


def test_still_on_the_whos_who_as_nothing_in_play_changes(world: World) -> None:
    found = world.get(f"/troupes/{world.troupe.id}/whos-who", by=world.troupe.player)
    assert world.archived in str(found)


# Every endpoint that offers characters to pick from, by how a test asks it (each a
# function of the World), or why it isn't one that could offer an archived NPC. A new
# endpoint whose path looks like a picker's must be added to one or the other, so it
# can't forget to leave archived NPCs out (#1457).
PICKER_PATH = re.compile(
    r"(choice|candidate|target|sire|patron|teacher|linkable|other|recipient|characters|npcs"
    r"|catalogue|receiver|people|holder)s?$"
)
Ask = Callable[[World], Any]


def _troupe(path: str) -> Ask:
    return lambda w: w.get(path.replace("{troupe_id}", w.troupe.id))


def _linkable(w: World) -> Any:
    cycle = new_cycle(w.troupe)
    return w.get(f"/cycles/{cycle['id']}/aimed/linkable")


def _talking_with(w: World) -> Any:
    """Whom staff can add to a private conversation (#1465): one between Agnes and
    Beatrice, asked for on their behalf."""
    asked = ok(
        w.troupe.storyteller.client.post(
            f"/characters/{w.agnes}/conversations",
            json={"troupe_id": w.troupe.id, "others": [w.beatrice]},
        )
    )
    return w.get(f"/conversations/{asked['conversation']['id']}/choices")


def _map_characters(w: World) -> Any:
    """Whom a domain's editor gives a personal domain to (#1542), as staff ask it."""
    made = ok(
        w.troupe.storyteller.client.post(
            f"/troupes/{w.troupe.id}/maps", json={"name": "The city", "kind": "image"}
        ),
        201,
    )
    return w.get(f"/maps/{made['id']}/characters")


PICKERS: dict[str, Ask] = {
    "/characters/{character_id}/conversations/choices": lambda w: w.get(
        f"/characters/{w.agnes}/conversations/choices", troupe_id=w.troupe.id
    ),
    "/conversations/{conversation_id}/choices": _talking_with,
    "/characters/{character_id}/domitor/choices": lambda w: w.get(
        f"/characters/{w.ghoul}/domitor/choices"
    ),
    "/characters/{character_id}/play/others": lambda w: w.get(
        f"/characters/{w.beatrice}/play/others", by=w.troupe.player
    ),
    "/characters/{character_id}/play/targets": lambda w: w.get(
        f"/characters/{w.agnes}/play/targets", by=w.troupe.player
    ),
    "/characters/{character_id}/sire/choices": lambda w: w.get(
        f"/characters/{w.agnes}/sire/choices"
    ),
    "/characters/{character_id}/teaching/choices": lambda w: w.get(
        f"/characters/{w.agnes}/teaching/choices"
    ),
    "/characters/{character_id}/status/patrons": lambda w: w.get(
        f"/characters/{w.beatrice}/status/patrons"
    ),
    "/cycles/{cycle_id}/aimed/linkable": _linkable,
    "/maps/{map_id}/characters": _map_characters,
    "/troupes/{troupe_id}/boon-characters": _troupe("/troupes/{troupe_id}/boon-characters"),
    "/troupes/{troupe_id}/characters": _troupe("/troupes/{troupe_id}/characters"),
    "/troupes/{troupe_id}/influence-log/choices": _troupe(
        "/troupes/{troupe_id}/influence-log/choices"
    ),
    "/troupes/{troupe_id}/locations/catalogue": _troupe("/troupes/{troupe_id}/locations/catalogue"),
    "/troupes/{troupe_id}/npcs": _troupe("/troupes/{troupe_id}/npcs"),
    "/troupes/{troupe_id}/quest-characters": _troupe("/troupes/{troupe_id}/quest-characters"),
    "/troupes/{troupe_id}/shared-backgrounds/choices": _troupe(
        "/troupes/{troupe_id}/shared-backgrounds/choices"
    ),
}
# Pickers that ask the same query as one checked above, as the function named says.
SAME_QUERY: dict[str, str] = {
    # Its sires are its domitor's choices: domitors.candidates.
    "/characters/{character_id}/embrace/sires": "/characters/{character_id}/domitor/choices",
    # quests.troupe_characters.
    "/characters/{character_id}/quests/{quest_id}/share-choices": (
        "/troupes/{troupe_id}/quest-characters"
    ),
    # teaching.holders asks quick_npcs.listed(), as the roster does; it needs a troupe's
    # teacher rules to answer at all (tests/test_api_teachers.py).
    "/characters/{character_id}/teachers": "/troupes/{troupe_id}/characters",
    # Whom a letter can go to are those a conversation can be with: conversations.choices.
    "/characters/{character_id}/letters/choices": (
        "/characters/{character_id}/conversations/choices"
    ),
}
NOT_PICKERS: dict[str, str] = {
    "/audit/characters": "the custodian's search of the audit log, by any character ever",
    "/characters": "the player's own characters",
    "/characters/{character_id}/downtime/block-choices": "influence to block, not characters",
    "/characters/{character_id}/free-choices": "traits, not characters",
    "/characters/{character_id}/power-choices": "powers, not characters",
    "/characters/{character_id}/sire": "the sire it has, marked archived for staff",
    "/cycles/{cycle_id}/participant-choices": "PCs, and NPCs assigned, which archived aren't",
    "/locations/{location_id}/holders": "those who have held it",
    "/responses/{response_id}/investigation/targets": "those the action was aimed at",
    "/troupes/{troupe_id}/between-characters": "settings and players, not characters",
    "/troupes/{troupe_id}/feeding-territories/{territory_id}/holders": "those who have held it",
    "/troupes/{troupe_id}/house-traits/choices": "traits, not characters",
    "/troupes/{troupe_id}/house-traits/{house_trait_id}/holders": "those holding a trait",
    "/troupes/{troupe_id}/npc-assignments/people": "people, not characters",
    "/troupes/{troupe_id}/quick-npcs": "the troupe's Quick NPCs, kept apart already",
}


def test_every_picker_is_checked_for_archived_npcs() -> None:
    paths = {
        (r.path or "").removeprefix("/api")
        for r in iter_route_contexts(app.routes)
        if "GET" in (r.methods or ())
    }
    pickers = {p for p in paths if PICKER_PATH.search(p)}

    known = PICKERS.keys() | SAME_QUERY.keys() | NOT_PICKERS.keys()
    assert sorted(pickers - known) == []
    assert sorted(known - paths) == []
    assert set(SAME_QUERY.values()) <= PICKERS.keys()


@pytest.mark.parametrize("path", sorted(PICKERS))
def test_left_out_of_each_picker(world: World, path: str) -> None:
    world.check(PICKERS[path](world))


def test_left_out_of_the_pickers_inside_other_screens(world: World) -> None:
    troupe = world.troupe
    staff = troupe.storyteller.client
    ok(staff.put(f"/troupes/{troupe.id}/blood-bonds", json={"setting": "staff"}))
    world.check(world.get(f"/troupes/{troupe.id}/bonds")["characters"])
    world.check(world.get(f"/troupes/{troupe.id}/vinculum")["characters"])
    world.check(world.get(f"/characters/{world.agnes}/equipment")["receivers"])


# --- deleting -----------------------------------------------------------------------------


def test_only_the_lead_and_storytellers_delete_an_npc(troupe: Troupe) -> None:
    first, second = (vampire_npc(troupe, n) for n in ("One", "Two"))

    refused = troupe.assistant.client.delete(f"/characters/{first}")

    assert refused.status_code == 403
    assert "Archive it instead" in refused.json()["detail"]
    ok(troupe.storyteller.client.delete(f"/characters/{first}"), 204)
    ok(troupe.lead.client.delete(f"/characters/{second}"), 204)
    for person in (troupe.narrator, troupe.player):
        assert person.client.delete(f"/characters/{first}").status_code in (403, 404)


def test_the_custodian_deletes_one_with_custodian_access_on(troupe: Troupe) -> None:
    npc = vampire_npc(troupe, "Archibald")
    ok(troupe.custodian.client.delete(f"/characters/{npc}"), 204)


def preview(by: Person, character_id: str) -> Any:
    return ok(by.client.get(f"/characters/{character_id}/deletion/preview"))


def test_the_preview_lists_each_link_by_what_deleting_does(troupe: Troupe, ledger: Ledger) -> None:
    npc = vampire_npc(troupe, "Archibald")
    ledger.one(npc, ledger.agnes)
    allow(troupe, ["vampire", "ghoul"])
    ghoul = ghoul_of(troupe.storyteller, {"character_id": npc})
    ok(
        troupe.storyteller.client.post(
            f"/troupes/{troupe.id}/npc-assignments",
            json={"character_id": npc, "user_id": troupe.narrator.id},
        ),
        201,
    )

    found = preview(troupe.storyteller, npc)

    links = {link["label"]: link for link in found["links"]}
    assert links["boons it owes"] == {
        "outcome": "kept",
        "label": "boons it owes",
        "count": 1,
        "names": ["Agnes"],
    }
    assert (
        links["ghouls it is domitor to"]["outcome"],
        links["ghouls it is domitor to"]["names"],
    ) == (
        "kept",
        ["Renfield"],
    )
    assigned = links["its assignment to a narrator or a player"]
    assert (assigned["outcome"], assigned["names"]) == ("ended", ["narrator"])
    assert links["its sheet"]["outcome"] == "removed"
    assert links["its places in troupes"]["names"] == ["Lords of the Night"]
    assert (found["can_delete"], found["can_archive"]) == (True, True)
    # Each outcome is one of the four, and links it doesn't have aren't listed.
    assert {link["outcome"] for link in found["links"]} <= set(deletion.OUTCOMES)
    assert "boons it holds" not in links
    # An assistant storyteller sees it too, to archive instead; others don't.
    assistant = preview(troupe.assistant, npc)
    assert (assistant["can_delete"], assistant["can_archive"]) == (False, True)
    assert troupe.narrator.client.get(f"/characters/{npc}/deletion/preview").status_code in (
        403,
        404,
    )

    # Deleting does as it said: the boon and the ghoul keep its name.
    ok(troupe.storyteller.client.delete(f"/characters/{npc}"), 204)
    boons = ledger.ledger()["boons"]
    assert [(b["debtor"]["character_id"], b["debtor"]["name"]) for b in boons] == [
        (None, "Archibald")
    ]
    domitor = ok(troupe.storyteller.client.get(f"/characters/{ghoul}/domitor"))
    assert (domitor["character_id"], domitor["name"]) == (None, "Archibald")


def test_marked_archived_where_it_is_linked_for_staff(troupe: Troupe) -> None:
    npc = vampire_npc(troupe, "Archibald")
    allow(troupe, ["vampire", "ghoul"])
    ghoul = ghoul_of(troupe.storyteller, {"character_id": npc})
    ok(archive(troupe.storyteller, npc))

    domitor = ok(troupe.storyteller.client.get(f"/characters/{ghoul}/domitor"))

    assert (domitor["name"], domitor["archived"]) == ("Archibald", True)
