"""Who changes a player's character's sheet besides its player (#1677): the running staff
of the troupe it is being built for, until it asks to join, and the custodian with
custodian access on. The sheet and nothing else, by the same rules as the player, who
is told."""

import uuid
from collections.abc import Callable
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from horatio.auth.custodian_access import HEADER
from horatio.models import AuditEvent, Character, Notification, User
from horatio.sheet_edits import changed_lately
from tests.api_helpers import Person, Troupe, finish, new_character, sign_up
from tests.test_api_builds import building, choose_clan

pytestmark = pytest.mark.usefixtures("without_bank")


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture
def custodian_off(client_for: Callable[[], TestClient], session: Session) -> Person:
    """The custodian without custodian access."""
    return sign_up(client_for, "upkeep", custodian=True, session=session, switched_on=False)


def set_trait(
    person: Person, character_id: str, name: str = "Athletics", rating: int = 1, **more: Any
) -> Any:
    body = {"category": "skills", "name": name, "rating": rating} | more
    return person.client.put(f"/characters/{character_id}/traits", json=body)


def picks(person: Person, character_id: str, chosen: dict[str, int], **more: Any) -> Any:
    body = {"picks": [{"name": n, "rating": r} for n, r in chosen.items()]} | more
    return person.client.put(f"/characters/{character_id}/creation/categories/skills", json=body)


def ask_to_join(troupe: Troupe, character_id: str, troupe_id: str | None = None) -> str:
    asked = troupe.player.client.post(
        f"/characters/{character_id}/home-troupe", json={"troupe_id": troupe_id or troupe.id}
    )
    assert asked.status_code in (200, 201), asked.text
    return asked.json()["id"]


def accept(troupe: Troupe, character_id: str) -> None:
    approval = ask_to_join(troupe, character_id)
    done = troupe.lead.client.post(f"/approvals/{approval}/approve", json={})
    assert done.status_code < 300, done.text


def another_troupe(troupe: Troupe, lead: Person) -> str:
    made = troupe.custodian.client.post(
        "/troupes", json={"name": "Court of Thorns", "lead_handle": lead.handle}
    )
    assert made.status_code == 201, made.text
    return made.json()["id"]


def told(session: Session, person: Person) -> list[Notification]:
    user = session.scalars(select(User).where(User.email == person.email)).one()
    return list(
        session.scalars(
            select(Notification).where(
                Notification.user_id == user.id, Notification.kind == "sheet.changed"
            )
        )
    )


# --- the staff of the troupe it is built for -----------------------------------------------


@pytest.mark.parametrize("role", ["lead", "storyteller", "assistant"])
def test_running_staff_change_the_sheet_of_a_character_built_for_them(
    troupe: Troupe, role: str
) -> None:
    agnes = building(troupe, "Agnes")
    staff: Person = getattr(troupe, role)

    assert picks(staff, agnes, {"Athletics": 4}).status_code == 200

    page = staff.client.get(f"/characters/{agnes}").json()
    assert (page["sheet_access"], page["sheet_only"]) == ("build", True)
    seen = troupe.player.client.get(f"/characters/{agnes}/sheet").json()
    assert ("Athletics", 4) in {(t["name"], t["rating"]) for t in seen["traits"]}


def test_narrators_other_troupes_staff_and_strangers_neither_see_nor_change_it(
    troupe: Troupe,
) -> None:
    agnes = building(troupe, "Agnes")
    another_troupe(troupe, troupe.stranger)

    for person in (troupe.narrator, troupe.stranger):
        assert person.client.get(f"/characters/{agnes}").status_code == 404
        assert person.client.get(f"/characters/{agnes}/sheet").status_code == 404
        assert picks(person, agnes, {"Athletics": 4}).status_code == 404
        assert set_trait(person, agnes).status_code == 404


def test_staff_reach_everything_the_editor_reads_and_nothing_else(troupe: Troupe) -> None:
    agnes = building(troupe, "Agnes")
    choose_clan(troupe, agnes, "Brujah")
    get = troupe.storyteller.client.get

    for path in (
        "",
        "/sheet",
        "/creation",
        "/specializations",
        "/power-choices",
        "/domitor",
        "/teacher-rules",
        "/teachers?category=skills&name=Athletics",
        "/retainers",
        "/unavailable?category=merits",
        "/refusals?category=merits",
        "/making-room?category=merits&name=Ambidextrous",
        "/free-choices?category=merits&name=Ambidextrous",
    ):
        response = get(f"/characters/{agnes}{path}")
        assert response.status_code == 200, f"{path}: {response.text}"
    for path in ("/log", "/xp", "/backstory", "/play", "/equipment", "/status", "/troupes"):
        assert get(f"/characters/{agnes}{path}").status_code == 404, path


def test_staff_pay_what_the_player_would_and_are_held_to_the_same_rules(troupe: Troupe) -> None:
    agnes = building(troupe, "Agnes")
    finish(troupe, agnes)

    assert set_trait(troupe.storyteller, agnes, rating=11).status_code == 422
    quoted = troupe.storyteller.client.post(
        f"/characters/{agnes}/quote",
        json={"category": "skills", "name": "Security", "rating": 1},
    ).json()
    bought = set_trait(troupe.storyteller, agnes, "Security")
    assert bought.status_code == 200, bought.text
    assert bought.json()["cost"] == quoted["cost"] > 0


OWN = [
    ("PATCH", "", {"name": "Agatha"}),
    ("PUT", "/pronouns", {"pronouns": "she/her"}),
    ("PUT", "/building-troupe", {"troupe_id": None}),
    ("POST", "/retire", {"reason": "off_field", "listed": False}),
    ("DELETE", "", None),
    ("POST", "/creation/complete", None),
    ("POST", "/xp/self-entered", {"amount": 5, "reason": "Convention"}),
    ("PUT", "/xp-plan", {"lines": []}),
    ("POST", "/troupes", {"troupe_id": "{troupe}"}),
    ("POST", "/home-troupe", {"troupe_id": "{troupe}"}),
    ("DELETE", "/home-troupe", None),
]


@pytest.mark.parametrize(("method", "path", "body"), OWN)
def test_what_is_the_players_own_stays_theirs(
    troupe: Troupe, method: str, path: str, body: dict[str, Any] | None
) -> None:
    agnes = building(troupe, "Agnes")
    finish(troupe, agnes)
    sent = {k: troupe.id if v == "{troupe}" else v for k, v in body.items()} if body else None

    refused = troupe.storyteller.client.request(method, f"/characters/{agnes}{path}", json=sent)
    assert refused.status_code in (403, 404), refused.text
    # Renaming is the custodian's too, and was before.
    if path:
        refused = troupe.custodian.client.request(method, f"/characters/{agnes}{path}", json=sent)
        assert refused.status_code == 403, refused.text


def test_staff_stop_once_it_asks_to_join_is_accepted_or_is_built_for_another(
    troupe: Troupe,
) -> None:
    agnes = building(troupe, "Agnes")
    finish(troupe, agnes)
    ask_to_join(troupe, agnes)
    # They see it in the queue, but no longer change it.
    assert set_trait(troupe.storyteller, agnes).status_code == 403
    # Locked for the custodian as it is for the player.
    assert set_trait(troupe.custodian, agnes, "Security").status_code == 409

    # Withdrawn, it is theirs to help with again.
    assert troupe.player.client.delete(f"/characters/{agnes}/home-troupe").status_code < 300
    assert set_trait(troupe.storyteller, agnes, "Security").status_code == 200

    accept(troupe, agnes)
    assert set_trait(troupe.storyteller, agnes, "Stealth").status_code == 403

    moved = building(troupe, "Moved")
    thorns = another_troupe(troupe, troupe.stranger)
    changed = troupe.player.client.put(
        f"/characters/{moved}/building-troupe", json={"troupe_id": thorns}
    )
    assert changed.status_code == 200, changed.text
    assert picks(troupe.storyteller, moved, {"Athletics": 4}).status_code == 404
    assert picks(troupe.stranger, moved, {"Athletics": 4}).status_code == 200


def test_staff_stop_when_it_is_retired_or_their_troupe_archived(troupe: Troupe) -> None:
    agnes, other = building(troupe, "Agnes"), building(troupe, "Other")
    finish(troupe, agnes)
    retired = troupe.player.client.post(
        f"/characters/{agnes}/retire", json={"reason": "off_field", "listed": False}
    )
    assert retired.status_code < 300, retired.text
    assert set_trait(troupe.storyteller, agnes).status_code == 404
    assert set_trait(troupe.custodian, agnes).status_code == 409

    archived = troupe.lead.client.post(f"/troupes/{troupe.id}/archive", json={"reason": "Done"})
    assert archived.status_code < 300, archived.text
    assert picks(troupe.lead, other, {"Athletics": 4}).status_code == 404


# --- the custodian -------------------------------------------------------------------------


def test_the_custodian_changes_any_players_sheet(
    troupe: Troupe, custodian_off: Person, session: Session
) -> None:
    alone = new_character(troupe, troupe.player, "Alone")
    page = troupe.custodian.client.get(f"/characters/{alone}").json()
    assert (page["sheet_access"], page["sheet_only"]) == ("custodian", False)
    assert set_trait(troupe.custodian, alone, "Security").status_code == 200

    accept(troupe, alone)
    assert set_trait(troupe.custodian, alone, "Stealth").status_code == 200
    assert len(told(session, troupe.player)) == 1

    # Off, the refusal offers to switch it on.
    refused = set_trait(custodian_off, alone, "Survival")
    assert refused.status_code == 404
    assert refused.headers[HEADER] == "needed"


def test_what_the_custodian_changes_waits_on_the_home_troupe_as_the_players_would(
    troupe: Troupe,
) -> None:
    agnes = new_character(troupe, troupe.player, "Agnes")
    accept(troupe, agnes)

    # Out of clan, and a request for the home troupe whoever asks it.
    asked = troupe.custodian.client.put(
        f"/characters/{agnes}/traits",
        json={"category": "disciplines", "name": "Dominate", "rating": 1, "note": "Taught"},
    )
    assert asked.status_code == 200, asked.text
    waiting = troupe.player.client.get(f"/characters/{agnes}/sheet").json()["pending_approvals"]
    assert len(waiting) == 1


def uses(session: Session, person: Person) -> list[AuditEvent]:
    return list(
        session.scalars(
            select(AuditEvent).where(
                AuditEvent.actor_id == uuid.UUID(person.id),
                AuditEvent.action == "troupe.custodian_access_used",
            )
        )
    )


def test_the_lead_is_told_when_the_custodian_who_plays_there_changes_a_build(
    troupe: Troupe, session: Session
) -> None:
    accept(troupe, new_character(troupe, troupe.player, "Agnes"))
    mina = new_character(troupe, troupe.custodian, "Mina")
    joined = troupe.custodian.client.post(
        f"/characters/{mina}/home-troupe", json={"troupe_id": troupe.id}
    )
    done = troupe.lead.client.post(f"/approvals/{joined.json()['id']}/approve", json={})
    assert done.status_code < 300, done.text
    before = len(uses(session, troupe.custodian))

    built = building(troupe, "Beatrice")
    assert picks(troupe.custodian, built, {"Athletics": 4}).status_code == 200
    assert len(uses(session, troupe.custodian)) == before + 1


def test_a_custodian_on_the_troupes_staff_changes_a_build_as_staff(
    troupe: Troupe, custodian_off: Person
) -> None:
    given = troupe.lead.client.put(
        f"/troupes/{troupe.id}/staff",
        json={"handle": custodian_off.handle, "role": "storyteller"},
    )
    assert given.status_code == 200, given.text
    agnes = building(troupe, "Agnes")

    # Without custodian access: their own role lets them.
    assert custodian_off.client.get(f"/characters/{agnes}").json()["sheet_access"] == "build"
    assert picks(custodian_off, agnes, {"Athletics": 4}).status_code == 200


# --- telling the player --------------------------------------------------------------------


def test_the_player_is_told_once_of_a_run_of_changes(troupe: Troupe, session: Session) -> None:
    agnes = building(troupe, "Agnes")
    picks(troupe.player, agnes, {"Athletics": 4})
    assert told(session, troupe.player) == []

    picks(troupe.storyteller, agnes, {"Athletics": 3})
    picks(troupe.storyteller, agnes, {"Athletics": 2})
    [notice] = told(session, troupe.player)
    assert notice.summary == f"storyteller (@{troupe.storyteller.handle}) changed Agnes's sheet."
    assert notice.link == f"/characters/{agnes}"

    # Someone else's changes are told apart, and so is another character's.
    picks(troupe.lead, agnes, {"Athletics": 1})
    picks(troupe.storyteller, building(troupe, "Beatrice"), {"Athletics": 1})
    assert len(told(session, troupe.player)) == 3


def test_a_refused_change_and_a_tried_cart_tell_no_one(troupe: Troupe, session: Session) -> None:
    agnes = building(troupe, "Agnes")
    finish(troupe, agnes)
    line = {
        "kind": "set",
        "category": "skills",
        "name": "Security",
        "rating": 1,
        "from_rating": 0,
    }
    tried = troupe.storyteller.client.post(
        f"/characters/{agnes}/cart", json={"changes": [line], "dry_run": True}
    )
    assert tried.status_code == 200, tried.text
    assert set_trait(troupe.storyteller, agnes, rating=11).status_code == 422
    assert told(session, troupe.player) == []

    kept = troupe.storyteller.client.post(f"/characters/{agnes}/cart", json={"changes": [line]})
    assert kept.status_code == 200, kept.text
    assert len(told(session, troupe.player)) == 1


def test_with_the_bell_off_a_run_of_changes_is_told_from_the_log(
    troupe: Troupe, session: Session
) -> None:
    """No notice is kept for them to be found by, so a push or Discord message would come
    for each change."""
    agnes = building(troupe, "Agnes")
    picks(troupe.storyteller, agnes, {"Athletics": 4})
    character = session.get_one(Character, uuid.UUID(agnes))
    staff = session.scalars(select(User).where(User.email == troupe.storyteller.email)).one()
    assert not changed_lately(session, staff, character)

    # As if a few minutes had passed: the test's own transaction is one moment.
    session.execute(
        update(AuditEvent)
        .where(AuditEvent.character_id == character.id, AuditEvent.actor_id == staff.id)
        .values(created_at=func.now() - timedelta(minutes=5))
    )
    assert changed_lately(session, staff, character)


def test_the_log_names_who_made_the_change(troupe: Troupe, session: Session) -> None:
    agnes = building(troupe, "Agnes")
    picks(troupe.storyteller, agnes, {"Athletics": 4})
    staff = session.scalars(select(User).where(User.email == troupe.storyteller.email)).one()
    actors = session.scalars(
        select(AuditEvent.actor_id).where(
            AuditEvent.character_id == uuid.UUID(agnes),
            AuditEvent.action == "creation.set_category",
        )
    ).all()
    assert list(actors) == [staff.id]
    character = session.get_one(Character, uuid.UUID(agnes))
    assert character.player_id != staff.id


# --- two at once ---------------------------------------------------------------------------


def test_a_step_someone_else_changed_meanwhile_is_not_replaced(troupe: Troupe) -> None:
    agnes = building(troupe, "Agnes")
    was: list[dict[str, Any]] = []
    assert picks(troupe.player, agnes, {"Athletics": 4}, was=was).status_code == 200

    # The storyteller's page was opened before that.
    stale = picks(troupe.storyteller, agnes, {"Security": 4}, was=was)
    assert stale.status_code == 412, stale.text
    assert "Someone else has just changed Agnes's skills" in stale.json()["detail"]

    now = [{"name": "Athletics", "rating": 4}]
    kept = picks(troupe.storyteller, agnes, {"Athletics": 4, "Security": 3}, was=now)
    assert kept.status_code == 200, kept.text
