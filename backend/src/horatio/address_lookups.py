"""Looking an address up, to place it on a world map (#1520): a Haven's, or a
location's, from what its player or staff wrote (#1523).

The server asks OpenStreetMap's Nominatim (HORATIO_NOMINATIM_URL), never the browser,
and keeps to Nominatim's usage policy (https://operations.osmfoundation.org/policies/nominatim/):

- **at most one request a second**, across the whole app. The API runs as one
  process, so a lock in it is enough. A lookup waits its turn, up to
  `LONGEST_WAIT` seconds; past that it says the service is busy rather than queue
  without end. If Nominatim says it is overloaded, no one asks for a minute;
- **a User-Agent naming Horatio and its site**, never a person;
- **each address asked once**: what it said, found or not, is kept
  (`AddressLookup`), by the address with its spaces and case evened out. A lookup that
  failed is not kept, so it is asked again next time;
- only on a world map, so only while world maps are switched on (HORATIO_WORLD_MAPS).

The answer is always one the page can show: found, not found, failed, busy or not set
up, with words for the last four. The places found are OpenStreetMap's data, so
whatever shows them credits it (`CREDIT`).
"""

import hashlib
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

import httpx
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from horatio.config import get_settings
from horatio.db import waiting
from horatio.models import AddressLookup

# The longest address looked up.
LONGEST = 300
# Seconds between two requests to Nominatim, at the least.
SPACING = 1.0
# The longest a lookup waits for its turn before saying the service is busy.
LONGEST_WAIT = 10.0
# How long no one asks after Nominatim says it is overloaded.
HOLD_OFF = 60.0
CREDIT = "© OpenStreetMap contributors"

# Tests swap these for a fake Nominatim and a clock that does not wait.
transport: httpx.BaseTransport | None = None
sleep: Callable[[float], None] = time.sleep
clock: Callable[[], float] = time.monotonic

Result = Literal["found", "not_found", "failed", "busy", "unavailable"]

NOT_FOUND = "OpenStreetMap doesn't know this address. Check it, or place it by hand."
BUSY = "Many addresses are being looked up just now. Try again in a minute, or place it by hand."
UNAVAILABLE = "Addresses can't be looked up on this server. Place it by hand."
NOTHING = "There's no address to look up."


@dataclass(frozen=True)
class Lookup:
    result: Result
    latitude: float | None = None
    longitude: float | None = None
    # Nominatim's name for the place found.
    place: str | None = None
    # Why it wasn't found, for the page to show.
    message: str | None = None


class Failed(Exception):
    """Why Nominatim gave no answer, in words for the page."""


class Busy(Failed):
    """Nominatim says it is overloaded."""


def tidy(address: str) -> str:
    return " ".join(address.split())


def key(address: str) -> str:
    """What two ways of writing one address share: single spaces, lower case."""
    return tidy(address).casefold()


def available() -> bool:
    settings = get_settings()
    return settings.world_maps or settings.fake_addresses


def kept(db: Session, address: str) -> Lookup | None:
    """What was found of the address before, if it was looked up."""
    row = db.scalar(select(AddressLookup).where(AddressLookup.address_key == key(address)))
    if row is None:
        return None
    if not row.found:
        return Lookup("not_found", message=NOT_FOUND)
    return Lookup("found", row.latitude, row.longitude, row.place)


def look_up(db: Session, address: str) -> Lookup:
    """Where the address is. One not looked up before is asked of Nominatim in turn,
    which may take up to LONGEST_WAIT seconds, and then up to 10 for its answer: so neither
    holds a connection to the database, the session's transaction is committed first, and
    a request gives up its turn (horatio.db.waiting). What was found is added to the
    session, for the caller to commit, and to check again who asks."""
    address = tidy(address)[:LONGEST]
    if not address:
        return Lookup("not_found", message=NOTHING)
    if not available():
        return Lookup("unavailable", message=UNAVAILABLE)
    before = kept(db, address)
    if before is not None:
        return before
    db.commit()
    wait = _turn()
    if wait is None:
        return Lookup("busy", message=BUSY)
    if wait > 0:
        with waiting(db):
            sleep(wait)
    # Someone else may have asked for it while this waited.
    before = kept(db, address)
    if before is not None:
        return before
    db.commit()
    try:
        with waiting(db):
            found = ask(address)
    except Busy:
        return Lookup("busy", message=BUSY)
    except Failed as error:
        return Lookup("failed", message=str(error))
    latitude, longitude, place = found if found is not None else (None, None, None)
    db.execute(
        insert(AddressLookup)
        .values(
            address_key=key(address),
            address=address,
            found=found is not None,
            latitude=latitude,
            longitude=longitude,
            place=place,
        )
        .on_conflict_do_nothing(index_elements=["address_key"])
    )
    if found is None:
        return Lookup("not_found", message=NOT_FOUND)
    return Lookup("found", latitude, longitude, place)


# --- Nominatim's turn ---------------------------------------------------------------------

_lock = threading.Lock()
_next = 0.0


def _turn() -> float | None:
    """Take the next turn to ask Nominatim: how long to wait for it, or None if that
    is longer than LONGEST_WAIT."""
    global _next
    with _lock:
        now = clock()
        at = max(now, _next)
        if at - now > LONGEST_WAIT:
            return None
        _next = at + SPACING
        return at - now


def _hold_off() -> None:
    global _next
    with _lock:
        _next = max(_next, clock() + HOLD_OFF)


def user_agent() -> str:
    settings = get_settings()
    return f"Horatio ({settings.public_url.rstrip('/')}; {settings.source_url})"


def ask(address: str) -> tuple[float, float, str] | None:
    """Ask Nominatim where the address is: its latitude, longitude and name for it, or
    None if it found nothing."""
    settings = get_settings()
    url = settings.nominatim_url.rstrip("/") + "/search"
    try:
        with httpx.Client(
            transport=httpx.MockTransport(fake) if settings.fake_addresses else transport,
            timeout=httpx.Timeout(10, connect=5),
            headers={"User-Agent": user_agent()},
        ) as http:
            response = http.get(
                url,
                params={"q": address, "format": "jsonv2", "limit": "1", "accept-language": "en"},
            )
    except httpx.TimeoutException as error:
        raise Failed("The address lookup took too long to answer. Try again later.") from error
    except httpx.HTTPError as error:
        raise Failed("The address lookup couldn't be reached. Try again later.") from error
    if response.status_code in (429, 503):
        _hold_off()
        raise Busy(BUSY)
    if response.status_code != 200:
        raise Failed(f"The address lookup answered {response.status_code}. Try again later.")
    try:
        places = response.json()
        if not isinstance(places, list):
            raise ValueError(places)
        if not places:
            return None
        first = places[0]
        latitude, longitude = float(first["lat"]), float(first["lon"])
        place = str(first.get("display_name") or "")[:500]
    except (ValueError, KeyError, TypeError) as error:
        raise Failed("The address lookup's answer couldn't be read. Try again later.") from error
    if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
        raise Failed("The address lookup's answer couldn't be read. Try again later.")
    return latitude, longitude, place


# --- the e2e suite's stand-in ---------------------------------------------------------------


def fake(request: httpx.Request) -> httpx.Response:
    """Nominatim, as the e2e suite has it (Settings.fake_addresses): a made-up place in
    Toronto for any address, the same one each time, and nothing for an address with
    "Nowhere" in it. No request leaves the server."""
    address = request.url.params.get("q", "")
    if "nowhere" in address.casefold():
        return httpx.Response(200, json=[])
    digest = hashlib.sha256(address.casefold().encode()).digest()
    lat = 43.64 + digest[0] / 255 * 0.03
    lon = -79.40 + digest[1] / 255 * 0.04
    return httpx.Response(
        200, json=[{"lat": f"{lat:.6f}", "lon": f"{lon:.6f}", "display_name": address}]
    )
