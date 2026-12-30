"""Helpers for API tests: people signed in as each role."""

import re
import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio.auth import custodian_access
from horatio.auth.sessions import live
from horatio.models import Character, User
from horatio.models import Session as SignInSession
from horatio.models import Troupe as TroupeRecord

PASSWORD = "correct horse battery"


class Person:
    """Someone with an account, and an API client signed in as them."""

    def __init__(self, client: TestClient, email: str, data: dict[str, Any]) -> None:
        self.client = client
        self.email = email
        self.id: str = data["id"]
        self.handle: str = data["handle"]


def sign_up(
    client_for: Callable[[], TestClient],
    name: str,
    *,
    custodian: bool = False,
    session: Session | None = None,
    switched_on: bool = True,
) -> Person:
    """Someone signed up and signed in. A `custodian` has custodian access switched on
    for that sign-in (horatio.auth.custodian_access), as most tests of the custodian's
    work need, unless `switched_on` is False."""
    client = client_for()
    email = f"{name}@example.com"
    response = client.post(
        "/auth/signup", json={"email": email, "password": PASSWORD, "display_name": name}
    )
    assert response.status_code == 201, response.text
    if custodian:
        assert session is not None
        user = session.scalars(select(User).where(User.email == email)).one()
        user.is_custodian = True
        session.flush()
        if switched_on:
            switch_on(session, user)
    return Person(client, email, response.json())


def switch_on(session: Session, user: User, reason: str = "For the tests.") -> None:
    """Switch custodian access on for each sign-in the custodian has now, as giving
    their second step again would (horatio.api.custodian_access)."""
    for session_id in session.scalars(
        select(SignInSession.id).where(SignInSession.user_id == user.id, *live())
    ):
        custodian_access.switch_on(session, user, session_id, reason)
    session.flush()


class Troupe:
    """A troupe with one person in each role, plus a member player and a stranger."""

    def __init__(self, client_for: Callable[[], TestClient], session: Session) -> None:
        self.client_for = client_for
        self.session = session
        self.custodian = sign_up(client_for, "custodian", custodian=True, session=session)
        self.lead = sign_up(client_for, "lead")
        self.storyteller = sign_up(client_for, "storyteller")
        self.assistant = sign_up(client_for, "assistant")
        self.narrator = sign_up(client_for, "narrator")
        self.player = sign_up(client_for, "player")
        self.stranger = sign_up(client_for, "stranger")

        response = self.custodian.client.post(
            "/troupes", json={"name": "Lords of the Night", "lead_handle": self.lead.handle}
        )
        assert response.status_code == 201, response.text
        self.id: str = response.json()["id"]
        for person, role in (
            (self.storyteller, "storyteller"),
            (self.assistant, "assistant_storyteller"),
            (self.narrator, "narrator"),
        ):
            response = self.lead.client.put(
                f"/troupes/{self.id}/staff", json={"handle": person.handle, "role": role}
            )
            assert response.status_code == 200, response.text
        # Accepting a character needs its backstory approved by default; tests about
        # something else accept characters without one (test_api_backstories).
        backstory_optional(session, self.id)


def backstory_optional(session: Session, troupe_id: str) -> None:
    """Let the troupe accept characters without an approved backstory, unlogged."""
    session.get_one(TroupeRecord, uuid.UUID(troupe_id)).backstory_required = False
    session.flush()


def new_character(
    troupe: Troupe,
    player: Person,
    name: str = "Agnes",
    *,
    finished: bool = True,
    clan: str | None = None,
) -> str:
    """A new Vampire, of `clan` if given (chosen during creation, as it must be).
    `finished` skips placing creation picks, for tests about something else; tests
    about creation place them through the API."""
    response = player.client.post("/characters", json={"splat": "vampire", "name": name})
    assert response.status_code == 201, response.text
    character_id: str = response.json()["id"]
    if clan is not None:
        chosen = player.client.put(
            f"/characters/{character_id}/traits",
            json={"category": "clan", "name": clan, "rating": None},
        )
        assert chosen.status_code == 200, chosen.text
    if finished:
        finish(troupe, character_id)
    return character_id


def finish(troupe: Troupe, character_id: str) -> None:
    """Mark creation finished without placing picks, for tests about something else."""
    character = troupe.session.get_one(Character, uuid.UUID(character_id))
    character.creation_completed_at = datetime.now(UTC)
    troupe.session.flush()


# The detail a merit or flaw that turns on a particular is taken with (issue #1412),
# for tests that take one as a plain trait of its points.
NAMED = {
    "Code of Honor": "Never betray a guest",
    "Dark Secret": "She sold her sire",
    "Haunted": "Her drowned sister",
    "Hunted": "The Society of Leopold",
}


STARTING_TRAITS = {"Humanity", "Healthy", "Injured", "Incapacitated", "Willpower"}


def without_starting_traits(traits: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [t for t in traits if t["name"] not in STARTING_TRAITS]


ID = re.compile(r"\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b")


def without_ids(text: str) -> str:
    """A raw answer with each whole id in it as "<id>", to look in for something that is all
    digits, or letters a to f: a random id can hold "1911" by chance (#1761)."""
    return ID.sub("<id>", text)
