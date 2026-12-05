"""The custodian's upkeep (#1320): custodian access guards only what could give the
custodian an edge as a player. The rest of their work, people's accounts, the blog,
backups, troupe admin and reading a troupe's settings, works with it off, and doing
it neither switches it on, keeps it on, nor tells any lead."""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from horatio.auth.custodian_access import HEADER
from horatio.models import CustodianAccess, Notification, User
from horatio.models import Troupe as TroupeRow
from horatio.permissions import SWITCH_ON
from tests.api_helpers import PASSWORD, Person, Troupe, new_character, sign_up
from tests.test_api_backups import kept  # noqa: F401  # a fixture

ONLY = "Only the custodian can do that."


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def at_home(troupe: Troupe, person: Person, name: str) -> str:
    """A character of `person`'s, at home in the troupe."""
    character_id = new_character(troupe, person, name)
    asked = person.client.post(
        f"/characters/{character_id}/home-troupe", json={"troupe_id": troupe.id}
    ).json()
    approved = troupe.lead.client.post(f"/approvals/{asked['id']}/approve", json={})
    assert approved.status_code == 200, approved.text
    return character_id


@pytest.fixture
def keeper(troupe: Troupe, client_for: Callable[[], TestClient], session: Session) -> Person:
    """A second custodian, who plays in the troupe, with custodian access off."""
    keeper = sign_up(client_for, "keeper", custodian=True, session=session, switched_on=False)
    at_home(troupe, keeper, "Mina")
    return keeper


@pytest.fixture
def agnes(troupe: Troupe) -> str:
    """Another player's character, at home in the troupe."""
    return at_home(troupe, troupe.player, "Agnes")


def accesses(session: Session, person: Person) -> int:
    return (
        session.scalar(
            select(func.count())
            .select_from(CustodianAccess)
            .where(CustodianAccess.custodian_id == uuid.UUID(person.id))
        )
        or 0
    )


def leads_notices(session: Session, troupe: Troupe) -> int:
    return (
        session.scalar(
            select(func.count())
            .select_from(Notification)
            .where(
                Notification.user_id == uuid.UUID(troupe.lead.id),
                Notification.kind == "troupe.custodian_access",
            )
        )
        or 0
    )


def let_through(response: Response, *, status: int = 200) -> None:
    assert response.status_code == status, response.text
    assert HEADER not in response.headers


def refused(response: Response, status: int = 403) -> None:
    """Refused for want of custodian access, with the app's offer to switch it on."""
    assert response.status_code == status, response.text
    assert response.headers[HEADER] == "needed"


def upkeep(troupe: Troupe, keeper: Person) -> None:
    """One route of each kind of upkeep, as `keeper` with custodian access off."""
    c = keeper.client
    stranger = troupe.stranger
    # Troupe admin.
    let_through(
        c.post("/troupes", json={"name": "Kings of Ash", "lead_handle": stranger.handle}),
        status=201,
    )
    let_through(c.get("/troupe-requests"))
    let_through(c.get("/troupes/archived"))
    # Tools.
    let_through(c.get("/tools/dark-pack"))
    # Site email, and the mail and Discord service settings.
    let_through(c.get("/site/email-design"))
    let_through(c.get("/site/mail"))
    let_through(c.get("/site/discord"))
    # The blog, its tags and its authors.
    let_through(c.get("/blog/queue"))
    assert c.get("/blog/writer").json()["can_write"] is True
    let_through(c.get("/blog/tags/kept"))
    let_through(c.post("/blog/tags", json={"name": "Chronicles"}))
    cleared = c.post("/blog/authors/nobody/clear", json={"bio": True})
    assert cleared.json()["detail"] == "No such author."
    # Clan logos, the loading animation, Getting ready and the system page.
    let_through(c.get("/clan-logos"))
    let_through(
        c.put("/appearance/loading-animation", json={"loading_animation": {"default": "candle"}})
    )
    let_through(c.get("/site/getting-ready"))
    let_through(c.get("/system"))
    # Backups.
    let_through(c.post("/backups"), status=201)
    let_through(c.get("/backups"))
    # Account security.
    let_through(c.get("/players", params={"q": "stranger"}))
    let_through(c.get("/handles", params={"q": "str"}))
    assert c.get(f"/players/{stranger.id}").json()["email"] == stranger.email
    let_through(c.post(f"/players/{stranger.id}/password-reset", json={}), status=201)
    let_through(c.get("/password-resets"))
    let_through(c.get("/suspensions"))
    let_through(c.post(f"/players/{stranger.id}/suspension", json={"reason": "Spam"}), status=201)
    let_through(c.get("/email-changes"))
    let_through(
        c.get("/accounts/merge", params={"keep": stranger.handle, "merge": troupe.player.handle})
    )
    let_through(c.get("/throttled"))
    no_second_step = c.post(f"/two-step/reset/{stranger.id}", json={"reason": "Lost it"})
    assert no_second_step.status_code == 409, no_second_step.text


def test_upkeep_needs_no_custodian_access_and_tells_no_one(
    troupe: Troupe,
    keeper: Person,
    session: Session,
    kept: Path,  # noqa: F811
) -> None:
    upkeep(troupe, keeper)
    # It started no custodian access, and no lead of the troupe they play in was told.
    assert accesses(session, keeper) == 0
    assert keeper.client.get("/custodian-access").json()["on"] is False
    assert leads_notices(session, troupe) == 0
    # Anyone else is refused as ever, with nothing to switch on.
    for response in (
        troupe.lead.client.get("/backups"),
        troupe.assistant.client.get("/blog/tags/kept"),
        troupe.player.client.get("/players"),
    ):
        assert response.status_code == 403
        assert response.json()["detail"] == ONLY
        assert HEADER not in response.headers


def test_upkeep_with_access_on_is_no_use_of_it(
    troupe: Troupe,
    keeper: Person,
    session: Session,
    kept: Path,  # noqa: F811
) -> None:
    on = keeper.client.post("/custodian-access", json={"reason": "A look", "password": PASSWORD})
    assert on.status_code == 201, on.text
    access = session.scalars(
        select(CustodianAccess).where(CustodianAccess.custodian_id == uuid.UUID(keeper.id))
    ).one()
    before = datetime.now(UTC) - timedelta(minutes=50)
    session.execute(
        update(CustodianAccess).where(CustodianAccess.id == access.id).values(last_used_at=before)
    )
    for path in ("/backups", "/blog/tags/kept", "/password-resets", f"/troupes/{troupe.id}/costs"):
        let_through(keeper.client.get(path))
    session.refresh(access)
    assert access.last_used_at == before
    assert leads_notices(session, troupe) == 0


def test_the_custodian_reads_a_troupes_settings_and_saving_needs_access(
    troupe: Troupe, keeper: Person, session: Session
) -> None:
    c = keeper.client
    for part in (
        "costs",
        "creation",
        "checks",
        "allowances",
        "clan-weaknesses",
        "house-traits",
        "house-checks",
        "keywords",
        "languages",
        "book-traits",
        "setup",
        "getting-ready",
        "house-rules",
        "game-xp",
    ):
        let_through(c.get(f"/troupes/{troupe.id}/{part}"))
    # A player of the troupe reads its ruleset, not its staff's settings.
    assert troupe.player.client.get(f"/troupes/{troupe.id}/costs").status_code == 403
    assert troupe.player.client.get(f"/troupes/{troupe.id}/house-rules").status_code == 200
    # Saving a change asks for custodian access.
    xp = c.get(f"/troupes/{troupe.id}/game-xp").json()
    refused(c.put(f"/troupes/{troupe.id}/game-xp", json=xp))
    refused(c.patch(f"/troupes/{troupe.id}", json={"session_xp": 2}))
    assert accesses(session, keeper) == 0
    assert leads_notices(session, troupe) == 0


def test_what_could_help_a_player_still_needs_custodian_access(
    troupe: Troupe, keeper: Person, agnes: str, session: Session
) -> None:
    c = keeper.client
    npc = troupe.storyteller.client.post(f"/troupes/{troupe.id}/npcs", json={"name": "Marta"})
    assert npc.status_code == 201, npc.text
    refused(c.post(f"/players/{troupe.player.id}/view-as", json={"reason": "Help"}))
    audit = c.get("/audit")
    refused(audit)
    assert audit.json()["detail"] == SWITCH_ON
    refused(c.get("/audit/settings"))
    refused(c.put(f"/troupes/{troupe.id}/lead", json={"handle": troupe.stranger.handle}))
    refused(c.get(f"/characters/{agnes}/move", params={"handle": troupe.stranger.handle}))
    refused(c.get(f"/characters/{agnes}"), 404)
    refused(c.get(f"/characters/{npc.json()['id']}"), 404)
    refused(c.get("/yorick-imports"))
    refused(c.get(f"/tools/npc-picks/{troupe.id}"))
    # A player's characters, and those they deleted, are in-game.
    profile = c.get(f"/players/{troupe.player.id}").json()
    assert profile["characters"] == []
    assert profile["deleted_characters"] == []
    assert accesses(session, keeper) == 0


def test_an_archived_troupe_is_settled_or_reopened_but_its_contents_need_access(
    troupe: Troupe, keeper: Person, agnes: str, session: Session
) -> None:
    # Archived before archiving settled its characters.
    session.get_one(TroupeRow, uuid.UUID(troupe.id)).archived_at = datetime.now(UTC)
    session.flush()
    c = keeper.client
    [listed] = c.get("/troupes/archived").json()
    assert listed["name"] == "Lords of the Night"
    assert listed["unsettled"] is True
    # The characters it had are its contents.
    assert listed["characters"] == []
    refused(c.get(f"/troupes/{troupe.id}/costs"))
    refused(c.get(f"/troupes/{troupe.id}/log"))
    on = c.post("/custodian-access", json={"reason": "A look", "password": PASSWORD})
    assert on.status_code == 201, on.text
    [listed] = c.get("/troupes/archived").json()
    assert {ch["name"] for ch in listed["characters"]} == {"Agnes", "Mina"}
    assert c.post("/custodian-access/stop").status_code == 204

    let_through(c.post(f"/troupes/{troupe.id}/settle", json={"reason": "Tidying up"}))
    let_through(c.post(f"/troupes/{troupe.id}/reopen", json={"reason": "Back again"}))
    assert accesses(session, keeper) == 1
    assert leads_notices(session, troupe) == 0


def test_whoever_the_custodian_views_as_has_no_upkeep_powers(
    troupe: Troupe, session: Session
) -> None:
    custodian = troupe.custodian.client
    started = custodian.post(f"/players/{troupe.player.id}/view-as", json={"reason": "Help"})
    assert started.status_code == 201, started.text
    seen = custodian.get("/players", params={"q": "stranger"})
    assert seen.status_code == 403
    assert seen.json()["detail"] == ONLY
    # Not even were they made a custodian while it lasts.
    session.get_one(User, uuid.UUID(troupe.player.id)).is_custodian = True
    session.flush()
    assert custodian.get("/players", params={"q": "stranger"}).status_code == 403
    assert custodian.get("/blog/queue").status_code == 403
