#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "requests>=2.31",
#     "rich>=13",
#     "python-dotenv>=1.0",
# ]
# ///
"""Export one troupe from Yorick's Parse server, read-only, as a bundle for Horatio.

    uv run tools/export_troupe.py                # pick the troupe from a list
    uv run tools/export_troupe.py --troupe ID    # or name it
    uv run tools/export_troupe.py --pictures     # also download portrait originals

Settings come from a `.env` beside this script (copy `env-sample`).

**Read-only, by construction.** Every request goes through `ReadOnlySession`, which
refuses any method but GET before it reaches the network. Parse's "POST with
_method=GET" trick is not used either. Use the server's read-only master key where it
has one: then the server refuses writes as well.

**What it writes**, in EXPORT_DIR/<troupe>-<timestamp>/ and zipped beside it:

    manifest.json             troupe id and name, when, server, counts, what each file is
    Troupe.jsonl              the troupe (one line), its TroupePortrait in TroupePortrait.jsonl
    _Role.jsonl               its LST_/AST_/Narrator_ roles
    staff.jsonl               {role, title, user objectId} for each member of each role
    Vampire.jsonl             its characters (every venue: see `type`)
    _User.jsonl               owners and staff: username, email, realname (no auth data)
    SimpleTrait.jsonl         every trait row the characters own
    VampireCreation.jsonl     creation records
    ExperienceNotation.jsonl  XP history
    VampireChange.jsonl       the change log
    VampireApproval.jsonl     approvals of changes
    LongText.jsonl            long texts (extended print text and the like)
    CharacterPortrait.jsonl   portrait rows; with --pictures, the originals under pictures/

Each line is the row as Parse's REST API returns it (objectId, createdAt, ACL,
pointers as {"__type": "Pointer", ...}). Nothing is renamed: mapping is Horatio's job.

**The bundle is private.** It holds players' emails. Keep it off shared drives and
delete it once imported.

Not exported: ExperienceNotation's `changes` relation (which notation a change was
spent under; one query per notation), and the global reference classes (Description,
ChangeType, the rule tables), which are the same for every troupe: pass --reference for
those.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import time
import zipfile
from collections import Counter
from collections.abc import Callable, Iterable, Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import requests
from dotenv import load_dotenv
from rich.console import Console
from rich.progress import BarColumn, Progress, SpinnerColumn, TextColumn, TimeElapsedColumn
from rich.prompt import IntPrompt
from rich.table import Table

console = Console(stderr=True)

PAGE = 1000  # Parse's largest page
IN_CHUNK = 40  # character pointers per `$in` query, to keep the URL short
STAFF_TITLES = ("LST", "AST", "Narrator")  # cloud/Troupe.js title_options
USER_KEYS = "username,email,realname,emailVerified,createdAt,updatedAt"
# Classes whose rows point at a character through `owner`.
OWNED = (
    "SimpleTrait",
    "VampireCreation",
    "ExperienceNotation",
    "VampireChange",
    "VampireApproval",
    "LongText",
)
REFERENCE = (
    "Description",
    "ChangeType",
    "CategoryProperties",
    "bnsmetv1_ClanRule",
    "bnsmetv1_ElderDisciplineRule",
    "bnsmetv1_RitualRule",
    "bnsmetv1_TechniqueRule",
)
SCHEMA_VERSION = 1


# --- talking to Parse, read-only ------------------------------------------------------------


class WriteRefused(RuntimeError):
    """Something asked for a method other than GET."""


class ReadOnlySession(requests.Session):
    """A requests session that only ever sends GET."""

    def request(self, method: str | bytes, url: str | bytes, *args: Any, **kwargs: Any):  # type: ignore[override]
        verb = method.decode() if isinstance(method, bytes) else method
        if verb.upper() != "GET":
            raise WriteRefused(f"Refused {verb} {url}: this exporter only reads.")
        params = kwargs.get("params") or {}
        if isinstance(params, dict) and "_method" in params:
            raise WriteRefused("Refused a _method override: this exporter only reads.")
        return super().request("GET", url, *args, **kwargs)


def login(server_url: str, app_id: str, rest_key: str | None, username: str, password: str) -> str:
    """Sign in as the user and return a session token. This is the one POST the exporter
    makes, and only to authenticate; every data request afterwards is a GET. The password
    goes in the request body, never the URL."""
    headers = {
        "X-Parse-Application-Id": app_id,
        "X-Parse-Revocable-Session": "1",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    if rest_key:
        headers["X-Parse-REST-API-Key"] = rest_key
    # A plain session, as this is the sole non-GET call; data reads use ReadOnlySession.
    response = requests.post(
        server_url.rstrip("/") + "/login",
        headers=headers,
        data=json.dumps({"username": username, "password": password}),
        timeout=60,
    )
    if response.status_code >= 400:
        raise SystemExit(
            f"Sign-in failed ({response.status_code}): {response.json().get('error', response.text[:200])}"
        )
    token = response.json().get("sessionToken")
    if not token:
        raise SystemExit("Sign-in returned no session token.")
    return token


class Parse:
    def __init__(
        self,
        server_url: str,
        app_id: str,
        *,
        key: str | None = None,
        session_token: str | None = None,
        rest_key: str | None = None,
    ) -> None:
        if not (key or session_token):
            raise ValueError("A master key or a session token is required.")
        self.base = server_url.rstrip("/")
        self.master = bool(key)
        self.http = ReadOnlySession()
        self.http.headers.update(
            {"X-Parse-Application-Id": app_id, "Accept": "application/json"}
        )
        if key:
            self.http.headers["X-Parse-Master-Key"] = key
        if session_token:
            self.http.headers["X-Parse-Session-Token"] = session_token
        if rest_key:
            self.http.headers["X-Parse-REST-API-Key"] = rest_key

    def path_for(self, class_name: str) -> str:
        # _User and _Role have their own endpoints.
        return {"_User": "/users", "_Role": "/roles"}.get(class_name, f"/classes/{class_name}")

    def get(self, path: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        for attempt in range(6):
            try:
                response = self.http.get(self.base + path, params=params, timeout=60)
            except requests.ConnectionError:
                if attempt == 5:
                    raise
                time.sleep(2**attempt)
                continue
            if response.status_code in (429, 500, 502, 503, 504) and attempt < 5:
                time.sleep(2**attempt)
                continue
            if response.status_code >= 400:
                raise SystemExit(
                    f"Parse answered {response.status_code} for {path}: {response.text[:300]}"
                )
            return response.json()
        raise AssertionError("unreachable")

    def count(self, class_name: str, where: dict[str, Any]) -> int:
        body = self.get(
            self.path_for(class_name),
            {"where": json.dumps(where), "count": 1, "limit": 0},
        )
        return int(body.get("count", 0))

    def each(
        self,
        class_name: str,
        where: dict[str, Any] | None = None,
        *,
        keys: str | None = None,
        include: str | None = None,
    ) -> Iterator[dict[str, Any]]:
        """Every row matching `where`, paged by objectId (no `skip`, so no 10,000 cap)."""
        last: str | None = None
        while True:
            page_where = dict(where or {})
            if last is not None:
                # Keep any objectId constraint already there (an `$in` of ids).
                existing = page_where.get("objectId")
                page_where["objectId"] = (
                    {**existing, "$gt": last} if isinstance(existing, dict) else {"$gt": last}
                )
            params: dict[str, Any] = {
                "where": json.dumps(page_where),
                "order": "objectId",
                "limit": PAGE,
            }
            if keys:
                params["keys"] = keys
            if include:
                params["include"] = include
            rows = self.get(self.path_for(class_name), params).get("results", [])
            yield from rows
            if len(rows) < PAGE:
                return
            last = rows[-1]["objectId"]

    def download(self, url: str, to: Path) -> None:
        # File URLs may be on another host (S3 and the like); the same session, so still GET-only.
        with self.http.get(url, stream=True, timeout=120) as response:
            response.raise_for_status()
            to.parent.mkdir(parents=True, exist_ok=True)
            with to.open("wb") as out:
                for chunk in response.iter_content(1 << 16):
                    out.write(chunk)


def pointer(class_name: str, object_id: str) -> dict[str, str]:
    return {"__type": "Pointer", "className": class_name, "objectId": object_id}


def chunks(items: list[str], size: int) -> Iterator[list[str]]:
    for start in range(0, len(items), size):
        yield items[start : start + size]


# --- picking the troupe -----------------------------------------------------------------------


def list_troupes(parse: Parse) -> list[dict[str, Any]]:
    with console.status("Reading troupes…"):
        troupes = list(parse.each("Troupe", keys="name,shortname,location"))
        for troupe in troupes:
            troupe["_characters"] = parse.count(
                "Vampire", {"troupes": pointer("Troupe", troupe["objectId"])}
            )
    troupes.sort(key=lambda t: (t.get("name") or "").casefold())
    return troupes


def choose_troupe(parse: Parse, given: str | None) -> dict[str, Any]:
    troupes = list_troupes(parse)
    if not troupes:
        raise SystemExit("The server has no troupes (or the key can't read them).")
    if given:
        found = [
            t
            for t in troupes
            if given in (t["objectId"], t.get("shortname"))
            or (t.get("name") or "").casefold() == given.casefold()
        ]
        if len(found) != 1:
            raise SystemExit(f"No single troupe matches {given!r}.")
        return found[0]

    table = Table(title="Troupes on the server", show_lines=False)
    table.add_column("#", justify="right", style="bold cyan")
    table.add_column("Name")
    table.add_column("Short name", style="dim")
    table.add_column("Location", style="dim")
    table.add_column("Characters", justify="right")
    table.add_column("objectId", style="dim")
    for number, troupe in enumerate(troupes, 1):
        table.add_row(
            str(number),
            troupe.get("name") or "(no name)",
            troupe.get("shortname") or "",
            troupe.get("location") or "",
            str(troupe["_characters"]),
            troupe["objectId"],
        )
    console.print(table)
    number = IntPrompt.ask(
        "Export which troupe?",
        choices=[str(n) for n in range(1, len(troupes) + 1)],
        show_choices=False,
        console=console,
    )
    return troupes[number - 1]


# --- writing the bundle -----------------------------------------------------------------------


class Writer:
    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self.counts: Counter[str] = Counter()

    def write(self, name: str, rows: Iterable[dict[str, Any]], tick: Callable[[], None] | None = None) -> list[dict[str, Any]]:
        kept: list[dict[str, Any]] = []
        with (self.folder / f"{name}.jsonl").open("a", encoding="utf-8") as out:
            for row in rows:
                out.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")
                kept.append(row)
                self.counts[name] += 1
                if tick:
                    tick()
        return kept


def slug(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "-", text).strip("-") or "troupe"


def export(parse: Parse, troupe: dict[str, Any], out_root: Path, *, pictures: bool, reference: bool) -> Path:
    troupe_id = troupe["objectId"]
    started = datetime.now(UTC)
    name = troupe.get("shortname") or troupe.get("name") or troupe_id
    folder = out_root / f"{slug(name)}-{started:%Y%m%d-%H%M%S}"
    folder.mkdir(parents=True)
    writer = Writer(folder)
    troupe_ptr = pointer("Troupe", troupe_id)

    progress = Progress(
        SpinnerColumn(),
        TextColumn("{task.description}"),
        BarColumn(),
        TextColumn("{task.completed:,} rows"),
        TimeElapsedColumn(),
        console=console,
    )
    with progress:
        def step(description: str) -> tuple[Callable[[], None], int]:
            task = progress.add_task(description, total=None)
            return (lambda: progress.advance(task)), task

        # 1. The troupe and its portrait.
        tick, _ = step("Troupe")
        full = parse.get(f"/classes/Troupe/{troupe_id}", {"include": "portrait"})
        portrait = full.get("portrait")
        if isinstance(portrait, dict) and portrait.get("__type") == "Object":
            writer.write("TroupePortrait", [portrait], tick)
            full["portrait"] = pointer("TroupePortrait", portrait["objectId"])
        writer.write("Troupe", [full], tick)

        # 2. Staff: the troupe's roles and their users.
        tick, _ = step("Staff roles")
        role_names = [f"{title}_{troupe_id}" for title in STAFF_TITLES]
        roles = writer.write("_Role", parse.each("_Role", {"name": {"$in": role_names}}), tick)
        user_ids: set[str] = set()
        staff_rows = []
        for role in roles:
            title = role["name"].split("_", 1)[0]
            related = {"$relatedTo": {"object": pointer("_Role", role["objectId"]), "key": "users"}}
            for user in parse.each("_User", related, keys="objectId"):
                staff_rows.append({"role": role["name"], "title": title, "user": user["objectId"]})
                user_ids.add(user["objectId"])
        writer.write("staff", staff_rows, tick)

        # 3. The characters, with their portraits inline.
        tick, _ = step("Characters (Vampire)")
        characters = []
        for row in parse.each("Vampire", {"troupes": troupe_ptr}, include="portrait"):
            portrait = row.get("portrait")
            if isinstance(portrait, dict) and portrait.get("__type") == "Object":
                writer.write("CharacterPortrait", [portrait])
                row["portrait"] = pointer("CharacterPortrait", portrait["objectId"])
            owner = row.get("owner")
            if isinstance(owner, dict) and owner.get("objectId"):
                user_ids.add(owner["objectId"])
            characters.append(row)
        writer.write("Vampire", characters, tick)
        character_ids = [c["objectId"] for c in characters]

        # 4. The people: owners and staff, without auth data.
        tick, _ = step("Users")
        for ids in chunks(sorted(user_ids), IN_CHUNK * 2):
            writer.write("_User", parse.each("_User", {"objectId": {"$in": ids}}, keys=USER_KEYS), tick)

        # 5. Everything the characters own.
        for class_name in OWNED:
            tick, _ = step(class_name)
            for ids in chunks(character_ids, IN_CHUNK):
                where = {"owner": {"$in": [pointer("Vampire", i) for i in ids]}}
                writer.write(class_name, parse.each(class_name, where), tick)

        # 6. Global reference data, if asked.
        if reference:
            for class_name in REFERENCE:
                tick, _ = step(f"Reference: {class_name}")
                writer.write(class_name, parse.each(class_name), tick)

        # 7. Portrait originals, if asked.
        downloaded = 0
        if pictures:
            tick, _ = step("Portrait originals")
            for file_name in ("CharacterPortrait", "TroupePortrait"):
                path = folder / f"{file_name}.jsonl"
                if not path.exists():
                    continue
                for line in path.read_text(encoding="utf-8").splitlines():
                    row = json.loads(line)
                    original = row.get("original") or {}
                    url = original.get("url")
                    if not url:
                        continue
                    suffix = Path(urlparse(url).path).suffix or ".jpg"
                    parse.download(url, folder / "pictures" / file_name / f"{row['objectId']}{suffix}")
                    downloaded += 1
                    tick()

    types = Counter(c.get("type") or "(none)" for c in characters)
    states = Counter(c.get("state") or "(none)" for c in characters)
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "source": "yorick-parse",
        "exported_at": started.isoformat(),
        "finished_at": datetime.now(UTC).isoformat(),
        "server": parse.base,
        "troupe": {
            "objectId": troupe_id,
            "name": troupe.get("name"),
            "shortname": troupe.get("shortname"),
        },
        "counts": dict(sorted(writer.counts.items())),
        "character_types": dict(types),
        "character_states": dict(states),
        "pictures_downloaded": downloaded,
        "files": {
            "staff.jsonl": "one line per role member: role name, title (LST/AST/Narrator), user objectId",
            "*.jsonl": "one Parse row per line, as the REST API returns it",
            "pictures/": "portrait originals by row objectId, with --pictures",
        },
        "private": "Holds players' emails. Delete once imported.",
    }
    (folder / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    archive = folder.with_suffix(".zip")
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as zipped:
        for path in sorted(folder.rglob("*")):
            if path.is_file():
                zipped.write(path, path.relative_to(folder.parent))
    return archive


# --- main -------------------------------------------------------------------------------------


class Settings:
    def __init__(self) -> None:
        here = Path(__file__).resolve().parent
        load_dotenv(here / ".env")
        load_dotenv()  # and one in the current folder, if any
        self.server = os.environ.get("PARSE_SERVER_URL") or ""
        self.app_id = os.environ.get("PARSE_APP_ID") or ""
        self.read_only_key = os.environ.get("PARSE_READ_ONLY_MASTER_KEY") or None
        self.master_key = os.environ.get("PARSE_MASTER_KEY") or None
        self.rest_key = os.environ.get("PARSE_REST_API_KEY") or None
        self.username = os.environ.get("PARSE_USERNAME") or None
        self.password = os.environ.get("PARSE_PASSWORD") or None
        self.out = Path(os.environ.get("EXPORT_DIR") or here / "exports").expanduser()

        missing = [k for k in ("PARSE_SERVER_URL", "PARSE_APP_ID") if not os.environ.get(k)]
        self.key = self.read_only_key or self.master_key
        if not self.key and not (self.username and self.password):
            missing.append(
                "a key (PARSE_READ_ONLY_MASTER_KEY or PARSE_MASTER_KEY) or"
                " a sign-in (PARSE_USERNAME and PARSE_PASSWORD)"
            )
        if missing:
            raise SystemExit(f"Missing in .env: {', '.join(missing)}. See env-sample.")

    def connect(self) -> Parse:
        # A key wins if present; otherwise sign in as the user.
        if self.key:
            if not self.read_only_key:
                console.print(
                    "[yellow]Using the full master key.[/] This script still sends only GETs,"
                    " but the server won't refuse writes for it. A read-only master key is safer."
                )
            return Parse(self.server, self.app_id, key=self.key, rest_key=self.rest_key)
        console.print(f"Signing in as [bold]{self.username}[/]…")
        token = login(self.server, self.app_id, self.rest_key, self.username or "", self.password or "")
        console.print(
            "[yellow]Signed in as a user, not with a master key.[/] You'll get exactly what your"
            " account may read: everything if it holds the Administrator role, otherwise only your"
            " own characters and the troupes you're staff on. Player emails may be hidden, which"
            " weakens player matching. If a troupe comes back short, ask whoever runs the Parse"
            " server for a read-only master key."
        )
        return Parse(self.server, self.app_id, session_token=token, rest_key=self.rest_key)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--troupe", help="objectId, short name or name; omit to pick from a list")
    parser.add_argument("--pictures", action="store_true", help="download portrait originals")
    parser.add_argument("--reference", action="store_true", help="also export global reference classes")
    parser.add_argument("--keep-folder", action="store_true", help="keep the unzipped folder beside the zip")
    args = parser.parse_args()

    config = Settings()
    parse = config.connect()
    out_root = config.out
    troupe = choose_troupe(parse, args.troupe)
    console.print(
        f"Exporting [bold]{troupe.get('name')}[/] ({troupe['objectId']}),"
        f" {troupe['_characters']} characters."
    )
    archive = export(parse, troupe, out_root, pictures=args.pictures, reference=args.reference)
    if not args.keep_folder:
        shutil.rmtree(archive.with_suffix(""), ignore_errors=True)

    manifest = json.loads(zipfile.ZipFile(archive).read(f"{archive.stem}/manifest.json"))
    summary = Table(title="Exported", show_header=False)
    for name, count in manifest["counts"].items():
        summary.add_row(name, f"{count:,}")
    console.print(summary)
    console.print(f"[green]Wrote[/] {archive}")
    console.print("[dim]It holds players' emails: keep it private and delete it once imported.[/]")


if __name__ == "__main__":
    try:
        main()
    except WriteRefused as error:
        console.print(f"[red]{error}[/]")
        sys.exit(2)
    except KeyboardInterrupt:
        sys.exit(130)
