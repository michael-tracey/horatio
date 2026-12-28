"""Every route that changes something says who may use it (tests.route_access), and is held
to it (#1564): it refuses whoever isn't signed in, any request without the X-Horatio header,
and each person its policy refuses, and lets in those it lets in.

While the custodian views as someone, every change is refused: test_api_viewing sweeps that.
"""

from collections import Counter
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import Engine

from horatio import permissions
from horatio.app import CSRF_HEADER, NOT_FROM_BROWSERS
from horatio.permissions import Role, TroupeAction
from tests.conftest import clients_on, keep_inside, rolled_back
from tests.route_access import ACCESS, EVERYONE, GROUPS, LISTED, PUBLIC, Policy
from tests.route_access_world import ROUTES, World

# Sent to every route that refuses them; the others only to one of each policy's, as a
# route asks its policy's check for everyone. `other`, in the troupe but not whose it is,
# goes to every route that is someone's own as well.
THOROUGH = {"rival", "player", "narrator"}

# Routes that refuse with a 409, as the person may see what they ask about, and its words.
SAYS_WHO = {
    "POST /characters/{character_id}/status/resolve": "Only staff",
    "PUT /characters/{character_id}/status/bans": "Only staff",
    "POST /characters/{character_id}/status/suppress": "Only staff",
    "POST /characters/{character_id}/status/suppressions/{suppression_id}/lift": "Only staff",
    "PUT /characters/{character_id}/status/sect-dates": "Only staff",
    "POST /characters/{character_id}/status/lost-patronage": "Only staff",
    "POST /responses/{response_id}/accept": "Only responses assigned to any narrator",
    "POST /responses/{response_id}/decline": "You can only decline responses assigned to you",
}

# Staff's routes that don't ask their line of TROUPE_POLICY for the lead, sent this little.
ASKS_LATER = {
    # They look for the row in their body or address first.
    "POST /characters/{character_id}/house-traits",
    "POST /characters/{character_id}/xp/{entry_id}/correction",
    # Whoever may write posts isn't asked whether they may propose one.
    "POST /troupes/{troupe_id}/posts",
}

# Someone each policy lets in, the least of its staff first, at one of its routes.
LET_IN: list[tuple[str, str, dict[str, Any]]] = [
    ("stranger", "PUT /profile", {}),
    ("player", "DELETE /letters/{letter_id}", {}),
    ("rival", "POST /blog/articles", {}),
    ("custodian_off", "POST /blog/articles", {}),
    ("narrator", "DELETE /blog/articles/{article_id}", {}),
    ("custodian_off", "PUT /blog/articles/{article_id}/tags", {}),
    ("other", "PUT /troupes/{troupe_id}/games/{game_id}/rsvp", {}),
    ("narrator", "PUT /troupes/{troupe_id}/games/{game_id}/rsvp", {}),
    ("player", "DELETE /conversations/{conversation_id}/characters/{character_id}", {}),
    ("assistant", "DELETE /conversations/{conversation_id}/characters/{character_id}", {}),
    ("player", "PUT /characters/{character_id}/pronouns", {}),
    (
        "player",
        "PUT /characters/{character_id}/traits",
        {"category": "skills", "name": "Athletics", "rating": 1},
    ),
    ("player", "PUT /characters/{character_id}/identities", {}),
    ("assistant", "PUT /characters/{character_id}/identities", {}),
    ("assistant", "POST /quests/{quest_id}/log", {}),
    ("lead", "PUT /troupes/{troupe_id}/staff-two-step", {}),
    ("custodian", "PUT /audit/settings", {}),
    ("custodian", "PUT /site/getting-ready", {}),
    ("custodian_off", "PUT /site/getting-ready", {}),
    ("custodian_off", "POST /players/{user_id}/email-change", {"reason": "They asked."}),
    ("storyteller", "PATCH /troupes/{troupe_id}", {}),
    ("custodian", "PATCH /troupes/{troupe_id}", {}),
    ("lead", "POST /troupes/{troupe_id}/archive", {}),
    ("storyteller", "PUT /troupes/{troupe_id}/staff", {"handle": "other", "role": "narrator"}),
    ("storyteller", "PUT /troupes/{troupe_id}/profile", {}),
    ("storyteller", "PUT /troupes/{troupe_id}/letters/settings", {}),
    ("storyteller", "DELETE /characters/{character_id}/claim-link", {}),
    ("lead", "DELETE /troupes/{troupe_id}/scenes", {}),
    ("storyteller", "PUT /troupes/{troupe_id}/connectors/{kind}", {}),
    ("assistant", "POST /requests/{request_id}/claim", {}),
    ("lead", "POST /requests/{request_id}/hand", {"to": "{assistant.id}"}),
    ("assistant", "PUT /troupes/{troupe_id}/games/{game_id}/checkin", {}),
    ("assistant", "POST /characters/{character_id}/xp", {}),
    ("assistant", "POST /approvals/{approval_id}/decline", {}),
    ("assistant", "POST /characters/{character_id}/embrace/died", {}),
    ("assistant", "POST /troupes/{troupe_id}/equipment/templates", {}),
    ("assistant", "POST /cycles/{cycle_id}/close", {}),
    ("assistant", "PUT /responses/{response_id}/assignment", {}),
    ("assistant", "POST /cycles/{cycle_id}/participants/{participant_id}/feeding-adjustments", {}),
    ("narrator", "POST /troupes/{troupe_id}/random-tables/{name}/roll", {}),
    ("assistant", "POST /troupes/{troupe_id}/locations", {}),
    ("assistant", "PUT /troupes/{troupe_id}/random-tables", {}),
    ("assistant", "POST /deliveries/{delivery_id}/mark-sent", {}),
    ("assistant", "PUT /characters/{character_id}/visible-note", {}),
    ("assistant", "POST /troupes/{troupe_id}/npcs", {}),
    ("assistant", "POST /characters/{character_id}/archive", {}),
    ("assistant", "POST /troupes/{troupe_id}/titles", {}),
    ("assistant", "POST /characters/{character_id}/status/suppress", {}),
    ("assistant", "POST /characters/{character_id}/conditions", {}),
    ("assistant", "DELETE /influence-entries/{entry_id}", {}),
    ("assistant", "DELETE /shared-backgrounds/{shared_id}", {}),
    ("assistant", "POST /quests/{quest_id}/close", {}),
    ("assistant", "POST /troupes/{troupe_id}/maps", {}),
    ("assistant", "POST /troupes/{troupe_id}/play/reset", {}),
    ("assistant", "POST /troupes/{troupe_id}/scenes", {}),
    ("assistant", "PUT /troupes/{troupe_id}/setting", {}),
    ("assistant", "PUT /troupes/{troupe_id}/boon-reports-told", {}),
    ("assistant", "POST /troupes/{troupe_id}/bonds/known", {}),
    ("assistant", "DELETE /posts/{post_id}/picture", {}),
    (
        "assistant",
        "POST /troupes/{troupe_id}/npc-assignments",
        {"character_id": "{npc}", "user_id": "{narrator.id}"},
    ),
    ("narrator", "POST /troupes/{troupe_id}/posts", {"agency_id": "{first[agencies]}"}),
]


@pytest.fixture(scope="module")
def built(engine: Engine) -> Iterator[World]:
    """One world for the whole file: making it takes longer than hundreds of requests."""
    with pytest.MonkeyPatch.context() as patch, engine.connect() as connection:
        keep_inside(patch)
        with rolled_back(connection) as session, clients_on(session) as client_for:
            yield World(client_for, session)


@pytest.fixture
def world(built: World) -> Iterator[World]:
    with built.undone():
        yield built


def answer(route: str, response: Any) -> str:
    return f"{route}: {response.status_code} {response.text[:200]}"


def test_every_route_that_changes_something_says_who_may_use_it() -> None:
    unlisted = sorted(ROUTES.keys() - ACCESS.keys())
    assert not unlisted, "Say who may use these in tests/route_access.py"
    gone = sorted(ACCESS.keys() - ROUTES.keys())
    assert not gone, "Take these out of tests/route_access.py, or correct them"
    assert [r for r, times in Counter(LISTED).items() if times > 1] == []


def test_only_public_routes_take_someone_who_is_not_signed_in(world: World) -> None:
    wrong: list[str] = []
    for route, policy in ACCESS.items():
        response = world.send(world.anonymous, route)
        turned_away = response.status_code == 401 and "Sign in first." in response.text
        if turned_away == (policy is PUBLIC):
            wrong.append(answer(route, response))
    assert wrong == []


def test_every_change_needs_the_header_no_other_site_can_send(world: World) -> None:
    client = world.lead.client
    header = client.headers.pop(CSRF_HEADER)
    try:
        answers = {route: world.send(client, route) for route in ACCESS}
    finally:
        client.headers[CSRF_HEADER] = header
    # Discord's servers send no header of ours: their signature stands for it.
    signed = {f"POST {path.removeprefix('/api')}" for path in NOT_FROM_BROWSERS}
    assert [answers.pop(route).status_code for route in signed] == [401]
    assert [
        answer(route, response)
        for route, response in answers.items()
        if response.status_code != 403 or CSRF_HEADER not in response.text
    ] == []


def refusing(who: str) -> Iterator[str]:
    """The routes to send `who` to, of those that refuse them."""
    for policy, routes in GROUPS:
        if who not in policy.refuses:
            continue
        everywhere = who in THOROUGH or (who == "other" and policy.action is None)
        yield from routes if everywhere else list(routes)[:1]


@pytest.mark.parametrize("who", sorted(EVERYONE))
def test_a_route_refuses_whoever_its_policy_does(world: World, who: str) -> None:
    wrong: list[str] = []
    for route in refusing(who):
        response = world.send(world.person(who).client, route)
        said = SAYS_WHO.get(route)
        if response.status_code == 409 and said and said in response.text:
            continue
        if response.status_code not in (403, 404):
            wrong.append(answer(route, response))
    assert wrong == []


class Asked(Exception):
    pass


class Watched(dict[TroupeAction, frozenset[Role]]):
    """TROUPE_POLICY, stopping the request as it asks the line looked out for."""

    looking_for: TroupeAction | None = None

    def __getitem__(self, action: TroupeAction) -> frozenset[Role]:
        if action is self.looking_for:
            raise Asked
        return super().__getitem__(action)


def test_a_staff_route_asks_the_line_of_the_policy_it_is_listed_under(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    watched = Watched(permissions.TROUPE_POLICY)
    monkeypatch.setattr(permissions, "TROUPE_POLICY", watched)
    wrong: list[str] = []
    for route, policy in ACCESS.items():
        if policy.action is None or route in ASKS_LATER:
            continue
        watched.looking_for = policy.action
        try:
            response = world.send(world.lead.client, route)
        except Asked:
            continue
        wrong.append(f"{policy.action.name} not asked by {answer(route, response)}")
    assert wrong == []


def test_a_route_lets_in_whoever_its_policy_does(built: World) -> None:
    wrong: list[str] = []
    for who, route, given in LET_IN:
        assert who not in ACCESS[route].refuses
        with built.undone():
            response = built.send(built.person(who).client, route, given)
        if not response.is_success:
            wrong.append(f"{who} at {answer(route, response)}")
    assert wrong == []


def test_every_policy_is_shown_letting_someone_in() -> None:
    shown: set[Policy] = {ACCESS[route] for _, route, _ in LET_IN}
    assert {p.lets_in for p in set(ACCESS.values()) - shown - {PUBLIC}} == set()


def test_only_the_lead_renames_a_troupe(world: World) -> None:
    """`PATCH /troupes/{troupe_id}` is listed under the house rules, a storyteller's too."""
    address = f"/troupes/{world.id}"
    refused = world.storyteller.client.patch(address, json={"name": "Night Court"})
    assert refused.status_code == 403, refused.text
    renamed = world.lead.client.patch(address, json={"name": "Night Court"})
    assert renamed.status_code == 200, renamed.text


def test_a_narrator_works_only_on_the_quest_assigned_to_them(world: World) -> None:
    quest = f"/quests/{world.first['quests']}"
    line = {"text": "Asked at the docks"}
    assert world.narrator.client.post(f"{quest}/log", json=line).status_code in (403, 404)
    given = world.lead.client.put(f"{quest}/assignment", json={"user_id": world.narrator.id})
    assert given.status_code == 200, given.text
    logged = world.narrator.client.post(f"{quest}/log", json=line)
    assert logged.status_code == 200, logged.text
