"""Light mode (#1340): the sun rises on whoever chose it, and the log says so, once a
minute at most."""

from collections.abc import Callable
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from horatio import audit
from horatio.auth import attempts
from horatio.config import get_settings
from horatio.models import AuditEvent, AuthAttempt, User
from tests.api_helpers import sign_up


def met_the_sun(session: Session) -> list[AuditEvent]:
    return list(
        session.scalars(select(AuditEvent).where(AuditEvent.action == "account.met_the_sun"))
    )


def test_meeting_the_sun_is_logged_at_info_in_their_name(
    client_for: Callable[[], TestClient], session: Session
) -> None:
    custodian = sign_up(client_for, "keeper", custodian=True, session=session)
    person = sign_up(client_for, "Sundown")
    response = person.client.post("/preferences/sunrise")
    assert response.status_code == 204, response.text

    [event] = met_the_sun(session)
    assert event.level == "info" == audit.level("account.met_the_sun")
    assert str(event.actor_id) == person.id
    assert event.data["member"] == "Sundown"

    # As the custodian's search reads it, with info and up.
    found = custodian.client.get(
        "/audit", params={"person": person.handle, "level": "info", "q": "light mode"}
    )
    assert found.status_code == 200, found.text
    assert [e["message"] for e in found.json()["entries"]] == [
        "Sundown tried light mode and met the sun."
    ]


def test_with_no_display_name_it_is_their_handle(
    client_for: Callable[[], TestClient], session: Session
) -> None:
    person = sign_up(client_for, "nameless")
    user = session.scalars(select(User).where(User.email == person.email)).one()
    user.display_name = " "
    session.flush()
    assert person.client.post("/preferences/sunrise").status_code == 204
    [event] = met_the_sun(session)
    assert event.data["member"] == f"@{person.handle}"


def test_meeting_the_sun_needs_a_sign_in(
    client_for: Callable[[], TestClient], session: Session
) -> None:
    assert client_for().post("/preferences/sunrise").status_code == 401
    person = sign_up(client_for, "dusk")
    assert person.client.post("/auth/logout").status_code == 204
    assert person.client.post("/preferences/sunrise").status_code == 401
    assert met_the_sun(session) == []


def test_meeting_the_sun_is_logged_once_a_minute(
    client_for: Callable[[], TestClient], session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "auth_limits", True)
    person = sign_up(client_for, "daybreak")
    other = sign_up(client_for, "nightfall")
    assert person.client.post("/preferences/sunrise").status_code == 204
    again = person.client.post("/preferences/sunrise")
    assert again.status_code == 429
    assert again.json()["detail"] == "The sun rose on you a moment ago."
    assert len(met_the_sun(session)) == 1

    # Someone else isn't held back by it.
    assert other.client.post("/preferences/sunrise").status_code == 204
    assert len(met_the_sun(session)) == 2

    # A minute on, it is logged again.
    session.execute(
        update(AuthAttempt)
        .where(AuthAttempt.action == attempts.SUNRISE)
        .values(created_at=AuthAttempt.created_at - timedelta(minutes=1, seconds=1))
    )
    assert person.client.post("/preferences/sunrise").status_code == 204
    assert len(met_the_sun(session)) == 3

    # Nothing for the custodian to unblock.
    assert attempts.throttled(session) == []
