"""Looking an address up for a world map (#1520): the server asks OpenStreetMap's
Nominatim, within its usage policy (a request a second at most, a User-Agent naming
Horatio, each address asked once), and always answers with something the page can
show. Nominatim is stood in for: no test reaches it."""

from collections.abc import Callable
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import address_lookups
from horatio.config import get_settings
from tests.api_helpers import Troupe
from tests.test_api_character_search import member

PLACE = {
    "lat": "43.6425637",
    "lon": "-79.3870871",
    "display_name": "CN Tower, 290, Bremner Boulevard, Toronto, Ontario, Canada",
}


class Nominatim:
    """A stand-in for Nominatim: its answer to each address, and what it was asked."""

    def __init__(self) -> None:
        self.answers: dict[str, httpx.Response | Exception] = {}
        self.asked: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.asked.append(request)
        answer = self.answers.get(request.url.params["q"], httpx.Response(200, json=[]))
        if isinstance(answer, Exception):
            raise answer
        return answer


class Clock:
    """Time that passes only as the lookups wait."""

    def __init__(self) -> None:
        self.now = 1000.0
        self.waits: list[float] = []

    def __call__(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.waits.append(seconds)
        self.now += seconds


@pytest.fixture
def nominatim(monkeypatch: pytest.MonkeyPatch) -> Nominatim:
    fake = Nominatim()
    monkeypatch.setattr(get_settings(), "world_maps", True)
    monkeypatch.setattr(get_settings(), "public_url", "https://horatio.example.org")
    monkeypatch.setattr(address_lookups, "transport", httpx.MockTransport(fake))
    return fake


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    found = Clock()
    monkeypatch.setattr(address_lookups, "clock", found)
    monkeypatch.setattr(address_lookups, "sleep", found.sleep)
    monkeypatch.setattr(address_lookups, "_next", 0.0)
    return found


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    found = Troupe(client_for, session)
    member(found, found.player, "Agnes", "Brujah")
    return found


def look_up(troupe: Troupe, address: str, who: str = "player") -> Any:
    response = getattr(troupe, who).client.post(
        f"/troupes/{troupe.id}/address-lookups", json={"address": address}
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_an_address_is_found_and_never_asked_twice(
    troupe: Troupe, nominatim: Nominatim, clock: Clock
) -> None:
    nominatim.answers["290 Bremner Blvd, Toronto"] = httpx.Response(200, json=[PLACE])

    found = look_up(troupe, "  290 Bremner Blvd,   Toronto ")
    assert found == {
        "result": "found",
        "latitude": 43.6425637,
        "longitude": -79.3870871,
        "place": PLACE["display_name"],
        "message": None,
        "credit": "© OpenStreetMap contributors",
    }
    # Written another way, by someone else: what was kept.
    again = look_up(troupe, "290 BREMNER BLVD, toronto", who="storyteller")
    assert again == found
    assert len(nominatim.asked) == 1

    asked = nominatim.asked[0]
    assert str(asked.url).startswith("https://nominatim.openstreetmap.org/search?")
    assert dict(asked.url.params) == {
        "q": "290 Bremner Blvd, Toronto",
        "format": "jsonv2",
        "limit": "1",
        "accept-language": "en",
    }
    # Horatio and its site, never a person's name or email.
    agent = asked.headers["User-Agent"]
    assert agent.startswith("Horatio (https://horatio.example.org; ")
    assert "@" not in agent and "email" not in str(asked.url)


def test_not_found_is_an_answer_and_is_kept_too(
    troupe: Troupe, nominatim: Nominatim, clock: Clock
) -> None:
    missing = look_up(troupe, "1 Nowhere Lane, Atlantis")
    assert missing["result"] == "not_found"
    assert missing["latitude"] is None
    assert "place it by hand" in missing["message"]
    assert look_up(troupe, "1 nowhere lane, atlantis")["result"] == "not_found"
    assert len(nominatim.asked) == 1


@pytest.mark.parametrize(
    ("answer", "says"),
    [
        (httpx.Response(500), "The address lookup answered 500. Try again later."),
        (httpx.Response(200, text="<html>"), "The address lookup's answer couldn't be read."),
        (httpx.Response(200, json=[{"lat": "north"}]), "The address lookup's answer couldn't"),
        (httpx.ConnectError("refused"), "The address lookup couldn't be reached."),
        (httpx.ReadTimeout("slow"), "The address lookup took too long to answer."),
    ],
)
def test_a_failure_says_so_and_is_asked_again_next_time(
    troupe: Troupe,
    nominatim: Nominatim,
    clock: Clock,
    answer: httpx.Response | Exception,
    says: str,
) -> None:
    nominatim.answers["Casa Loma, Toronto"] = answer
    failed = look_up(troupe, "Casa Loma, Toronto")
    assert failed["result"] == "failed"
    assert failed["message"].startswith(says)

    nominatim.answers["Casa Loma, Toronto"] = httpx.Response(200, json=[PLACE])
    assert look_up(troupe, "Casa Loma, Toronto")["result"] == "found"
    assert len(nominatim.asked) == 2


def test_at_most_one_request_a_second(troupe: Troupe, nominatim: Nominatim, clock: Clock) -> None:
    for address in ("1 Front St", "2 Front St", "3 Front St"):
        look_up(troupe, address)
    # The first straight away, each other a second after the one before.
    assert clock.waits == [0.0, 1.0, 1.0]
    # One kept already doesn't wait at all.
    look_up(troupe, "1 Front St")
    assert clock.waits == [0.0, 1.0, 1.0]
    assert len(nominatim.asked) == 3


def test_a_long_queue_is_busy_rather_than_waiting_without_end(
    troupe: Troupe, nominatim: Nominatim, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Eleven lookups ahead of this one: more than ten seconds to wait.
    monkeypatch.setattr(address_lookups, "_next", clock.now + 11)
    busy = look_up(troupe, "4 Front St")
    assert busy["result"] == "busy"
    assert "Try again in a minute" in busy["message"]
    assert nominatim.asked == []


def test_when_nominatim_is_overloaded_no_one_asks_for_a_minute(
    troupe: Troupe, nominatim: Nominatim, clock: Clock
) -> None:
    nominatim.answers["5 Front St"] = httpx.Response(429)
    assert look_up(troupe, "5 Front St")["result"] == "busy"
    assert look_up(troupe, "6 Front St")["result"] == "busy"
    assert len(nominatim.asked) == 1

    clock.now += 61
    assert look_up(troupe, "6 Front St")["result"] == "not_found"
    assert len(nominatim.asked) == 2


def test_off_unless_world_maps_are_on(troupe: Troupe, clock: Clock) -> None:
    # conftest's stand-in fails the test if Nominatim is asked.
    off = look_up(troupe, "290 Bremner Blvd, Toronto")
    assert off["result"] == "unavailable"
    assert off["message"] == "Addresses can't be looked up on this server. Place it by hand."


def test_for_the_troupes_staff_and_players_only(
    troupe: Troupe, nominatim: Nominatim, clock: Clock
) -> None:
    for who in ("lead", "assistant", "narrator", "player"):
        assert look_up(troupe, "7 Front St", who=who)["result"] == "not_found"
    refused = troupe.stranger.client.post(
        f"/troupes/{troupe.id}/address-lookups", json={"address": "7 Front St"}
    )
    assert refused.status_code == 403
    for blank in ("", "x" * 301):
        too = troupe.player.client.post(
            f"/troupes/{troupe.id}/address-lookups", json={"address": blank}
        )
        assert too.status_code == 422
    assert look_up(troupe, "   ")["result"] == "not_found"
