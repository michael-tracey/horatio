#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "requests>=2.31",
#     "rich>=13",
#     "python-dotenv>=1.0",
#     "google-auth>=2.20",
#     "google-auth-oauthlib>=1.2",
#     "openpyxl>=3.1",
# ]
# ///
"""Import a troupe's locations into Horatio from its spreadsheet (#1550).

    uv run tools/import_locations.py "https://docs.google.com/spreadsheets/d/<id>/edit"
    uv run tools/import_locations.py <the sheet's ID> --dry-run    # do everything but write
    uv run tools/import_locations.py --file locations.xlsx         # a downloaded copy
    uv run tools/import_locations.py <link> --add-qualities --feeding-blocks

Settings come from a `.env` beside this script (copy `env-sample`): Horatio's address,
your Horatio email or handle, and the Google client, as for import_backstories.py.

**What it reads.** The sheet's tabs, by name:

- **Master**: a location a row, its name in the first column. Conglomerate (matched
  by name), Controlled by (a character, matched by name, else a name in words),
  Influence Category, Google Place (made the location's map link), Address, Web
  Address, Feeding Block, Type ("Simple 4" is standard 4; Complex is prestige, Epic
  iconic), Feature 1-10 (its qualities), Requirements (its quest requirements), Locked,
  and latitude and longitude (its pin on the troupe's main map, a real-world one).
  Create Quest, Send Owned, Send Quest, Recipient, Send Qualities and Send log, the
  sheet's own mail-out, are left alone.
- **Havens**: each a Haven of its Owner (a character), with its Google Place, Address,
  Haven Rating (N/A: the owner's dots of Haven), Feature 1-7 (its advantages) and Notes.
- **Qualities** and **Haven Qualities**: the troupe's catalogue. A feature Horatio
  hasn't is reported; with --add-qualities, one listed under Qualities is added to the
  troupe's own qualities, with its Skill / Ability columns as suggested requirements.
- **Feeding Blocks** (name, WKT polygon in longitude and latitude, description): with
  --feeding-blocks, each becomes a feeding territory, its shape on the main map and
  the description in the shape's notes for staff.

The rest (Location Owners, temp, discord) is left alone.

**What it does.** Signs in to Horatio as you (your password is never kept), lets you
pick the troupe, and has custodian access switched on, as the import asks. It signs
in to Google read-only (spreadsheets.readonly) unless you give --file. It matches each
name, asking you when a name matches no character or several (a number to pick one,
n to keep the name in words); each answer counts for the whole run. A location the
troupe has already, by name (or a Haven by its owner), is shown beside the sheet's
and you choose to update it or skip it; one that is the same is left. Then it sends
them (POST /troupes/<id>/locations/import), a conglomerate before its subsidiaries,
and Horatio saves each by the rules staff's changes keep, in the same log: one it
refuses is reported, with the reason, and the rest go on. Going over a control limit
is noted for staff, not refused. A summary of what was added, updated, left, skipped
and refused ends the run. Running it again changes nothing that hasn't changed.

**--dry-run** reads everything, the sheet and Horatio, and sends the import as a dry
run: Horatio says what it would do, and changes nothing. Feeding blocks are only
compared. Signing in and out, and switching custodian access on, still happen.
"""

from __future__ import annotations

import argparse
import contextlib
import math
import os
import re
import sys
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import quote_plus

import requests
from dotenv import load_dotenv
from rich.console import Console
from rich.markup import escape
from rich.prompt import Confirm, IntPrompt, Prompt
from rich.table import Table
from rich.text import Text

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from import_backstories import (  # noqa: E402  (beside this script)
    Horatio,
    Refused,
    WriteRefused,
    choose_host,
    custodian_access,
    normalise,
    save_token,
)

console = Console(stderr=True)

SCOPES = ["https://www.googleapis.com/auth/spreadsheets.readonly"]
SHEETS = "https://sheets.googleapis.com/v4/spreadsheets"
# How many locations go in one request: each is saved by the rules, and the site
# gives a request a minute.
CHUNK = 50
REASON = "Importing locations from the troupe's spreadsheet"

# The tabs, by their names made plain (normalise).
MASTER, HAVENS, QUALITIES, HAVEN_QUALITIES, BLOCKS = (
    "master",
    "havens",
    "qualities",
    "haven qualities",
    "feeding blocks",
)

# Horatio's longest (horatio.api.locations.LocationIn).
LONGEST = {
    "name": 120,
    "controller_name": 120,
    "influence_area": 120,
    "address": 500,
    "web_address": 500,
    "map_link": 1000,
    "feeding_block": 120,
    "quest_requirements": 2000,
    "notes": 10000,
    "quality": 80,
    "detail": 120,
    "quality_text": 2000,
}

# The sheet's Type, its first word: the quest category it takes (Vol. II Issue 1,
# p. 120: a standard location takes a Simple quest, a prestige one Complex, an
# iconic one Epic), or the type itself.
TYPE_WORDS = {
    "simple": "standard",
    "standard": "standard",
    "complex": "prestige",
    "prestige": "prestige",
    "epic": "iconic",
    "heroic": "iconic",
    "iconic": "iconic",
}
# Controlled by, meaning nobody, or nobody ever (made plain).
NOBODY = frozenset(
    {"", "none", "nobody", "no one", "noone", "n a", "na", "unowned", "uncontrolled", "vacant"}
)
UNCONTROLLABLE = frozenset({"uncontrollable", "cannot be controlled", "can t be controlled"})
TRUE = frozenset({"true", "yes", "y", "x", "1", "locked", "✓", "✔"})
FALSE = frozenset({"false", "no", "n", "0", "", "unlocked"})
# Characters that don't show, which a copied cell can carry.
INVISIBLE = dict.fromkeys(map(ord, "\u200b\u200c\u200d\u2060\ufeff\u00ad"), None)
WEB = re.compile(r"^https?://\S+$", re.IGNORECASE)
DOMAIN = re.compile(r"^[\w-]+(\.[\w-]+)+(/\S*)?$")
SHEET_LINK = re.compile(r"/spreadsheets/d/([A-Za-z0-9_-]+)")
SHEET_ID = re.compile(r"^[A-Za-z0-9_-]{20,}$")


# --- the pure parts (tools/tests/test_import_locations.py) ------------------------------------


def clean(value: Any) -> str:
    """A cell's text, without the characters that don't show, trimmed."""
    text = "" if value is None else str(value)
    return text.translate(INVISIBLE).replace("\u00a0", " ").strip()


def one_line(value: Any) -> str:
    """A cell's text on one line, each run of spaces and line breaks one space."""
    return " ".join(clean(value).split())


def lines_joined(value: Any) -> str:
    """An address over several lines, on one: its lines joined with commas."""
    lines = [" ".join(line.split()).strip(" ,") for line in clean(value).splitlines()]
    return ", ".join(line for line in lines if line)


def cell_text(value: Any) -> str:
    """A cell as text, as Google Sheets shows it: TRUE and FALSE for a tick box, a whole
    number without ".0"."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, float) and value.is_integer() and abs(value) < 1e15:
        return str(int(value))
    return str(value)


def sheet_id(text: str) -> str:
    """The sheet's ID from its link, or as given. ValueError if it is neither."""
    text = text.strip()
    found = SHEET_LINK.search(text)
    if found:
        return found.group(1)
    if SHEET_ID.match(text):
        return text
    raise ValueError(f"{text!r} isn't a Google Sheet's link or ID.")


def place_text(value: Any) -> str:
    """A Google Place as written: without an "@" before it or what doesn't show."""
    return one_line(value).lstrip("@").strip()


def map_link_for(place: str) -> str:
    """A link to the place on Google Maps; one already a web address as it is."""
    if not place:
        return ""
    if WEB.match(place):
        return place
    return "https://www.google.com/maps/search/?api=1&query=" + quote_plus(place)


def parse_type(text: str) -> tuple[str, int] | None:
    """The sheet's Type as Horatio's kind and rating: "Simple 4" is ("standard", 4).
    None for one Horatio doesn't know."""
    found = re.fullmatch(r"([a-z]+)\s*[:-]?\s*(\d+)", normalise(text).replace(" ", ""))
    if not found:
        found = re.fullmatch(r"([a-z]+) (\d+)", normalise(text))
    if not found or found.group(1) not in TYPE_WORDS:
        return None
    rating = int(found.group(2))
    if not 1 <= rating <= 5:
        return None
    return TYPE_WORDS[found.group(1)], rating


def parse_bool(text: str) -> bool | None:
    """TRUE or FALSE (blank is FALSE); None for anything else."""
    plain = clean(text).casefold()
    if plain in TRUE:
        return True
    if plain in FALSE:
        return False
    return None


def parse_number(text: str) -> float | None:
    plain = clean(text).replace(",", ".") if clean(text).count(",") == 1 else clean(text)
    try:
        found = float(plain)
    except ValueError:
        return None
    return found if math.isfinite(found) else None


def parse_pin(lat_text: str, lon_text: str) -> tuple[float, float] | None | str:
    """Latitude and longitude, when both are given and make sense; None when neither
    is; why not, as words, otherwise."""
    if not clean(lat_text) and not clean(lon_text):
        return None
    lat, lon = parse_number(lat_text), parse_number(lon_text)
    if lat is None or lon is None:
        return "its latitude and longitude need both to be numbers: no pin"
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return "its latitude and longitude are off the map: no pin"
    return lat, lon


def parse_haven_rating(text: str) -> int | None | str:
    """A Haven Rating: None for N/A or blank (its owner's dots of Haven), a rating 1 to
    5, or why not, in words."""
    plain = normalise(text)
    if plain in ("", "n a", "na", "none"):
        return None
    number = parse_number(text)
    if number is None or not number.is_integer() or not 1 <= number <= 5:
        return f"Haven Rating “{clean(text)}” isn't 1 to 5: its owner's dots of Haven instead"
    return int(number)


def feature_parts(text: str) -> tuple[str, str]:
    """A feature and its detail: "Laboratory (Chemistry)" is ("Laboratory", "Chemistry")."""
    found = re.fullmatch(r"(.+?)\s*\((.+)\)", one_line(text))
    if found:
        return found.group(1).strip(), found.group(2).strip()
    return one_line(text), ""


def parse_polygon(text: str) -> list[list[float]]:
    """A WKT polygon's outer ring, as [longitude, latitude] points, without the point
    that closes it. ValueError, saying why, for anything else."""
    found = re.match(r"\s*POLYGON\s*\(\s*\(([^()]*)\)", clean(text), re.IGNORECASE)
    if not found:
        raise ValueError("isn't a WKT POLYGON")
    points: list[list[float]] = []
    for pair in found.group(1).split(","):
        parts = pair.split()
        if len(parts) < 2:
            raise ValueError(f"has a point that isn't two numbers: {pair.strip()!r}")
        try:
            lon, lat = float(parts[0]), float(parts[1])
        except ValueError:
            raise ValueError(f"has a point that isn't two numbers: {pair.strip()!r}") from None
        if not (-180 <= lon <= 180 and -90 <= lat <= 90):
            raise ValueError(f"has a point off the map: {pair.strip()!r}")
        points.append([lon, lat])
    if len(points) > 1 and points[0] == points[-1]:
        points.pop()
    if len(points) < 3:
        raise ValueError("has fewer than three points")
    return points


def web_address(text: str) -> tuple[str, str | None]:
    """A web address fit for Horatio, and what was wrong with it if it wasn't: one
    without https:// is given it, and one that isn't a web address at all is left out."""
    url = one_line(text)
    if not url or WEB.match(url):
        return url, None
    if DOMAIN.match(url):
        return "https://" + url, None
    return "", f"Web Address “{url}” isn't a web address: left out"


def clipped(text: str, key: str, label: str, notes: list[str]) -> str:
    most = LONGEST[key]
    if len(text) <= most:
        return text
    notes.append(f"{label} cut to Horatio's {most} characters")
    return text[:most].rstrip()


# --- reading the tabs -------------------------------------------------------------------------

Rows = list[list[str]]


def header_of(rows: Rows) -> tuple[int, dict[str, int]]:
    """The header row's index, and each heading's column, made plain: the first of
    two with the same heading (the second Feeding Block is the sheet's mail-out)."""
    for i, row in enumerate(rows):
        if any(clean(c) for c in row):
            columns: dict[str, int] = {}
            for j, cell in enumerate(row):
                key = normalise(cell)
                if key and key not in columns:
                    columns[key] = j
            return i, columns
    return 0, {}


def cell(row: Sequence[str], column: int | None) -> str:
    if column is None or column >= len(row):
        return ""
    return row[column] or ""


def numbered(columns: dict[str, int], word: str, most: int) -> list[int]:
    return [columns[f"{word} {n}"] for n in range(1, most + 1) if f"{word} {n}" in columns]


@dataclass
class SheetLocation:
    row: int
    name: str
    conglomerate: str = ""
    controller: str = ""
    influence: str = ""
    place: str = ""
    address: str = ""
    web: str = ""
    block: str = ""
    type_text: str = ""
    features: list[str] = field(default_factory=list[str])
    requirements: str = ""
    locked: str = ""
    lat: str = ""
    lon: str = ""


@dataclass
class SheetHaven:
    row: int
    name: str
    owner: str
    place: str = ""
    address: str = ""
    rating: str = ""
    features: list[str] = field(default_factory=list[str])
    notes: str = ""


@dataclass
class SheetQuality:
    name: str
    description: str
    skills: list[str]


@dataclass
class SheetBlock:
    row: int
    name: str
    wkt: str
    description: str


def read_master(rows: Rows) -> list[SheetLocation]:
    top, c = header_of(rows)
    found: list[SheetLocation] = []
    for i, row in enumerate(rows[top + 1 :], top + 2):
        name = one_line(cell(row, 0))
        if not name:
            continue
        found.append(
            SheetLocation(
                row=i,
                name=name,
                conglomerate=one_line(cell(row, c.get("conglomerate"))),
                controller=one_line(cell(row, c.get("controlled by"))),
                influence=one_line(cell(row, c.get("influence category"))),
                place=place_text(cell(row, c.get("google place"))),
                address=lines_joined(cell(row, c.get("address"))),
                web=one_line(cell(row, c.get("web address"))),
                block=one_line(cell(row, c.get("feeding block"))),
                type_text=one_line(cell(row, c.get("type"))),
                features=[f for j in numbered(c, "feature", 10) if (f := one_line(cell(row, j)))],
                requirements=clean(cell(row, c.get("requirements"))),
                locked=one_line(cell(row, c.get("locked"))),
                lat=one_line(cell(row, c.get("latitude"))),
                lon=one_line(cell(row, c.get("longitude"))),
            )
        )
    return found


def read_havens(rows: Rows) -> list[SheetHaven]:
    top, c = header_of(rows)
    found: list[SheetHaven] = []
    for i, row in enumerate(rows[top + 1 :], top + 2):
        owner = one_line(cell(row, c.get("owner")))
        name = one_line(cell(row, 0)) if c.get("owner") != 0 else ""
        if not owner and not name:
            continue
        found.append(
            SheetHaven(
                row=i,
                name=name,
                owner=owner,
                place=place_text(cell(row, c.get("google place"))),
                address=lines_joined(cell(row, c.get("address"))),
                rating=one_line(cell(row, c.get("haven rating"))),
                features=[f for j in numbered(c, "feature", 7) if (f := one_line(cell(row, j)))],
                notes=clean(cell(row, c.get("notes"))),
            )
        )
    return found


def read_qualities(rows: Rows) -> list[SheetQuality]:
    top, c = header_of(rows)
    name_at = c.get("stock trait", 0)
    skills = [c[k] for k in (f"skill ability {n}" for n in range(1, 4)) if k in c]
    found: list[SheetQuality] = []
    for row in rows[top + 1 :]:
        name = one_line(cell(row, name_at))
        if name:
            found.append(
                SheetQuality(
                    name=name,
                    description=clean(cell(row, c.get("description"))),
                    skills=[s for j in skills if (s := one_line(cell(row, j)))],
                )
            )
    return found


def read_blocks(rows: Rows) -> list[SheetBlock]:
    top, c = header_of(rows)
    wkt_at = next((j for k, j in c.items() if "wkt" in k.split()), None)
    found: list[SheetBlock] = []
    for i, row in enumerate(rows[top + 1 :], top + 2):
        name = one_line(cell(row, c.get("name", 0)))
        wkt = clean(cell(row, wkt_at)) if wkt_at is not None else ""
        if not wkt:
            wkt = next((clean(x) for x in row if clean(x).upper().startswith("POLYGON")), "")
        if name or wkt:
            found.append(SheetBlock(i, name, wkt, clean(cell(row, c.get("description")))))
    return found


def tab(tables: dict[str, Rows], name: str) -> Rows | None:
    for title, rows in tables.items():
        if normalise(title) == name:
            return rows
    return None


# --- matching names ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Person:
    id: str
    name: str
    kind: str
    haven: int = 0

    @property
    def shown(self) -> str:
        return f"{self.name} ({'PC' if self.kind == 'pc' else 'NPC'})"


def same_name(people: Iterable[Person], name: str) -> list[Person]:
    """Those whose name is `name`, case and accents and punctuation aside."""
    plain = normalise(name)
    return [p for p in people if normalise(p.name) == plain]


def close_names(people: Iterable[Person], name: str, most: int = 8) -> list[Person]:
    """Those whose name is close to `name`: every word of one in the other, else a word
    of four letters or more in both. Best first."""
    words = set(normalise(name).split())
    scored: list[tuple[int, str, Person]] = []
    for p in people:
        theirs = set(normalise(p.name).split())
        if not words or not theirs:
            continue
        if words <= theirs or theirs <= words:
            score = 2
        elif any(len(w) >= 4 for w in words & theirs):
            score = 1
        else:
            continue
        scored.append((-score, p.name.casefold(), p))
    return [p for _, _, p in sorted(scored, key=lambda s: (s[0], s[1]))][:most]


def influence_of(text: str, areas: dict[str, list[str]]) -> tuple[str, str] | None:
    """An Influence Category as Horatio's influence type and area: "Finance",
    "Elite: Finance" or "Finance (Underworld)". None if it matches none, or several."""
    plain = normalise(text)
    for lead in ("influences ", "influence ", "the "):
        plain = plain.removeprefix(lead)
    wanted: str | None = None
    for word, kind in (("underworld", "underworld"), ("elite", "elite"), ("uw", "underworld")):
        if plain.startswith(word + " "):
            plain, wanted = plain[len(word) + 1 :], kind
            break
        if plain.endswith(" " + word):
            plain, wanted = plain[: -len(word) - 1], kind
            break
    found = [
        (kind, area)
        for kind, listed in areas.items()
        for area in listed
        if normalise(area) == plain and (wanted is None or kind == wanted)
    ]
    return found[0] if len(found) == 1 else None


def by_name(names: Iterable[str]) -> dict[str, str]:
    """Names by their plain form."""
    return {normalise(n): n for n in names}


# --- what to send -----------------------------------------------------------------------------


@dataclass
class Planned:
    """One row of the sheet, as it would go to Horatio."""

    tab: str
    row: int
    name: str
    body: dict[str, Any] = field(default_factory=dict[str, Any])
    # The location the troupe has already, as Horatio lists it.
    existing: dict[str, Any] | None = None
    # What was left out or changed on the way, and why.
    notes: list[str] = field(default_factory=list[str])
    # Why it can't go at all.
    failed: str | None = None


def ordered(plans: Sequence[Planned]) -> list[Planned]:
    """The plans with each conglomerate before its subsidiaries, as far as a ring
    allows; otherwise as they came."""
    by_plain = {normalise(p.body.get("name") or p.name): p for p in plans}
    done: list[Planned] = []
    seen: set[int] = set()

    def visit(plan: Planned, path: set[int]) -> None:
        if id(plan) in seen or id(plan) in path:
            return
        parent = by_plain.get(normalise(plan.body.get("parent") or ""))
        if parent is not None and parent is not plan:
            visit(parent, path | {id(plan)})
        if id(plan) not in seen:
            seen.add(id(plan))
            done.append(plan)

    for plan in plans:
        visit(plan, set())
    return done


def chunks(items: Sequence[Planned], size: int = CHUNK) -> list[list[Planned]]:
    return [list(items[i : i + size]) for i in range(0, len(items), size)]


def quality_text(name: str, detail: str) -> str:
    return f"{name} ({detail})" if detail else name


def who_text(existing: dict[str, Any]) -> str:
    control = existing.get("control")
    if control == "uncontrollable":
        return "uncontrollable"
    person = existing.get("controller")
    return person["name"] if person else "nobody"


def body_who(body: dict[str, Any], names: dict[str, str]) -> str:
    control = body.get("control", "none")
    if control == "character":
        return names.get(body.get("controller_id") or "", "a character")
    if control == "named":
        return body.get("controller_name", "")
    return "uncontrollable" if control == "uncontrollable" else "nobody"


def differences(
    body: dict[str, Any],
    existing: dict[str, Any],
    pin: tuple[float, float] | None,
    names: dict[str, str],
) -> list[tuple[str, str, str]]:
    """Where the sheet differs from the location Horatio has: each (what, Horatio's,
    the sheet's), for the fields the sheet gives. `pin` is its pin on the main map."""
    found: list[tuple[str, str, str]] = []

    def differ(label: str, now: Any, new: Any) -> None:
        if now != new:
            found.append((label, str(now), str(new)))

    if "name" in body:
        differ("Name", existing["name"], " ".join(body["name"].split()))
    if "kind" in body or "rating" in body:
        differ(
            "Type",
            f"{existing['kind']} {existing['rating']}",
            f"{body.get('kind', existing['kind'])} {body.get('rating', existing['rating'])}",
        )
    if "control" in body:
        differ("Controlled by", who_text(existing), body_who(body, names))
    if "influence_type" in body:
        now = existing.get("influence_area") if existing.get("influence_type") else ""
        new = body.get("influence_area", "") if body.get("influence_type") else ""
        differ(
            "Influence",
            f"{existing.get('influence_type') or ''} {now}".strip(),
            f"{body.get('influence_type') or ''} {new}".strip(),
        )
    for key, label in (
        ("address", "Address"),
        ("web_address", "Web address"),
        ("map_link", "Map link"),
        ("feeding_block", "Feeding block"),
        ("quest_requirements", "Requirements"),
        ("notes", "Notes"),
    ):
        if key in body:
            differ(label, existing.get(key, ""), body[key].strip())
    if "locked" in body:
        differ("Locked", existing["locked"], body["locked"])
    if "qualities" in body:
        differ(
            "Qualities",
            ", ".join(quality_text(q["name"], q["detail"]) for q in existing["qualities"]),
            ", ".join(quality_text(q["name"], q.get("detail", "")) for q in body["qualities"]),
        )
    if "haven_advantages" in body:
        differ(
            "Advantages",
            ", ".join(existing["haven_advantages"]),
            ", ".join(body["haven_advantages"]),
        )
    if "haven_of_id" in body:
        owner = existing.get("haven_of")
        differ("A Haven of", owner["name"] if owner else "", names.get(body["haven_of_id"], ""))
    if "parent" in body:
        parent = existing.get("parent")
        differ("Conglomerate", parent["name"] if parent else "", body["parent"])
    if "pin" in body:
        new = (body["pin"]["lat"], body["pin"]["lon"])
        differ("Pin", f"{pin[0]}, {pin[1]}" if pin else "none", f"{new[0]}, {new[1]}")
    return found


# --- Google Sheets, or a downloaded .xlsx -----------------------------------------------------


def google_credentials(client_file: Path, token_file: Path) -> Any:
    """Read-only access to Google Sheets, from the cached token, else by signing in in
    the browser with the Desktop client. The token is cached for the next run."""
    from google.auth.exceptions import RefreshError
    from google.auth.transport.requests import Request
    from google.oauth2.credentials import Credentials
    from google_auth_oauthlib.flow import InstalledAppFlow

    if token_file.exists():
        creds = Credentials.from_authorized_user_file(str(token_file), SCOPES)
        if creds.valid:
            return creds
        if creds.expired and creds.refresh_token:
            with contextlib.suppress(RefreshError):
                creds.refresh(Request())
                save_token(token_file, creds.to_json())
                return creds
    if not client_file.exists():
        raise SystemExit(
            f"No Google client file at {client_file}. Make a Desktop OAuth client and point"
            " GOOGLE_CLIENT_FILE at its JSON (see env-sample), or give --file with a"
            " downloaded .xlsx."
        )
    console.print("Signing in to Google in your browser, for read-only access to Sheets…")
    flow = InstalledAppFlow.from_client_secrets_file(str(client_file), SCOPES)
    creds = flow.run_local_server(port=0, open_browser=True)
    save_token(token_file, creds.to_json())
    return creds


def google_tables(creds: Any, spreadsheet: str) -> dict[str, Rows]:
    """The tabs it reads, each cell as text: TRUE and FALSE for a tick box."""
    from google.auth.transport.requests import AuthorizedSession

    http = AuthorizedSession(creds)
    meta = http.get(
        f"{SHEETS}/{spreadsheet}", params={"fields": "sheets.properties.title"}, timeout=60
    )
    if meta.status_code >= 400:
        raise SystemExit(f"Google Sheets answered {meta.status_code}: {meta.text[:300]}")
    titles = [s["properties"]["title"] for s in meta.json().get("sheets", [])]
    wanted = [
        t for t in titles if normalise(t) in (MASTER, HAVENS, QUALITIES, HAVEN_QUALITIES, BLOCKS)
    ]
    if not wanted:
        return {}
    values = http.get(
        f"{SHEETS}/{spreadsheet}/values:batchGet",
        params={
            "ranges": [f"'{t.replace(chr(39), chr(39) * 2)}'" for t in wanted],
            # Numbers whole, not rounded as a column's format shows them.
            "valueRenderOption": "UNFORMATTED_VALUE",
        },
        timeout=120,
    )
    if values.status_code >= 400:
        raise SystemExit(f"Google Sheets answered {values.status_code}: {values.text[:300]}")
    ranges = values.json().get("valueRanges", [])
    return {
        title: [[cell_text(c) for c in row] for row in r.get("values", [])]
        for title, r in zip(wanted, ranges, strict=False)
    }


def file_tables(path: Path) -> dict[str, Rows]:
    """Every tab of a downloaded .xlsx, as Google Sheets shows it."""
    from openpyxl import load_workbook

    book = load_workbook(path, read_only=True, data_only=True)
    try:
        return {
            sheet.title: [[cell_text(c) for c in row] for row in sheet.iter_rows(values_only=True)]
            for sheet in book.worksheets
        }
    finally:
        book.close()


# --- the run ----------------------------------------------------------------------------------


@dataclass
class Outcome:
    tab: str
    row: int | str
    name: str
    result: str
    detail: str = ""


COLOURS = {
    "added": "green",
    "updated": "green",
    "would add": "cyan",
    "would update": "cyan",
    "unchanged": "dim",
    "skipped": "yellow",
}


@dataclass
class Run:
    horatio: Horatio
    troupe: dict[str, Any]
    dry_run: bool
    ask: bool = True
    # What to do with a location the troupe has already: ask, update or skip.
    policy: str = "ask"
    add_qualities: bool = False
    catalogue: dict[str, Any] = field(default_factory=dict[str, Any])
    locations: list[dict[str, Any]] = field(default_factory=list[dict[str, Any]])
    pins: dict[str, tuple[float, float]] = field(default_factory=dict[str, tuple[float, float]])
    main_map: dict[str, Any] | None = None
    outcomes: list[Outcome] = field(default_factory=list[Outcome])
    # Answers given, so each name is asked once: by its plain form.
    chosen: dict[str, Person | str | None] = field(default_factory=dict[str, Person | str | None])
    owners: dict[str, Person | None] = field(default_factory=dict[str, Person | None])
    sheet_qualities: dict[str, SheetQuality] = field(default_factory=dict[str, SheetQuality])
    to_add: dict[str, SheetQuality] = field(default_factory=dict[str, SheetQuality])

    @property
    def path(self) -> str:
        return f"/troupes/{self.troupe['id']}"

    # --- reading Horatio

    def read(self) -> None:
        self.catalogue = self.horatio.get(f"{self.path}/locations/catalogue")
        self.locations = self.horatio.get(f"{self.path}/locations")
        maps = self.horatio.get(f"{self.path}/maps")
        main = next((m for m in maps if m.get("main")), None)
        if main is not None and main.get("kind") == "world":
            self.main_map = self.horatio.get(f"/maps/{main['id']}")
            self.pins = {
                p["location_id"]: (p["y"], p["x"])
                for p in self.main_map.get("pins", [])
                if p.get("location_id")
            }

    @property
    def people(self) -> list[Person]:
        return [
            Person(c["id"], c["name"], c["kind"], c.get("haven", 0))
            for c in self.catalogue.get("characters", [])
        ]

    @property
    def names(self) -> dict[str, str]:
        return {p.id: p.name for p in self.people}

    @property
    def qualities(self) -> dict[str, str]:
        return by_name(q["name"] for q in self.catalogue.get("qualities", []))

    @property
    def advantages(self) -> dict[str, str]:
        return by_name(a["name"] for a in self.catalogue.get("haven_advantages", []))

    def note(self, tab: str, row: int | str, name: str, result: str, detail: str = "") -> None:
        self.outcomes.append(Outcome(tab, row, name, result, detail))

    # --- asking

    def show_people(self, people: Sequence[Person]) -> None:
        for n, p in enumerate(people, 1):
            console.print(f"    [bold cyan]{n}[/] {escape(p.shown)}")

    def pick(self, question: str, people: Sequence[Person], extra: dict[str, str]) -> Person | str:
        """A person from the list by number, or one of `extra`'s keys."""
        self.show_people(people)
        hint = ", ".join(f"{k} {v}" for k, v in extra.items())
        default = next(iter(extra))
        while True:
            answer = Prompt.ask(f"  {question} ({hint})", default=default, console=console)
            answer = answer.strip().casefold()
            if answer in extra:
                return answer
            if answer.isdigit() and 1 <= int(answer) <= len(people):
                return people[int(answer) - 1]
            console.print("  [red]Give a number from the list, or one of the letters.[/]")

    def controller(self, text: str, where: str) -> Person | str | None:
        """The character a Controlled by names, the name in words, or None for nobody
        (also "uncontrollable")."""
        plain = normalise(text)
        if plain in NOBODY:
            return None
        if plain in UNCONTROLLABLE:
            return "uncontrollable"
        if plain in self.chosen:
            return self.chosen[plain]
        exact = same_name(self.people, text)
        if len(exact) == 1:
            return exact[0]
        candidates = exact or close_names(self.people, text)
        if not self.ask or not candidates:
            found: Person | str | None = text
        else:
            what = "matches several characters" if exact else "matches no character"
            console.print(f"[bold]{escape(text)}[/] ({escape(where)}) {what}:")
            answer = self.pick(
                "Which", candidates, {"n": "to keep it as a name in words", "0": "for nobody"}
            )
            found = text if answer == "n" else None if answer == "0" else answer
        self.chosen[plain] = found
        return found

    def owner(self, text: str, where: str) -> Person | None:
        """The character a Haven's Owner names; None to leave the Haven out."""
        plain = normalise(text)
        if plain in self.owners:
            return self.owners[plain]
        exact = same_name(self.people, text)
        found: Person | None = exact[0] if len(exact) == 1 else None
        candidates = exact or close_names(self.people, text)
        if found is None and self.ask and candidates:
            what = "matches several characters" if exact else "matches no character"
            console.print(f"Owner [bold]{escape(text)}[/] ({escape(where)}) {what}:")
            answer = self.pick("Whose Haven", candidates, {"0": "to leave the Haven out"})
            found = None if answer == "0" else answer  # type: ignore[assignment]
        self.owners[plain] = found
        return found

    # --- planning a row

    def existing_named(self, name: str) -> dict[str, Any] | None:
        plain = normalise(name)
        return next((loc for loc in self.locations if normalise(loc["name"]) == plain), None)

    def qualities_of(self, features: Sequence[str], notes: list[str]) -> list[dict[str, str]]:
        """The features as the troupe's qualities: by name, with a detail in brackets
        ("Laboratory (Chemistry)"). One Horatio hasn't is added from the Qualities tab
        with --add-qualities, or else left out and said."""
        known = self.qualities
        found: list[dict[str, str]] = []
        for feature in features:
            name, detail = feature_parts(feature)
            if (whole := known.get(normalise(feature))) is not None:
                name, detail = whole, ""
            elif (match := known.get(normalise(name))) is not None:
                name = match
            else:
                listed = self.sheet_qualities.get(normalise(feature)) or self.sheet_qualities.get(
                    normalise(name)
                )
                if listed is not None and normalise(listed.name) == normalise(feature):
                    detail = ""
                if self.add_qualities and listed is not None:
                    self.to_add[normalise(listed.name)] = listed
                    name = listed.name[: LONGEST["quality"]]
                else:
                    why = (
                        "--add-qualities adds it from the Qualities tab"
                        if listed is not None
                        else "nor in the Qualities tab"
                    )
                    notes.append(
                        f"Feature “{feature}” isn't a quality in Horatio ({why}): left out"
                    )
                    continue
            found.append({"name": name, "detail": detail[: LONGEST["detail"]]})
        return found

    def plan_location(self, s: SheetLocation) -> Planned:
        plan = Planned("Master", s.row, s.name)
        notes = plan.notes
        if len(s.name) > LONGEST["name"]:
            plan.failed = f"its name is over Horatio's {LONGEST['name']} characters"
            return plan
        kind_rating = parse_type(s.type_text)
        if kind_rating is None:
            plan.failed = (
                f"Type “{s.type_text}” isn't one Horatio knows: Simple, Complex or Epic (or"
                " Standard, Prestige or Iconic) and a rating 1 to 5"
                if s.type_text
                else "it has no Type"
            )
            return plan
        body: dict[str, Any] = {"name": s.name, "kind": kind_rating[0], "rating": kind_rating[1]}
        who = self.controller(s.controller, f"Master row {s.row}, {s.name}")
        if who is None:
            body.update(control="none")
        elif who == "uncontrollable":
            body.update(control="uncontrollable")
        elif isinstance(who, Person):
            body.update(control="character", controller_id=who.id)
        else:
            body.update(
                control="named",
                controller_name=clipped(who, "controller_name", "Controlled by", notes),
            )
        body["influence_type"], body["influence_area"] = None, ""
        if s.influence:
            found = influence_of(s.influence, self.catalogue.get("influence_areas", {}))
            if found is None:
                notes.append(f"Influence Category “{s.influence}” isn't one of Horatio's: left out")
            else:
                body["influence_type"], body["influence_area"] = found
        body["address"] = clipped(s.address, "address", "Address", notes)
        if s.place:
            body["map_link"] = clipped(map_link_for(s.place), "map_link", "Google Place", notes)
        body["web_address"], why = web_address(s.web)
        if why:
            notes.append(why)
        body["feeding_block"] = clipped(s.block, "feeding_block", "Feeding Block", notes)
        body["qualities"] = self.qualities_of(s.features, notes)
        body["quest_requirements"] = clipped(
            s.requirements, "quest_requirements", "Requirements", notes
        )
        locked = parse_bool(s.locked)
        if locked is None:
            notes.append(f"Locked “{s.locked}” isn't TRUE or FALSE: taken as FALSE")
        body["locked"] = bool(locked)
        if s.conglomerate and normalise(s.conglomerate) != normalise(s.name):
            body["parent"] = s.conglomerate
        elif s.conglomerate:
            notes.append("its conglomerate is itself: left out")
        pin = parse_pin(s.lat, s.lon)
        if isinstance(pin, str):
            notes.append(pin)
        elif pin is not None:
            body["pin"] = {"lat": pin[0], "lon": pin[1]}
        plan.body = body
        plan.existing = self.existing_named(s.name)
        return plan

    def plan_haven(self, s: SheetHaven) -> Planned:
        where = f"Havens row {s.row}"
        owner = self.owner(s.owner, where) if s.owner else None
        name = s.name or (f"{owner.name}'s Haven" if owner else "")
        plan = Planned("Havens", s.row, name or s.owner or "?")
        if owner is None:
            plan.failed = (
                f"its owner, {s.owner}, isn't one of the troupe's characters"
                if s.owner
                else "it has no Owner"
            )
            return plan
        notes = plan.notes
        body: dict[str, Any] = {"kind": "haven", "haven_of_id": owner.id}
        rating = parse_haven_rating(s.rating)
        if isinstance(rating, str):
            notes.append(rating)
        elif rating is not None:
            body["rating"] = rating
        body["address"] = clipped(s.address, "address", "Address", notes)
        if s.place:
            body["map_link"] = clipped(map_link_for(s.place), "map_link", "Google Place", notes)
        known = self.advantages
        advantages: list[str] = []
        for feature in s.features:
            match = known.get(normalise(feature)) or known.get(normalise(feature_parts(feature)[0]))
            if match is None:
                notes.append(f"Feature “{feature}” isn't a Haven advantage in Horatio: left out")
            else:
                advantages.append(match)
        body["haven_advantages"] = advantages
        body["notes"] = clipped(s.notes, "notes", "Notes", notes)
        if len(name) > LONGEST["name"]:
            plan.failed = f"its name is over Horatio's {LONGEST['name']} characters"
            return plan
        # The troupe's location of that name; else the owner's one Haven, which its
        # player may have named otherwise.
        existing = self.existing_named(s.name) if s.name else None
        if existing is None:
            theirs = [
                loc
                for loc in self.locations
                if loc["kind"] == "haven" and (loc.get("haven_of") or {}).get("id") == owner.id
            ]
            existing = theirs[0] if len(theirs) == 1 else self.existing_named(name)
        if s.name or existing is None:
            body["name"] = name
        plan.name = body["name"] if "name" in body else existing["name"]  # type: ignore[index]
        plan.body, plan.existing = body, existing
        return plan

    # --- deciding what to send

    def decide(self, plans: Sequence[Planned]) -> list[Planned]:
        """The plans to send: new ones, and those the troupe has already that differ and
        are to be updated. The rest are noted."""
        sending: list[Planned] = []
        seen: dict[str, Planned] = {}
        for plan in plans:
            if plan.failed:
                self.note(plan.tab, plan.row, plan.name, "failed", plan.failed)
                continue
            key = normalise(plan.body.get("name") or plan.name)
            if key in seen:
                first = seen[key]
                self.note(
                    plan.tab,
                    plan.row,
                    plan.name,
                    "failed",
                    f"the same name as {first.tab} row {first.row}",
                )
                continue
            seen[key] = plan
            if plan.existing is None:
                sending.append(plan)
                continue
            pin = self.pins.get(plan.existing["id"])
            diffs = differences(plan.body, plan.existing, pin, self.names)
            if not diffs:
                self.note(plan.tab, plan.row, plan.name, "unchanged", "; ".join(plan.notes))
                continue
            if not self.update(plan, diffs):
                self.note(plan.tab, plan.row, plan.name, "skipped", "kept as the troupe has it")
                continue
            plan.body["id"] = plan.existing["id"]
            sending.append(plan)
        return sending

    def update(self, plan: Planned, diffs: Sequence[tuple[str, str, str]]) -> bool:
        if self.policy in ("update", "skip"):
            return self.policy == "update"
        table = Table(title=f"{plan.name} ({plan.tab} row {plan.row}): the troupe has it already")
        table.add_column("")
        table.add_column("In Horatio now")
        table.add_column("From the sheet")
        for label, now, new in diffs:
            table.add_row(label, Text(now), Text(new))
        console.print(table)
        answer = Prompt.ask(
            "  Update it from the sheet, or skip it? (all: update the rest too; none: skip"
            " the rest)",
            choices=["update", "skip", "all", "none"],
            default="skip",
            console=console,
        )
        if answer in ("all", "none"):
            self.policy = "update" if answer == "all" else "skip"
        return answer in ("update", "all")

    def quality_bodies(self, plans: Sequence[Planned] | None = None) -> list[dict[str, Any]]:
        """The qualities to add to the troupe's catalogue: those --add-qualities found,
        that the locations being sent (if given) have."""
        used = (
            None
            if plans is None
            else {normalise(q["name"]) for p in plans for q in p.body.get("qualities", [])}
        )
        return [
            {
                "name": q.name[: LONGEST["quality"]],
                "text": (q.description or "From the troupe's spreadsheet.")[
                    : LONGEST["quality_text"]
                ],
                "suggested": [{"text": s} for s in q.skills],
            }
            for key, q in self.to_add.items()
            if used is None or key in used
        ]

    # --- sending

    def send(self, plans: Sequence[Planned]) -> None:
        qualities = self.quality_bodies(plans)
        planned: list[str] = []
        first = True
        for part in chunks(ordered(plans)):
            body = {
                "dry_run": self.dry_run,
                "qualities": qualities if first or self.dry_run else [],
                "locations": [p.body for p in part],
                "planned": planned if self.dry_run else [],
            }
            try:
                with console.status(f"Sending {len(part)} locations to Horatio…"):
                    done = self.horatio.call("POST", f"{self.path}/locations/import", body)
            except Refused as refused:
                for p in part:
                    self.note(p.tab, p.row, p.name, "failed", refused.detail)
                continue
            if first:
                for q in done.get("qualities", []):
                    result = {"added": "would add" if self.dry_run else "added"}.get(
                        q["result"], q["result"]
                    )
                    if q["result"] != "already":
                        self.note("Qualities", "", q["name"], result, q.get("detail", ""))
            first = False
            for p, d in zip(part, done.get("locations", []), strict=True):
                self.noted(p, d)
            planned += [p.body.get("name", p.name) for p in part if "id" not in p.body]

    def noted(self, plan: Planned, done: dict[str, Any]) -> None:
        result = done["result"]
        words = {
            "added": "would add" if self.dry_run else "added",
            "changed": "would update" if self.dry_run else "updated",
        }
        detail = "; ".join(
            x for x in [done.get("detail", ""), *done.get("warnings", []), *plan.notes] if x
        )
        self.note(
            plan.tab, plan.row, done.get("name") or plan.name, words.get(result, result), detail
        )

    # --- feeding blocks

    def blocks(self, blocks: Sequence[SheetBlock]) -> None:
        try:
            territories = self.horatio.get(f"{self.path}/feeding-territories")
        except Refused as refused:
            for b in blocks:
                self.note("Feeding Blocks", b.row, b.name, "skipped", refused.detail)
            return
        if self.main_map is None:
            for b in blocks:
                self.note(
                    "Feeding Blocks",
                    b.row,
                    b.name,
                    "skipped",
                    "the troupe's main map isn't a real-world map",
                )
            return
        the_map = self.main_map
        shapes = {a["territory_id"]: a for a in the_map.get("areas", []) if a.get("territory_id")}
        known = {normalise(t["name"]): t for t in territories}
        for b in blocks:
            self.block(b, known, shapes, the_map["id"])

    def block(
        self,
        b: SheetBlock,
        known: dict[str, dict[str, Any]],
        shapes: dict[str, dict[str, Any]],
        map_id: str,
    ) -> None:
        tab = "Feeding Blocks"
        if not b.name:
            self.note(tab, b.row, "?", "failed", "it has no name")
            return
        try:
            points = parse_polygon(b.wkt)
        except ValueError as error:
            self.note(tab, b.row, b.name, "failed", f"its shape {error}")
            return
        notes = b.description[:5000]
        territory = known.get(normalise(b.name))
        shape = shapes.get(territory["id"]) if territory else None
        if shape is not None:
            same = [[round(x, 7) for x in p] for p in shape["points"]] == [
                [round(x, 7) for x in p] for p in points
            ] and shape.get("notes", "") == notes.strip()
            if same:
                self.note(tab, b.row, b.name, "unchanged")
                return
            if not self.update(
                Planned(tab, b.row, b.name), [("Shape or notes", "as drawn", "from the sheet")]
            ):
                self.note(tab, b.row, b.name, "skipped", "kept as the troupe has it")
                return
            call: Callable[[], Any] = lambda: self.horatio.call(  # noqa: E731
                "PATCH", f"/maps/{map_id}/areas/{shape['id']}", {"points": points, "notes": notes}
            )
            result = "updated"
        else:
            body: dict[str, Any] = {"kind": "territory", "points": points, "notes": notes}
            if territory is not None:
                body["territory_id"] = territory["id"]
            else:
                body["new_territory"] = {"name": b.name[:120], "size": "small"}
            call = lambda: self.horatio.call("POST", f"/maps/{map_id}/areas", body)  # noqa: E731
            result = "added"
        if self.dry_run:
            self.note(tab, b.row, b.name, {"added": "would add", "updated": "would update"}[result])
            return
        try:
            call()
        except Refused as refused:
            self.note(tab, b.row, b.name, "failed", refused.detail)
            return
        self.note(tab, b.row, b.name, result)

    # --- the summary

    def summary(self) -> None:
        title = "Locations" + (" (dry run: nothing written)" if self.dry_run else "")
        table = Table(title=title)
        table.add_column("Tab", style="dim")
        table.add_column("Row", justify="right", style="dim")
        table.add_column("Name")
        table.add_column("Result")
        table.add_column("Why / what", overflow="fold")
        tabs = ["Qualities", "Master", "Havens", "Feeding Blocks"]
        shown = sorted(
            self.outcomes,
            key=lambda o: (tabs.index(o.tab) if o.tab in tabs else 9, str(o.row).zfill(6)),
        )
        for o in shown:
            table.add_row(
                o.tab,
                str(o.row),
                Text(o.name),
                f"[{COLOURS.get(o.result, 'red')}]{o.result}[/]",
                Text(o.detail),
            )
        console.print(table)
        counts: dict[str, int] = {}
        for o in self.outcomes:
            counts[o.result] = counts.get(o.result, 0) + 1
        console.print(", ".join(f"{n} {r}" for r, n in counts.items()) or "Nothing done.")


class Client(Horatio):
    """Horatio's API (import_backstories.Horatio). In a dry run it sends no write but
    signing in and out, switching on custodian access, and the import as a dry run,
    which changes nothing."""

    def call(self, method: str, path: str, body: Any = None, *, ok: Sequence[int] = ()) -> Any:
        trial = (
            self.dry_run
            and method == "POST"
            and path.endswith("/locations/import")
            and isinstance(body, dict)
            and body.get("dry_run") is True
        )
        if not trial:
            return super().call(method, path, body, ok=ok)
        self.dry_run = False
        try:
            return super().call(method, path, body, ok=ok)
        finally:
            self.dry_run = True


# --- choosing the troupe ----------------------------------------------------------------------


def choose_troupe(horatio: Horatio, given: str | None) -> dict[str, Any]:
    troupes = horatio.get("/troupes")
    if given:
        found = [
            t
            for t in troupes
            if given == t["id"]
            or given.casefold() in (t["name"].casefold(), (t.get("abbreviation") or "").casefold())
        ]
        if len(found) != 1:
            raise SystemExit(f"No single troupe matches {given!r}.")
        return found[0]
    if not troupes:
        raise SystemExit("There is no troupe to import into.")
    table = Table(title="Troupes")
    table.add_column("#", justify="right", style="bold cyan")
    table.add_column("Name")
    for number, troupe in enumerate(troupes, 1):
        table.add_row(str(number), Text(troupe["name"]))
    console.print(table)
    number = IntPrompt.ask(
        "Import locations into which troupe?",
        choices=[str(n) for n in range(1, len(troupes) + 1)],
        show_choices=False,
        console=console,
    )
    return troupes[number - 1]


# --- main -------------------------------------------------------------------------------------


class Settings:
    def __init__(self) -> None:
        load_dotenv(HERE / ".env")
        load_dotenv()  # and one in the current folder, if any
        self.host = os.environ.get("HORATIO_URL") or "http://localhost:5173"
        self.login = os.environ.get("HORATIO_LOGIN") or ""
        self.client_file = Path(
            os.environ.get("GOOGLE_CLIENT_FILE") or HERE / "google-client.json"
        ).expanduser()
        self.token_file = Path(
            os.environ.get("GOOGLE_SHEETS_TOKEN_FILE") or HERE / ".google-sheets-token.json"
        ).expanduser()


def read_tables(args: argparse.Namespace, settings: Settings) -> dict[str, Rows]:
    if args.file:
        path = Path(args.file).expanduser()
        if not path.exists():
            raise SystemExit(f"No file at {path}.")
        return file_tables(path)
    if not args.sheet:
        raise SystemExit("Give the sheet's link or ID, or --file with a downloaded .xlsx.")
    try:
        spreadsheet = sheet_id(args.sheet)
    except ValueError as error:
        raise SystemExit(str(error)) from None
    creds = google_credentials(settings.client_file, settings.token_file)
    with console.status("Reading the sheet…"):
        return google_tables(creds, spreadsheet)


def main() -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("sheet", nargs="?", help="the Google Sheet's link or ID")
    parser.add_argument("--file", help="a downloaded .xlsx of the sheet, in place of Google")
    parser.add_argument("--dry-run", action="store_true", help="read everything, write nothing")
    parser.add_argument(
        "--add-qualities",
        action="store_true",
        help="add features Horatio hasn't, listed under Qualities, to the troupe's own",
    )
    parser.add_argument(
        "--feeding-blocks",
        action="store_true",
        help="make each Feeding Blocks row a feeding territory, its shape on the main map",
    )
    parser.add_argument(
        "--existing",
        choices=["ask", "update", "skip"],
        default="ask",
        help="a location the troupe has already that differs: ask (the default), update or skip",
    )
    parser.add_argument(
        "--no-ask",
        action="store_true",
        help="never ask about a name: unmatched controllers are kept in words, owners left out",
    )
    parser.add_argument("--troupe", help="the troupe's id, name or abbreviation")
    parser.add_argument("--host", help="Horatio's address, such as https://horatio.example.com")
    args = parser.parse_args()
    settings = Settings()

    tables = read_tables(args, settings)
    master = tab(tables, MASTER)
    if master is None:
        raise SystemExit("The sheet has no Master tab.")
    sheet_locations = read_master(master)
    havens = read_havens(tab(tables, HAVENS) or [])
    sheet_qualities = read_qualities(tab(tables, QUALITIES) or [])
    blocks = read_blocks(tab(tables, BLOCKS) or []) if args.feeding_blocks else []
    console.print(
        f"The sheet: {len(sheet_locations)} locations, {len(havens)} Havens,"
        f" {len(sheet_qualities)} qualities"
        + (f", {len(blocks)} feeding blocks." if args.feeding_blocks else ".")
    )

    if args.dry_run:
        console.print("[cyan]Dry run:[/] nothing will be written to Horatio.")
    host = choose_host(args.host, settings.host)
    horatio = Client(host, dry_run=args.dry_run)
    login = ""
    while not login.strip():
        login = Prompt.ask("Your Horatio email or handle", default=settings.login, console=console)
    password = Prompt.ask("Your Horatio password", password=True, console=console)
    try:
        me = horatio.sign_in(login, password)
    except Refused as refused:
        raise SystemExit(f"Sign-in refused: {refused.detail}") from None
    except requests.RequestException as error:
        raise SystemExit(f"Couldn't reach {host}: {error}") from None
    del password
    console.print(f"Signed in as [bold]{escape(me['display_name'])}[/].")
    if not me.get("is_custodian"):
        raise SystemExit("Only the custodian imports locations.")
    if not custodian_access(horatio, "Importing locations needs it on.", reason=REASON):
        raise SystemExit("Stopped: custodian access is off.")

    troupe = choose_troupe(horatio, args.troupe)
    run = Run(
        horatio,
        troupe,
        args.dry_run,
        ask=not args.no_ask,
        policy=args.existing,
        add_qualities=args.add_qualities,
    )
    run.sheet_qualities = {normalise(q.name): q for q in sheet_qualities}
    try:
        run.read()
        console.print(
            f"[bold]{escape(troupe['name'])}[/] has {len(run.locations)} locations and"
            f" {len(run.people)} characters."
        )
        plans = [run.plan_location(s) for s in sheet_locations]
        plans += [run.plan_haven(h) for h in havens]
        run.send(run.decide(plans))
        if blocks:
            run.blocks(blocks)
    except KeyboardInterrupt:
        console.print("\n[yellow]Stopped.[/]")
        run.summary()
        sys.exit(130)
    run.summary()
    if Confirm.ask("Sign out of Horatio?", default=True, console=console):
        horatio.call("POST", "/auth/logout")


if __name__ == "__main__":
    try:
        main()
    except WriteRefused as error:
        console.print(f"[red]{error}[/]")
        sys.exit(2)
    except Refused as refused:
        console.print(f"[red]Horatio refused: {escape(refused.detail)}[/]")
        sys.exit(1)
    except KeyboardInterrupt:
        sys.exit(130)
