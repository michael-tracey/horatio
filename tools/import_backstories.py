#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "requests>=2.31",
#     "rich>=13",
#     "python-dotenv>=1.0",
#     "google-auth>=2.20",
#     "google-auth-oauthlib>=1.2",
# ]
# ///
"""Import a troupe's backstories into Horatio from Google Docs in Drive (#1448).

    uv run tools/import_backstories.py              # pick the troupe from a list
    uv run tools/import_backstories.py --dry-run    # do everything but write
    uv run tools/import_backstories.py --troupe "Lords of the Night"

Settings come from a `.env` beside this script (copy `env-sample`).

**What it does.** Signs in to Horatio as you (your password is never kept), lets you
pick a troupe you staff, and signs in to Google with read-only access to Drive. Then,
for each character at home in the troupe, PCs first and then NPCs, it searches Drive
for Google Docs whose title contains the character's name and lets you pick its short
form and its long form, or skip it. The chosen Docs are exported as Markdown and
joined, the short form first, each under its own heading. If the character has a
backstory already, you see the two side by side and choose to replace it, add the new
text after it, or skip. It is submitted with the version read, so a backstory written
in the meantime is never overwritten. A summary of what was imported, skipped and
failed ends the run.

**Who may import what.** A PC's backstory is imported by the custodian with custodian
access switched on (POST /characters/<id>/backstory/import): its player is told, and it
is not approved by it. An NPC's is saved as its troupe's staff save it.

**--dry-run** reads everything, Drive included, and shows what would change, but
changes nothing in Horatio: every request is a GET but signing in and out, and switching
on custodian access for the sign-in if you ask (which the audit log records).
"""

from __future__ import annotations

import argparse
import contextlib
import os
import re
import sys
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import requests
from dotenv import load_dotenv
from rich.console import Console
from rich.markup import escape
from rich.panel import Panel
from rich.prompt import Confirm, IntPrompt, Prompt
from rich.table import Table
from rich.text import Text

console = Console(stderr=True)

HERE = Path(__file__).resolve().parent
SCOPES = ["https://www.googleapis.com/auth/drive.readonly"]
DRIVE = "https://www.googleapis.com/drive/v3"
GOOGLE_DOC = "application/vnd.google-apps.document"
# horatio.backstories.MAX_LENGTH
MAX_LENGTH = 500_000
SHORT_HEADING = "Short form"
LONG_HEADING = "Long form"
# Words in a name too common to search Drive by.
STOPWORDS = frozenset(
    {"the", "of", "de", "du", "la", "le", "von", "van", "der", "den", "di", "da", "del", "and"}
)
# Paths --dry-run may still send a write to: signing in and out, and switching on
# custodian access for this sign-in, which change no character.
SESSION_PATHS = ("/auth/login", "/auth/second-step", "/auth/logout", "/custodian-access")
CSRF_HEADER = "X-Horatio"
SWITCH_ON = "Switch on custodian access to do that."
SECOND_STEP = "Your Horatio second step: a code from your authenticator app, or a recovery code"
EXAMPLE_HOST = "https://horatio.example.com"
# What Horatio answers for anyone, signed in or not (horatio.app.health).
HEALTH = "/api/health"


# --- the pure parts (tools/tests/test_import_backstories.py) ---------------------------------


def horatio_address(text: str) -> tuple[str, bool]:
    """Horatio's address from one typed or pasted: its scheme, host and port alone, and
    whether anything else was dropped (a path such as /api/auth/login, a query, a
    fragment). The API is reached at <address>/api/..., so a page's address pasted
    whole would send every call to that page. ValueError, saying why, if it isn't an
    http(s) address. One typed without a scheme ("horatio.example.com") is taken as
    https://, or http:// for this machine ("localhost:5173"), and said."""
    text = text.strip()
    assumed = False
    if text and "://" not in text and not text.startswith(("/", "http:", "https:")):
        local = re.match(r"(localhost|127\.0\.0\.1)(:|/|$)", text.lower())
        text = ("http://" if local else "https://") + text
        assumed = True
    parts = urlsplit(text)
    scheme = parts.scheme.lower()
    if scheme not in ("http", "https") or not text.lower().startswith(scheme + "://"):
        raise ValueError(
            f"Give Horatio's address starting with http:// or https://, such as {EXAMPLE_HOST}"
        )
    try:
        host, port = parts.hostname, parts.port
    except ValueError:
        raise ValueError(f"{text} has a port that isn't a number.") from None
    if not host:
        raise ValueError(f"{text} has no host. Give one such as {EXAMPLE_HOST}")
    if ":" in host:  # IPv6
        host = f"[{host}]"
    address = f"{scheme}://{host}" + (f":{port}" if port is not None else "")
    rest = text.split("://", 1)[1][len(parts.netloc) :]
    dropped = assumed or rest not in ("", "/") or "@" in parts.netloc
    return address, dropped


# Letters that don't come apart into a plain letter and an accent.
LETTERS = str.maketrans({"æ": "ae", "œ": "oe", "ø": "o", "ł": "l", "đ": "d", "ð": "d", "þ": "th"})


def normalise(text: str) -> str:
    """Lower case, without accents, every run of anything but letters and digits made
    one space: "Hélène  d'Arcy" is "helene d arcy"."""
    plain = unicodedata.normalize("NFKD", text.casefold().translate(LETTERS))
    plain = "".join(c for c in plain if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^0-9a-z]+", " ", plain).split())


def name_words(name: str) -> list[str]:
    """The words of a name worth searching by, as written (Drive matches accents as
    typed): not "the" or "of", nor one letter. The whole name if none is left."""
    words = [w.strip("'’") for w in re.findall(r"\w[\w'’]*", name)]
    found = [w for w in words if len(w) > 1 and w.casefold() not in STOPWORDS]
    found = list(dict.fromkeys(found))
    return found or ([name.strip()] if name.strip() else [])


def match_score(title: str, name: str) -> int:
    """How well a Doc's title matches a character's name: 3 if it holds the whole name,
    2 if every word of it, 1 if some word of three letters or more, else 0."""
    title_n, name_n = normalise(title), normalise(name)
    if not name_n or not title_n:
        return 0
    if name_n in title_n:
        return 3
    words = [w for w in name_n.split() if w not in STOPWORDS]
    if words and all(w in title_n for w in words):
        return 2
    if any(len(w) >= 3 and w in title_n for w in words):
        return 1
    return 0


def guess_form(title: str) -> str | None:
    """Which form a title says it is, "short" or "long", if it says."""
    words = set(normalise(title).split())
    if words & {"short", "shortform"}:
        return "short"
    if words & {"long", "longform", "full"}:
        return "long"
    return None


def forms_from_titles(docs: Sequence[Doc]) -> tuple[Doc | None, Doc | None] | None:
    """The short and long form, when the titles settle it: no form is claimed by two
    Docs, and either both forms are found (any other Doc, such as a story about the
    character, is left out) or every Doc found says which form it is. None when
    anything is left to judge (two short forms; one form found beside a Doc that says
    neither, which might be the other), so the person is asked."""
    forms = [guess_form(d.name) for d in docs]
    if forms.count("short") > 1 or forms.count("long") > 1:
        return None
    both = "short" in forms and "long" in forms
    if not docs or not (both or None not in forms):
        return None
    by_form = {form: d for form, d in zip(forms, docs, strict=True) if form}
    return by_form.get("short"), by_form.get("long")


def drive_query(words: Sequence[str]) -> str:
    """A Drive search for Google Docs, not in the bin, whose title contains any of the
    words. Drive matches each from the start of a word in the title."""
    terms = []
    for word in words:
        quoted = word.replace("\\", "\\\\").replace("'", "\\'")
        terms.append(f"name contains '{quoted}'")
    query = f"mimeType = '{GOOGLE_DOC}' and trashed = false"
    return f"{query} and ({' or '.join(terms)})" if terms else query


FENCE = re.compile(r"^\s{0,3}(`{3,}|~{3,})")
ATX = re.compile(r"^( {0,3})(#{1,6})(?=\s|$)")


def demote_headings(markdown: str, by: int = 1) -> str:
    """Every ATX heading (`# Title`) `by` levels deeper, to sit under a heading of ours;
    none past six. Code blocks are left alone."""
    lines = markdown.split("\n")
    fence: str | None = None
    for i, line in enumerate(lines):
        opened = FENCE.match(line)
        if fence is not None:
            if opened and opened.group(1)[0] == fence[0] and len(opened.group(1)) >= len(fence):
                fence = None
            continue
        if opened:
            fence = opened.group(1)
            continue
        heading = ATX.match(line)
        if heading:
            level = min(6, len(heading.group(2)) + by)
            lines[i] = heading.group(1) + "#" * level + line[heading.end() :]
    return "\n".join(lines)


# Google Docs' Markdown carries a picture as a reference to a data: URI, often a large
# one: `![][image1]` in the text and `[image1]: <data:image/png;base64,...>` at the end.
EMBEDDED_DEFINITION = re.compile(r"^\[([^\]]+)\]:\s*<?data:[^\n]*$", re.MULTILINE)
INLINE_DATA_IMAGE = re.compile(r"!\[[^\]]*\]\(<?data:[^)]*\)")


def strip_embedded_images(markdown: str) -> tuple[str, int]:
    """The Markdown without pictures carried in it as data: URIs, which Horatio's
    backstory doesn't show and which would use up its length; and how many there were."""
    labels = EMBEDDED_DEFINITION.findall(markdown)
    text = EMBEDDED_DEFINITION.sub("", markdown)
    for label in labels:
        text = re.sub(r"!\[[^\]]*\]\[" + re.escape(label) + r"\]", "", text)
    text, inline = INLINE_DATA_IMAGE.subn("", text)
    count = len(labels) + inline
    # Blank lines left behind, three or more, made two.
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip(), count


# A details table's rows left out: who played it and how to reach them, which Horatio
# knows already and a backstory shouldn't carry, and when it was sent, said instead
# under the form's heading.
LEFT_OUT_ROWS = frozenset(
    {"email", "e mail", "email address", "player", "player name", "character", "character name"}
)
SUBMITTED_ROWS = frozenset({"submitted", "date submitted", "timestamp", "submitted on"})
TABLE_ROW = re.compile(r"^\s*\|")
TABLE_RULE = re.compile(r"^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$")
# A question on a line of its own, all in bold: "**Where were you born?**". A label
# with its answer on the same line ("**Haven:** a garage flat") is left as written.
QUESTION = re.compile(r"^\s*\*\*(?P<text>[^*].*?)\*\*\s*$")


def table_cells(line: str) -> list[str]:
    """A pipe table row's cells, split on each `|` not escaped, without the outer ones."""
    cells = re.split(r"(?<!\\)\|", line.strip())
    if cells and not cells[0].strip():
        cells = cells[1:]
    if cells and not cells[-1].strip():
        cells = cells[:-1]
    return [c.strip() for c in cells]


def unbold(text: str) -> str:
    text = text.strip()
    while text.startswith("**") and text.endswith("**") and len(text) > 4:
        text = text[2:-2].strip()
    return text


def table_as_list(rows: Sequence[str]) -> tuple[list[str], str | None]:
    """A pipe table as a list, since a backstory shows no tables: a two-column row as
    "- **Label:** value", a wider one with its cells joined. Rows saying who played it
    are left out, and those without a value. Also when it was submitted, if it says."""
    items: list[str] = []
    submitted = None
    for row in rows:
        if TABLE_RULE.match(row):
            continue
        cells = table_cells(row)
        if len(cells) == 2:
            label, value = unbold(cells[0]).rstrip(":").strip(), cells[1].strip()
            key = normalise(label)
            if key in SUBMITTED_ROWS:
                submitted = submitted or value or None
                continue
            if key in LEFT_OUT_ROWS or not value:
                continue
            colon = "" if label.endswith(("?", "!", ".")) else ":"
            items.append(f"- **{label}{colon}** {value}")
        elif any(cells):
            items.append("- " + " · ".join(c for c in cells if c))
    return items, submitted


def heading_level(line: str) -> int | None:
    found = ATX.match(line)
    return len(found.group(2)) if found else None


def heading_text(line: str) -> str:
    """A heading's words, without its marks or a colon ending it ("The Basics:")."""
    return ATX.sub("", line, count=1).strip().rstrip("#").strip().rstrip(":").strip()


def tidy_form(markdown: str) -> tuple[str, str | None]:
    """A form's answers made fit for a backstory, and when it was submitted if it says.
    Forms from a Google Form are a title, a table of details, then each question in
    bold with its answer under it, in sections. So:

    - the title (a line just before the first table) goes: the form's heading says it;
    - a table becomes a list (a backstory shows no tables), leaving out who played it
      and their email, and when it was submitted, which is returned instead;
    - each question in bold on a line of its own becomes a heading, a level below its
      section, so staff can give feedback on it; one with no answer goes;
    - a heading that is only a note in brackets becomes that note, in italics;
    - the sections' own headings start at level 1, and one left empty goes.

    Anything else is left as written, so a form of another kind comes through whole."""
    lines = markdown.strip("\n").split("\n")
    nonblank = [i for i, line in enumerate(lines) if line.strip()]
    # The title: the first line, when a table comes next.
    if (
        len(nonblank) >= 2
        and not TABLE_ROW.match(lines[nonblank[0]])
        and TABLE_ROW.match(lines[nonblank[1]])
    ):
        lines[nonblank[0]] = ""

    out: list[str] = []
    submitted = None
    i = 0
    while i < len(lines):
        if TABLE_ROW.match(lines[i]):
            rows = []
            while i < len(lines) and TABLE_ROW.match(lines[i]):
                rows.append(lines[i])
                i += 1
            items, when = table_as_list(rows)
            submitted = submitted or when
            if items:
                out.extend(["", *items, ""])
            continue
        out.append(lines[i])
        i += 1
    lines = out

    # Section headings start at level 1.
    levels = [lvl for line in lines if (lvl := heading_level(line)) is not None]
    shift = min(levels) - 1 if levels else 0

    # Blocks: ("heading", level, text) or ("text", 0, lines), questions made headings.
    blocks: list[tuple[str, int, str]] = []
    section = 0
    for line in lines:
        level = heading_level(line)
        if level is not None:
            text = heading_text(line)
            if re.fullmatch(r"\(.*\)", text):
                blocks.append(("text", 0, f"*{text}*"))
                continue
            section = level - shift
            blocks.append(("heading", section, text))
            continue
        question = QUESTION.match(line)
        if question:
            blocks.append(("question", section + 1, question.group("text").strip()))
            continue
        blocks.append(("text", 0, line.rstrip()))

    # Leave out a question with no answer, and a heading with nothing under it but
    # headings no deeper than it: from the end, so a section of empty questions goes too.
    kept: list[tuple[str, int, str]] = []
    for kind, level, text in reversed(blocks):
        if kind in ("heading", "question"):
            following = next((b for b in kept if b[0] != "text" or b[2].strip()), None)
            empty = following is None or (following[0] != "text" and following[1] <= level)
            if empty:
                continue
            kept.insert(0, ("heading", level, text))
        else:
            kept.insert(0, (kind, level, text))

    written: list[str] = []
    for kind, level, text in kept:
        if kind == "heading":
            hashes = "#" * min(max(level, 1), 6)
            if written and written[-1].strip():
                written.append("")
            written.extend([f"{hashes} {text}", ""])
        else:
            written.append(text)
    tidied = re.sub(r"\n{3,}", "\n\n", "\n".join(written)).strip()
    return tidied, submitted


def join_forms(short: str | None, long: str | None) -> str:
    """One backstory from the short form and the long form: the short first, each
    under its own heading (with when it was submitted, if it says), tidied
    (`tidy_form`), their own headings a level below it. A form not given, or empty,
    is left out with its heading."""
    parts = []
    for heading, text in ((SHORT_HEADING, short), (LONG_HEADING, long)):
        if not text or not text.strip():
            continue
        body, submitted = tidy_form(text)
        if not body and not submitted:
            continue
        top = f"# {heading}" + (f"\n\n*Submitted {submitted}*" if submitted else "")
        parts.append(f"{top}\n\n{demote_headings(body)}".rstrip())
    return "\n\n".join(parts) + "\n" if parts else ""


def combine(existing: str, new: str, how: str) -> str:
    """The backstory to submit: `new` in place of `existing` ("replace"), or after it
    ("append")."""
    if how == "replace" or not existing.strip():
        return new
    if how == "append":
        return f"{existing.rstrip()}\n\n{new}"
    raise ValueError(how)


@dataclass(frozen=True)
class Choice:
    """What was answered when asked for a form: a candidate's index, none, search
    again, or skip the character."""

    kind: str  # "pick", "none", "search", "skip"
    index: int = -1


def parse_choice(answer: str, count: int) -> Choice | None:
    """An answer to "which Doc?": a number from 1 to `count`, 0 or blank for none, "/"
    to search again, "s" to skip the character. None if it is none of those."""
    answer = answer.strip().casefold()
    if answer in ("", "0", "-", "none"):
        return Choice("none")
    if answer in ("/", "search"):
        return Choice("search")
    if answer in ("s", "skip"):
        return Choice("skip")
    if answer.isdigit() and 1 <= int(answer) <= count:
        return Choice("pick", int(answer) - 1)
    return None


# --- Horatio ----------------------------------------------------------------------------------


class Refused(RuntimeError):
    """Horatio said no: the message is its own."""

    def __init__(self, status: int, detail: str) -> None:
        super().__init__(detail)
        self.status = status
        self.detail = detail


class WriteRefused(RuntimeError):
    """A write was asked for during a dry run."""


class SkippedPCs(RuntimeError):
    """Custodian access is off, and PCs are skipped."""


def detail_of(response: requests.Response) -> str:
    try:
        detail = response.json().get("detail")
    except ValueError:
        return response.text[:300] or response.reason
    if isinstance(detail, list):
        return "; ".join(str(d.get("msg", d)) for d in detail)
    return str(detail or response.reason)


class Horatio:
    """Horatio's API, signed in with a session cookie. Every write carries the
    `X-Horatio` header the API asks for (horatio.app.require_csrf_header). In a dry run,
    only signing in and out, and switching on custodian access, may write."""

    def __init__(self, host: str, *, dry_run: bool) -> None:
        self.base = host.rstrip("/") + "/api"
        self.dry_run = dry_run
        self.http = requests.Session()
        self.http.headers["Accept"] = "application/json"
        self.last_status = 0

    def call(self, method: str, path: str, body: Any = None, *, ok: Sequence[int] = ()) -> Any:
        headers = {}
        if method != "GET":
            if self.dry_run and path not in SESSION_PATHS:
                raise WriteRefused(f"Refused {method} {path}: this is a dry run.")
            headers[CSRF_HEADER] = "1"
        response = self.http.request(
            method, self.base + path, json=body, headers=headers, timeout=60
        )
        if response.status_code >= 400 and response.status_code not in ok:
            raise Refused(response.status_code, detail_of(response))
        self.last_status = response.status_code
        return response.json() if response.content else None

    def get(self, path: str) -> Any:
        return self.call("GET", path)

    @staticmethod
    def not_horatio(host: str) -> str | None:
        """Why `host` isn't a Horatio we can reach, or None if it is: Horatio answers
        GET /api/health, signed in or not, with {"status": "ok"}."""
        try:
            response = requests.get(
                host + HEALTH, headers={"Accept": "application/json"}, timeout=20
            )
        except requests.RequestException as error:
            return f"Couldn't reach {host}: {error}"
        try:
            answer = response.json()
        except ValueError:
            answer = None
        if response.status_code == 200 and answer == {"status": "ok"}:
            return None
        return (
            f"{host} isn't Horatio: it didn't answer {HEALTH} as Horatio does."
            f" Give the address you open Horatio at, such as {EXAMPLE_HOST}"
        )

    def sign_in(self, login: str, password: str) -> dict[str, Any]:
        found = self.call("POST", "/auth/login", {"login": login, "password": password})
        if self.last_status != 202:
            return found
        ways = found.get("second_step", [])
        if not set(ways) & {"app", "recovery_code"}:
            raise SystemExit(
                "Your Horatio account's second step is a passkey alone, which this tool"
                " can't give. Add an authenticator app to your account, or use a recovery code."
            )
        while True:
            code = Prompt.ask(SECOND_STEP, console=console)
            try:
                return self.call("POST", "/auth/second-step", {"code": code.strip()})
            except Refused as refused:
                if refused.status == 410:
                    raise SystemExit(refused.detail) from None
                console.print(f"[red]{escape(refused.detail)}[/]")


# --- Google Drive -----------------------------------------------------------------------------


@dataclass(frozen=True)
class Doc:
    id: str
    name: str
    owner: str
    modified: str
    link: str


def google_credentials(client_file: Path, token_file: Path) -> Any:
    """Read-only Drive access, from the cached token, else by signing in in the
    browser with the Desktop client (installed-app flow). The token is cached for the
    next run."""
    from google.auth.exceptions import RefreshError
    from google.auth.transport.requests import Request
    from google.oauth2.credentials import Credentials
    from google_auth_oauthlib.flow import InstalledAppFlow

    creds = None
    if token_file.exists():
        creds = Credentials.from_authorized_user_file(str(token_file), SCOPES)
        if creds.valid:
            return creds
        if creds.expired and creds.refresh_token:
            try:
                creds.refresh(Request())
                save_token(token_file, creds.to_json())
                return creds
            except RefreshError:
                creds = None
    if not client_file.exists():
        raise SystemExit(
            f"No Google client file at {client_file}. Make a Desktop OAuth client and point"
            " GOOGLE_CLIENT_FILE at its JSON: see env-sample."
        )
    console.print("Signing in to Google in your browser, for read-only access to Drive…")
    flow = InstalledAppFlow.from_client_secrets_file(str(client_file), SCOPES)
    creds = flow.run_local_server(port=0, open_browser=True)
    save_token(token_file, creds.to_json())
    return creds


def save_token(token_file: Path, data: str) -> None:
    token_file.write_text(data, encoding="utf-8")
    with contextlib.suppress(OSError):
        token_file.chmod(0o600)


class Drive:
    def __init__(self, creds: Any) -> None:
        from google.auth.transport.requests import AuthorizedSession

        self.http = AuthorizedSession(creds)

    def search(self, words: Sequence[str], limit: int = 100) -> list[Doc]:
        found: list[Doc] = []
        token: str | None = None
        while len(found) < limit:
            params: dict[str, Any] = {
                "q": drive_query(words),
                "fields": "nextPageToken,"
                "files(id,name,modifiedTime,webViewLink,owners(displayName,emailAddress))",
                "pageSize": 100,
                "orderBy": "modifiedTime desc",
                "supportsAllDrives": "true",
                "includeItemsFromAllDrives": "true",
                "corpora": "allDrives",
            }
            if token:
                params["pageToken"] = token
            response = self.http.get(f"{DRIVE}/files", params=params, timeout=60)
            if response.status_code >= 400:
                raise RuntimeError(f"Drive answered {response.status_code}: {response.text[:300]}")
            body = response.json()
            for row in body.get("files", []):
                owners = row.get("owners") or []
                owner = (
                    owners[0].get("displayName") or owners[0].get("emailAddress", "")
                    if owners
                    else "a shared drive"
                )
                found.append(
                    Doc(
                        id=row["id"],
                        name=row.get("name", ""),
                        owner=owner,
                        modified=(row.get("modifiedTime") or "")[:10],
                        link=row.get("webViewLink", ""),
                    )
                )
            token = body.get("nextPageToken")
            if not token:
                break
        return found[:limit]

    def markdown(self, doc: Doc) -> str:
        response = self.http.get(
            f"{DRIVE}/files/{doc.id}/export", params={"mimeType": "text/markdown"}, timeout=120
        )
        if response.status_code >= 400:
            raise RuntimeError(
                f"Drive wouldn't export “{doc.name}”"
                f" ({response.status_code}): {response.text[:200]}"
            )
        response.encoding = "utf-8"
        return response.text


def ranked(docs: Sequence[Doc], name: str) -> list[Doc]:
    """The Docs whose title matches the name, best first, then newest."""
    scored = [(match_score(d.name, name), d) for d in docs]
    scored = [(s, d) for s, d in scored if s > 0]
    scored.sort(key=lambda pair: pair[1].modified, reverse=True)
    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [d for _, d in scored]


# --- the run ----------------------------------------------------------------------------------


@dataclass
class Outcome:
    name: str
    kind: str
    result: str  # imported, would import, skipped, failed
    detail: str = ""


@dataclass
class Run:
    horatio: Horatio
    drive: Drive
    dry_run: bool
    # Ask which Docs are the forms even when their titles settle it.
    ask_forms: bool = False
    outcomes: list[Outcome] = field(default_factory=list[Outcome])
    # None until asked: whether PCs are imported this run.
    pcs: bool | None = None

    def note(self, character: dict[str, Any], result: str, detail: str = "") -> None:
        kind = "PC" if character["kind"] == "pc" else "NPC"
        self.outcomes.append(Outcome(character["character_name"], kind, result, detail))
        colour = {"imported": "green", "would import": "cyan", "skipped": "yellow"}.get(
            result, "red"
        )
        console.print(f"  [{colour}]{result}[/]{': ' + escape(detail) if detail else ''}")

    # --- custodian access, for PCs

    def pcs_allowed(self) -> bool:
        if self.pcs is None:
            self.pcs = custodian_access(
                self.horatio, "A PC's backstory is imported only with it on.", "skip PCs"
            )
        return self.pcs

    # --- one character

    def character(self, character: dict[str, Any]) -> None:
        name = character["character_name"]
        pc = character["kind"] == "pc"
        console.rule(f"[bold]{escape(name)}[/] ({'PC' if pc else 'NPC'})")
        if character.get("retired"):
            self.note(character, "skipped", "retired")
            return
        if pc and not self.pcs_allowed():
            self.note(character, "skipped", "PCs skipped: custodian access is off")
            return
        try:
            current = self.horatio.get(f"/characters/{character['character_id']}/backstory")
        except Refused as refused:
            self.note(character, "failed", f"couldn't read its backstory: {refused.detail}")
            return

        picked = self.pick_docs(name)
        if picked is None:
            self.note(character, "skipped", "no Docs chosen")
            return
        short, long = picked
        texts: dict[str, str | None] = {"short": None, "long": None}
        images = 0
        for form, doc in (("short", short), ("long", long)):
            if doc is None:
                continue
            try:
                texts[form], dropped = strip_embedded_images(self.drive.markdown(doc))
            except (RuntimeError, requests.RequestException) as error:
                self.note(character, "failed", str(error))
                return
            images += dropped
        new = join_forms(texts["short"], texts["long"])
        if not new.strip():
            self.note(character, "skipped", "the chosen Docs are empty")
            return
        if images:
            console.print(f"  [dim]Left out {images} picture(s) carried in the Docs.[/]")

        existing = current.get("text") or ""
        how = "replace"
        if existing.strip():
            if existing.strip() == new.strip():
                self.note(character, "skipped", "already the same")
                return
            how = self.ask_how(existing, new, current.get("version", 0))
            if how == "skip":
                self.note(character, "skipped", "kept the backstory it has")
                return
        text = combine(existing, new, how)
        if len(text) > MAX_LENGTH:
            self.note(
                character,
                "failed",
                f"{len(text):,} characters, over Horatio's {MAX_LENGTH:,}",
            )
            return
        forms = " + ".join(f"“{d.name}”" for d in (short, long) if d is not None)
        done = {"append": "appended", "replace": "replaced"}[how] if existing.strip() else "new"
        what = f"{done}, from {forms}"
        if self.dry_run:
            self.preview(text)
            self.note(character, "would import", f"{what}; {len(text):,} characters")
            return
        try:
            self.submit(character, text, current.get("version", 0))
        except Refused as refused:
            self.note(character, "failed", refused.detail)
            return
        except SkippedPCs:
            self.note(character, "skipped", "PCs skipped: custodian access is off")
            return
        self.note(character, "imported", what)

    def submit(self, character: dict[str, Any], text: str, version: int) -> None:
        """A PC's as the custodian's import; an NPC's as its staff save it."""
        path = f"/characters/{character['character_id']}/backstory"
        body = {"text": text, "version": version}
        if character["kind"] != "pc":
            self.horatio.call("PUT", path, body)
            return
        try:
            self.horatio.call("POST", f"{path}/import", body)
        except Refused as refused:
            if refused.detail != SWITCH_ON:
                raise
            # Custodian access timed out or was switched off since: ask again, once.
            console.print("[yellow]Custodian access has ended.[/]")
            self.pcs = None
            if not self.pcs_allowed():
                raise SkippedPCs from None
            self.horatio.call("POST", f"{path}/import", body)

    def pick_docs(self, name: str) -> tuple[Doc | None, Doc | None] | None:
        """The short and long form chosen, or None to skip the character."""
        words, matching = name_words(name), name
        while True:
            with console.status(f"Searching Drive for {escape(' or '.join(words))}…"):
                found = self.drive.search(words)
            docs = ranked(found, matching) if matching == name else found
            if not docs:
                console.print(f"  No Google Docs found for {escape(' or '.join(words))}.")
                again = Prompt.ask(
                    "  Search with other words (blank to skip)", default="", console=console
                )
                if not again.strip():
                    return None
                words, matching = name_words(again), again
                continue
            self.show_docs(docs)
            settled = None if self.ask_forms else forms_from_titles(docs)
            if settled is not None:
                for label, doc in zip(("Short form", "Long form"), settled, strict=True):
                    shown = f"#{docs.index(doc) + 1} {doc.name}" if doc else "none"
                    console.print(f"  {label}: {escape(shown)} [dim](from its title)[/]")
                return settled
            short = self.ask_form("Short form", docs, "short")
            if short.kind == "search":
                words, matching = self.ask_words(name)
                continue
            if short.kind == "skip":
                return None
            long = self.ask_form("Long form", docs, "long")
            if long.kind == "search":
                words, matching = self.ask_words(name)
                continue
            if long.kind == "skip":
                return None
            chosen = (
                docs[short.index] if short.kind == "pick" else None,
                docs[long.index] if long.kind == "pick" else None,
            )
            if chosen == (None, None):
                return None
            return chosen

    def ask_words(self, name: str) -> tuple[list[str], str]:
        again = Prompt.ask("  Search Drive for", default=name, console=console)
        return name_words(again), again

    def show_docs(self, docs: Sequence[Doc]) -> None:
        table = Table(show_lines=False, pad_edge=False)
        table.add_column("#", justify="right", style="bold cyan")
        table.add_column("Title")
        table.add_column("Form", style="dim")
        table.add_column("Owner", style="dim")
        table.add_column("Modified", style="dim")
        table.add_column("Link", style="dim", overflow="fold")
        for number, doc in enumerate(docs, 1):
            table.add_row(
                str(number),
                Text(doc.name),
                guess_form(doc.name) or "",
                Text(doc.owner),
                doc.modified,
                Text(doc.link, style=f"link {doc.link}" if doc.link else ""),
            )
        console.print(table)

    def ask_form(self, label: str, docs: Sequence[Doc], form: str) -> Choice:
        guessed = next((i for i, d in enumerate(docs) if guess_form(d.name) == form), None)
        default = str(guessed + 1) if guessed is not None else "0"
        while True:
            answer = Prompt.ask(
                f"  {label}: a number, 0 for none, / to search again, s to skip the character",
                default=default,
                console=console,
            )
            choice = parse_choice(answer, len(docs))
            if choice is not None:
                return choice
            console.print("  [red]Give a number from the list, 0, / or s.[/]")

    def ask_how(self, existing: str, new: str, version: int) -> str:
        table = Table(show_header=True, expand=True)
        table.add_column(f"In Horatio now (version {version}, {len(existing):,} characters)")
        table.add_column(f"From Google Docs ({len(new):,} characters)")
        table.add_row(Text(clipped(existing)), Text(clipped(new)))
        console.print(table)
        answer = Prompt.ask(
            "  It has a backstory already. Replace it, append the new text after it, or skip?",
            choices=["replace", "append", "skip"],
            default="skip",
            console=console,
        )
        return answer

    def preview(self, text: str) -> None:
        console.print(Panel(Text(clipped(text, 12)), title="Would submit", expand=False))

    def summary(self) -> None:
        table = Table(title="Backstories" + (" (dry run: nothing written)" if self.dry_run else ""))
        table.add_column("Character")
        table.add_column("", style="dim")
        table.add_column("Result")
        table.add_column("Why / how", overflow="fold")
        colours = {"imported": "green", "would import": "cyan", "skipped": "yellow"}
        for o in self.outcomes:
            table.add_row(
                Text(o.name),
                o.kind,
                f"[{colours.get(o.result, 'red')}]{o.result}[/]",
                Text(o.detail),
            )
        console.print(table)
        counts: dict[str, int] = {}
        for o in self.outcomes:
            counts[o.result] = counts.get(o.result, 0) + 1
        console.print(", ".join(f"{n} {r}" for r, n in counts.items()) or "Nothing done.")


def sentence(text: str) -> str:
    """`text` with its first letter a capital, and the rest as it is ("PCs" stays)."""
    return text[:1].upper() + text[1:]


def clipped(text: str, lines: int = 30) -> str:
    kept = text.strip().split("\n")
    if len(kept) <= lines:
        return "\n".join(kept)
    return "\n".join(kept[:lines]) + f"\n… {len(kept) - lines} more lines"


# --- custodian access ---------------------------------------------------------------------------


def custodian_access(
    horatio: Horatio,
    why: str,
    instead: str | None = None,
    reason: str = "Importing backstories from Google Docs",
) -> bool:
    """Whether custodian access is on for this sign-in, offering to switch it on if it
    is off: with a reason (offered as `reason`) and the second step (or, with none, the
    password), as the app asks. False if it stays off, or they aren't the custodian.
    tools/import_locations.py asks it too."""
    state = horatio.get("/custodian-access")
    if state is None:
        console.print(f"[yellow]You aren't the custodian.[/] {escape(why)}")
        return False
    if state.get("on"):
        return True
    console.print(f"[yellow]Custodian access is off.[/] {escape(why)}")
    ways = state.get("second_step") or []
    can_switch = not ways or bool(set(ways) & {"app", "recovery_code"})
    choices = (["on"] if can_switch else []) + (["skip"] if instead else []) + ["quit"]
    offer = ["switch it on now"] if can_switch else []
    offer += [instead] if instead else []
    answer = Prompt.ask(
        sentence(" or ".join([*offer, "quit"])) + "?",
        choices=choices,
        default=choices[0],
        console=console,
    )
    if answer == "quit":
        raise KeyboardInterrupt
    if answer == "skip":
        return False
    given = Prompt.ask("Why (for the audit log)", default=reason, console=console)
    body: dict[str, Any] = {"reason": given}
    if ways:
        body["code"] = Prompt.ask(SECOND_STEP, console=console).strip()
    else:
        body["password"] = Prompt.ask("Your Horatio password", password=True, console=console)
    try:
        horatio.call("POST", "/custodian-access", body)
    except Refused as refused:
        console.print(f"[red]Not switched on: {escape(refused.detail)}[/]")
        return False
    console.print("[green]Custodian access is on[/] for an hour from its last use.")
    return True


# --- choosing the troupe and its characters ---------------------------------------------------

ROLE_NAMES = {
    "lead_storyteller": "Lead storyteller",
    "storyteller": "Storyteller",
    "assistant_storyteller": "Assistant storyteller",
    "narrator": "Narrator",
}


def choose_troupe(horatio: Horatio, me: dict[str, Any], given: str | None) -> dict[str, Any]:
    troupes = horatio.get("/troupes")
    if not me.get("is_custodian"):
        troupes = [t for t in troupes if t.get("my_role")]
    if not troupes:
        raise SystemExit("You don't staff any troupe.")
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
    table = Table(title="Troupes")
    table.add_column("#", justify="right", style="bold cyan")
    table.add_column("Name")
    table.add_column("Your role", style="dim")
    for number, troupe in enumerate(troupes, 1):
        role = ROLE_NAMES.get(troupe.get("my_role") or "", "Custodian")
        table.add_row(str(number), Text(troupe["name"]), role)
    console.print(table)
    number = IntPrompt.ask(
        "Import backstories for which troupe?",
        choices=[str(n) for n in range(1, len(troupes) + 1)],
        show_choices=False,
        console=console,
    )
    return troupes[number - 1]


def characters_of(
    horatio: Horatio, troupe: dict[str, Any], me: dict[str, Any]
) -> list[dict[str, Any]]:
    """The troupe's characters at home there, PCs first and then NPCs, by name.
    Visitors' backstories belong to their home troupes. The custodian who isn't its
    staff reads them with custodian access on."""
    path = f"/troupes/{troupe['id']}/characters"
    try:
        roster = horatio.get(path)
    except Refused as refused:
        if refused.status != 403 or not me.get("is_custodian"):
            raise SystemExit(f"Couldn't read the troupe's characters: {refused.detail}") from None
        if not custodian_access(
            horatio, "You aren't staff here, so reading its characters needs it on."
        ):
            raise SystemExit("Stopped: the troupe's characters can't be read.") from None
        roster = horatio.get(path)
    home = [c for c in roster if c.get("home") or c.get("kind") == "npc"]
    return sorted(home, key=lambda c: (c["kind"] != "pc", c["character_name"].casefold()))


# --- main -------------------------------------------------------------------------------------


def choose_host(given: str | None, default: str) -> str:
    """Horatio's address, from --host or asked, trimmed to scheme, host and port, and
    checked to be a Horatio before any password is asked. Asked again if it isn't;
    a --host that isn't stops the run."""
    while True:
        text = given or Prompt.ask("Horatio address", default=default, console=console)
        try:
            host, dropped = horatio_address(text)
        except ValueError as error:
            problem = str(error)
        else:
            if dropped:
                console.print(f"Using [bold]{escape(host)}[/] (you gave {escape(text.strip())})")
            problem = Horatio.not_horatio(host)
            if problem is None:
                return host
        if given:
            raise SystemExit(problem)
        console.print(f"[red]{escape(problem)}[/]")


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
            os.environ.get("GOOGLE_TOKEN_FILE") or HERE / ".google-token.json"
        ).expanduser()


def main() -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument(
        "--dry-run", action="store_true", help="read everything, change no backstory"
    )
    parser.add_argument(
        "--ask-forms",
        action="store_true",
        help="ask which Docs are the short and long form even when their titles say",
    )
    parser.add_argument("--troupe", help="the troupe's id, name or abbreviation")
    parser.add_argument("--host", help="Horatio's address, such as https://horatio.example.com")
    args = parser.parse_args()
    settings = Settings()

    if args.dry_run:
        console.print("[cyan]Dry run:[/] nothing will be written to Horatio.")
    host = choose_host(args.host, settings.host)
    horatio = Horatio(host, dry_run=args.dry_run)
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

    troupe = choose_troupe(horatio, me, args.troupe)
    characters = characters_of(horatio, troupe, me)
    pcs = sum(1 for c in characters if c["kind"] == "pc")
    console.print(
        f"[bold]{escape(troupe['name'])}[/]: {pcs} PCs and {len(characters) - pcs} NPCs at home."
    )
    if not characters:
        return

    drive = Drive(google_credentials(settings.client_file, settings.token_file))
    run = Run(horatio, drive, args.dry_run, ask_forms=args.ask_forms)
    try:
        for character in characters:
            run.character(character)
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
    except KeyboardInterrupt:
        sys.exit(130)
