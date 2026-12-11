"""Reading a troupe's bundle exported from Yorick's database (issue #1386), the second
way to bring a troupe across from Yorick beside its Print Characters page
(horatio.yorick_print).

`tools/export_troupe.py` writes the bundle, on the custodian's own computer, from
Yorick's Parse server: a zip of one folder holding `manifest.json` and one `.jsonl`
file for each Parse class (one row a line, as Parse's REST API returns it), with
portrait originals under `pictures/` where asked for. Nothing in it is renamed: this
module reads it as Yorick has it.

Each character is read into a PrintedCharacter, as the Print Characters page would
print it (Yorick's own print layout, `SECTIONS`), so the same names table
(horatio.yorick_names) matches it and the same import (horatio.import_yorick_print)
makes it an NPC of the troupe, under the same Yorick id. Its database says more than
the page does, and that comes too:

- **its free dots**, each trait's `free_value`, put straight on its traits instead of
  fitted (`PrintedCharacter.free`);
- **its extra in-clan disciplines**, `extra_in_clan_disciplines`, instead of an
  "In clan:" line in its notes;
- **its player**, by their email in Yorick, to give it to the player with an account
  here under that email (`Owner`);
- **its XP**: what Yorick says is unspent is carried over when it is given, and its
  XP history and change log are kept in its log (`Notation`, `Change`);
- **its portrait**, the original rather than a thumbnail, where the bundle has it.

Only Yorick's vampires are read as characters: Yorick's other kinds are counted for
the report.

**A bundle is never held in memory whole** (#1406). A troupe's runs to tens of MB of
rows, many times that as Python objects, which ran the API out of memory. The upload
is only looked over, a row at a time (`look_over`); the dry run and the import put its
rows in a temporary SQLite database on disk (`Index`), and read each character's from
there as they come to it (`open_bundle`).

The bundle holds players' emails and real names: it is kept as the page is
(horatio.yorick_imports) and never shown but to the custodian.
"""

import json
import shutil
import sqlite3
import zipfile
from collections import Counter
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import Any

from horatio.nul_text import without_nul
from horatio.yorick_print import Attribute, Line, PrintedCharacter, read_line, split_label

SCHEMA_VERSION = 1
SOURCE = "yorick-parse"
MANIFEST = "manifest.json"
DATA_SUFFIXES = (".jsonl", ".json")
IMAGE_SUFFIXES = (".jpg", ".jpeg", ".png", ".gif", ".webp")
# Yorick's characters of the kind Horatio imports: its vampires. Rows from before
# Yorick had other kinds have no type.
VAMPIRE_TYPES = ("Vampire", "", None)

# Yorick's print layout for a vampire (CharacterPrintView.js): each heading of the
# printed sheet, the character's list it prints, and how it prints a line of it
# (`format`: 0 the name alone, 1 "Name xN: detail", 4 "Name (N, detail)").
SECTIONS: tuple[tuple[str, str, int], ...] = (
    ("Backgrounds", "backgrounds", 1),
    ("Haven", "haven_specializations", 1),
    ("Influences: The Elite", "influence_elite_specializations", 1),
    ("Influences: The Underworld", "influence_underworld_specializations", 1),
    ("Contacts", "contacts_specializations", 1),
    ("Sabbat Rituals", "sabbat_rituals", 1),
    ("Allies", "allies_specializations", 1),
    ("Disciplines", "disciplines", 1),
    ("Techniques", "techniques", 0),
    ("Elder Disciplines", "elder_disciplines", 0),
    ("Luminary Disciplines", "luminary_disciplines", 0),
    ("Merits", "merits", 4),
    ("Flaws", "flaws", 4),
    ("Status", "status_traits", 4),
    ("Lores", "lore_specializations", 0),
    ("Academics", "academics_specializations", 0),
    ("Rituals", "rituals", 0),
    ("Languages", "linguistics_specializations", 0),
    ("Drive", "drive_specializations", 0),
    ("Texts", "vampiric_texts", 0),
)
# The printed headings whose lines are "Name (points, detail)" (horatio.yorick_print).
POINTS = {"Merits", "Flaws", "Status"}
# The sheet's top bars, as printed: the heading, and the character's field.
IDENTITY = (
    ("Clan", "clan"),
    ("Archetype", "archetype"),
    ("Antecedence", "antecedence"),
    ("Sect", "sect"),
    ("Faction", "faction"),
    ("Title", "title"),
)
ATTRIBUTES = {"Physical": "focus_physicals", "Social": "focus_socials", "Mental": "focus_mentals"}
EXTRA_IN_CLAN = "extra_in_clan_disciplines"


class CannotRead(Exception):
    """The upload is not a bundle this can read; the message says why."""


# --- the zip -----------------------------------------------------------------------------


def is_bundle(zipped: Path) -> bool:
    """Whether a zip holds a bundle (a manifest.json) rather than a saved page."""
    try:
        with zipfile.ZipFile(zipped) as archive:
            return any(PurePosixPath(n).name == MANIFEST for n in archive.namelist())
    except zipfile.BadZipFile:
        return False


def unpack(zipped: Path, into: Path, safe_parts: Any, max_unpacked: int) -> str:
    """Unpack a bundle into `into`: its data files (.jsonl, .json) and pictures,
    nothing else, and nothing that would land outside it (`safe_parts` says). The
    manifest's path inside it."""
    try:
        archive = zipfile.ZipFile(zipped)
    except zipfile.BadZipFile as error:
        raise CannotRead("That zip can't be opened.") from error
    with archive:
        entries = [e for e in archive.infolist() if not e.is_dir()]
        if sum(e.file_size for e in entries) > max_unpacked:
            raise CannotRead("That zip unpacks to more than 200 MB.")
        kept: list[tuple[zipfile.ZipInfo, tuple[str, ...]]] = []
        for entry in entries:
            parts = safe_parts(entry.filename)
            if parts is None:
                if entry.filename.split("/")[0] == "__MACOSX":
                    continue
                raise CannotRead(f"The zip holds a file outside its folder: {entry.filename}")
            suffix = PurePosixPath(parts[-1]).suffix.lower()
            if suffix in DATA_SUFFIXES or suffix in IMAGE_SUFFIXES:
                kept.append((entry, parts))
        manifests = [parts for _, parts in kept if parts[-1] == MANIFEST]
        if len(manifests) != 1:
            raise CannotRead("The zip must hold exactly one bundle (one manifest.json).")
        for entry, parts in kept:
            target = into.joinpath(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as source, target.open("wb") as out:
                shutil.copyfileobj(source, out)
        return "/".join(manifests[0])


# --- the files ---------------------------------------------------------------------------


def lines(folder: Path, name: str) -> Iterator[tuple[dict[str, Any], str]]:
    """Each row of the class `name`, and its line, one at a time."""
    path = folder / f"{name}.jsonl"
    if not path.is_file():
        return
    with path.open(encoding="utf-8") as found:
        for number, line in enumerate(found, 1):
            if not line.strip():
                continue
            line = without_nul(line)
            try:
                row = json.loads(line)
            except json.JSONDecodeError as error:
                raise CannotRead(f"{name}.jsonl line {number} isn't JSON: {error.msg}") from error
            if isinstance(row, dict):
                yield row, line


def rows(folder: Path, name: str) -> Iterator[dict[str, Any]]:
    for row, _ in lines(folder, name):
        yield row


def pointed(value: Any) -> str | None:
    """The objectId a Parse pointer (or included object) names."""
    if isinstance(value, dict) and isinstance(value.get("objectId"), str):
        return value["objectId"]
    return None


def ident(value: Any) -> str | None:
    """A row's objectId, if it has one."""
    return value if isinstance(value, str) else None


def number(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return round(value)


def text(value: Any) -> str:
    return without_nul(value).strip() if isinstance(value, str) else ""


def day(value: Any) -> str:
    """A Parse date ({"__type": "Date", "iso": ...}, or an ISO string) as "3 Jan 2026"."""
    iso = value.get("iso") if isinstance(value, dict) else value
    if not isinstance(iso, str):
        return "undated"
    try:
        found = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except ValueError:
        return "undated"
    return f"{found.day} {found:%b %Y}"


def read_manifest(path: Path) -> dict[str, Any]:
    try:
        manifest = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise CannotRead(f"The bundle's manifest.json can't be read: {error}") from error
    if not isinstance(manifest, dict) or manifest.get("source") != SOURCE:
        raise CannotRead("This isn't a bundle exported from Yorick's database.")
    if manifest.get("schema_version") != SCHEMA_VERSION:
        raise CannotRead(
            f"This bundle is version {manifest.get('schema_version')!r}; Horatio reads"
            f" version {SCHEMA_VERSION}. Export it again with tools/export_troupe.py."
        )
    troupe = manifest.get("troupe")
    if not isinstance(troupe, dict) or not isinstance(troupe.get("objectId"), str):
        raise CannotRead("The bundle's manifest doesn't say which troupe it is.")
    return manifest


# --- what it holds -----------------------------------------------------------------------


@dataclass
class Owner:
    """A person in Yorick: a character's player, or one of the troupe's staff."""

    object_id: str
    username: str
    # Lowercased; None where the bundle doesn't have it (an export made signed in as a
    # user may not see others' emails).
    email: str | None


@dataclass
class Notation:
    """One line of a character's XP history in Yorick."""

    object_id: str
    entered: str
    reason: str
    earned: int
    spent: int

    @property
    def text(self) -> str:
        amounts = [
            f"{self.earned:+} earned" if self.earned else "",
            f"{self.spent} spent" if self.spent else "",
        ]
        said = ", ".join(a for a in amounts if a)
        return f"{self.reason or 'No reason given'}" + (f" ({said})" if said else "")


@dataclass
class Change:
    """One line of a character's change log in Yorick."""

    object_id: str
    at: str
    text: str
    # Whether Yorick's staff had yet to approve it: True, False, or None for a change
    # with no approval asked.
    approved: bool | None


@dataclass
class BundleCharacter:
    """A character of the bundle. Its XP history and change log are read when wanted
    (`Bundle.history`), not kept with it: they are most of a bundle."""

    printed: PrintedCharacter
    type: str
    state: str
    owner: Owner | None
    earned: int | None
    spent: int | None

    @property
    def vampire(self) -> bool:
        return self.type in VAMPIRE_TYPES

    @property
    def unspent(self) -> int | None:
        if self.earned is None or self.spent is None:
            return None
        return self.earned - self.spent


@dataclass
class History:
    """A character's XP history and change log in Yorick, oldest first."""

    notations: list[Notation]
    changes: list[Change]


def troupe_id_of(manifest: Mapping[str, Any]) -> str:
    """Yorick's id for the troupe a bundle is of, from its manifest."""
    return str(manifest["troupe"]["objectId"])


@dataclass
class Bundle:
    manifest: dict[str, Any]
    troupe: dict[str, Any]
    # (LST, AST or Narrator, the person) for each of the troupe's staff in Yorick.
    staff: list[tuple[str, Owner]]
    characters: list[BundleCharacter]
    index: "Index"

    @property
    def troupe_id(self) -> str:
        return troupe_id_of(self.manifest)

    @property
    def vampires(self) -> list[BundleCharacter]:
        return [c for c in self.characters if c.vampire]

    def history(self, character: BundleCharacter) -> History:
        return self.index.history(character.printed.legacy_id)


def format_line(trait: Mapping[str, Any], style: int) -> str:
    """A trait as Yorick's print prints it (VampirePrintHelper._format_skill_string)."""
    name = text(trait.get("name"))
    value = number(trait.get("value"))
    base, _, specialization = name.partition(": ")
    if style == 0 or value is None:
        return name
    if style == 1:
        return f"{base} x{value}: {specialization}" if specialization else f"{name} x{value}"
    return f"{base} ({value}, {specialization})" if specialization else f"{name} ({value})"


def free_of(trait: Mapping[str, Any]) -> int:
    return max(number(trait.get("free_value")) or 0, 0)


class Index:
    """A bundle's rows of the classes looked up by id or by owner, in a temporary SQLite
    database on disk (#1406): what a character needs is read as it comes, not the whole
    bundle into memory. SQLite deletes the database when it is closed."""

    # Each class, and the pointer its rows are looked up by (a trait's character, an
    # approval's change).
    BY = {
        "SimpleTrait": "owner",
        "LongText": "owner",
        "ExperienceNotation": "owner",
        "VampireChange": "owner",
        "VampireApproval": "change",
    }

    def __init__(self, folder: Path) -> None:
        # "": a private database on disk, gone once closed. Its cache is kept small.
        self.db = sqlite3.connect("")
        try:
            self.db.execute("PRAGMA cache_size = -8192")
            self.db.execute("CREATE TABLE row (class TEXT, id TEXT, owner TEXT, line TEXT)")
            for name, by in self.BY.items():
                self.db.executemany(
                    "INSERT INTO row VALUES (?, ?, ?, ?)",
                    (
                        (name, ident(row.get("objectId")), pointed(row.get(by)), line)
                        for row, line in lines(folder, name)
                    ),
                )
            self.db.execute("CREATE INDEX row_id ON row (class, id)")
            self.db.execute("CREATE INDEX row_owner ON row (class, owner)")
            self.db.commit()
        except BaseException:
            self.db.close()
            raise

    def close(self) -> None:
        self.db.close()

    def _rows(self, query: str, *args: Any) -> list[dict[str, Any]]:
        return [json.loads(line) for (line,) in self.db.execute(query, args)]

    def of(self, name: str, owner: str) -> list[dict[str, Any]]:
        """The rows of the class `name` that point at `owner`, in the bundle's order."""
        return self._rows(
            "SELECT line FROM row WHERE class = ? AND owner = ? ORDER BY rowid", name, owner
        )

    def get(self, name: str, object_id: str) -> dict[str, Any] | None:
        """The row of the class `name` with this objectId: the last, as there may be two."""
        found = self._rows(
            "SELECT line FROM row WHERE class = ? AND id = ? ORDER BY rowid DESC LIMIT 1",
            name,
            object_id,
        )
        return found[0] if found else None

    def long_text(self, object_id: str) -> str:
        """The character's extended print text, its LongText rows one after another."""
        return "\n\n".join(
            text(row.get("text"))
            for row in self.of("LongText", object_id)
            if row.get("category") == "extended_print_text" and text(row.get("text"))
        )

    def history(self, object_id: str) -> History:
        notations: list[tuple[str, Notation]] = []
        for row in self.of("ExperienceNotation", object_id):
            entered = row.get("entered") or row.get("createdAt")
            sort = (entered.get("iso") if isinstance(entered, dict) else entered) or ""
            notations.append(
                (
                    str(sort),
                    Notation(
                        str(row.get("objectId")),
                        day(entered),
                        text(row.get("reason")),
                        number(row.get("alteration_earned")) or 0,
                        number(row.get("alteration_spent")) or 0,
                    ),
                )
            )
        approvals: dict[str, bool] = {}
        for row in self._rows(
            "SELECT line FROM row WHERE class = 'VampireApproval' AND owner IN"
            " (SELECT id FROM row WHERE class = 'VampireChange' AND owner = ?) ORDER BY rowid",
            object_id,
        ):
            change = pointed(row.get("change"))
            if change is not None:
                approvals[change] = bool(row.get("approved")) or approvals.get(change, False)
        changes: list[tuple[str, Change]] = []
        for row in self.of("VampireChange", object_id):
            change_id = str(row.get("objectId"))
            at = row.get("createdAt") or ""
            changes.append(
                (str(at), Change(change_id, day(at), change_text(row), approvals.get(change_id)))
            )
        return History(
            [n for _, n in sorted(notations, key=lambda p: p[0])],
            [c for _, c in sorted(changes, key=lambda p: p[0])],
        )


def portrait_of(folder: Path, vampire: Mapping[str, Any]) -> str | None:
    """The character's portrait original in the bundle, if it has one there."""
    portrait = pointed(vampire.get("portrait"))
    if portrait is None:
        return None
    found = sorted((folder / "pictures" / "CharacterPortrait").glob(f"{portrait}.*"))
    return f"pictures/CharacterPortrait/{found[0].name}" if found else None


class Reader:
    """Reads a bundle's characters, one at a time, from its folder and its `Index`."""

    def __init__(self, folder: Path, index: Index) -> None:
        self.folder = folder
        self.index = index
        # The trait rows of the character being read, by objectId.
        self.mine: list[dict[str, Any]] = []
        self.by_id: dict[str, dict[str, Any]] = {}

    def trait(self, object_id: str | None) -> dict[str, Any] | None:
        if not object_id:
            return None
        found = self.by_id.get(object_id)
        return found if found is not None else self.index.get("SimpleTrait", object_id)

    def held(self, vampire: Mapping[str, Any], category: str) -> list[dict[str, Any]]:
        """The character's traits in a category: as its own list names them where it
        has one, else every trait row of its in that category."""
        listed = vampire.get(category)
        if isinstance(listed, list):
            found = []
            for item in listed:
                row = self.trait(pointed(item))
                if row is None and isinstance(item, dict) and "name" in item:
                    row = item
                if row is not None:
                    found.append(row)
            return found
        return [t for t in self.mine if t.get("category") == category]

    def printed(self, vampire: Mapping[str, Any]) -> PrintedCharacter:
        object_id = str(vampire.get("objectId"))
        self.mine = self.index.of("SimpleTrait", object_id)
        self.by_id = {}
        for row in self.mine:
            if (found := ident(row.get("objectId"))) is not None:
                self.by_id[found] = row
        free: dict[str, list[int]] = {}
        printed_name = text(vampire.get("name")) or "(no name)"
        name, label = split_label(printed_name)

        attributes: dict[str, Attribute] = {}
        for trait in self.held(vampire, "attributes"):
            heading = text(trait.get("name"))
            if heading not in ATTRIBUTES:
                continue
            # Free focuses first, as the import counts them off in order.
            focuses = sorted(self.held(vampire, ATTRIBUTES[heading]), key=lambda f: -free_of(f))
            attribute = Attribute(
                number(trait.get("value")) or 0, " ".join(text(f.get("name")) for f in focuses)
            )
            attributes[heading] = attribute
            free[f"{heading}: {attribute.rating}"] = [free_of(trait)]
            if attribute.focuses:
                free[f"{heading}: {attribute.focuses}"] = [min(free_of(f), 1) for f in focuses]

        morality = None
        paths = self.held(vampire, "paths")
        if paths:
            path_name = text(paths[0].get("name"))
            morality = (path_name, number(paths[0].get("value")) or 0)
            free[f"Morality: {path_name}"] = [free_of(paths[0])]

        skills: list[Line] = []
        for trait in self.held(vampire, "skills"):
            line = read_line(format_line(trait, 1))
            skills.append(line)
            free.setdefault(f"Skills: {line.text}", []).append(free_of(trait))

        sections: dict[str, list[Line]] = {}
        for heading, category, style in SECTIONS:
            for trait in self.held(vampire, category):
                line = read_line(format_line(trait, style), points=heading in POINTS)
                sections.setdefault(heading, []).append(line)
                free.setdefault(f"{heading}: {line.text}", []).append(free_of(trait))

        # Each a discipline's name, or a trait row naming one.
        in_clan = [
            text(item) or text((self.trait(pointed(item)) or {}).get("name"))
            for item in vampire.get(EXTRA_IN_CLAN) or []
        ]
        identity = {heading: text(vampire.get(key)) for heading, key in IDENTITY}
        return PrintedCharacter(
            legacy_id=str(vampire.get("objectId")),
            printed_name=printed_name,
            name=name,
            label=label,
            portrait=portrait_of(self.folder, vampire),
            identity={k: v for k, v in identity.items() if v},
            attributes=attributes,
            morality=morality,
            skills=skills,
            sections=sections,
            extended_text=self.index.long_text(object_id),
            in_clan=[d for d in in_clan if d],
            free=free,
        )


def change_text(row: Mapping[str, Any]) -> str:
    """A change in Yorick's log, in words: "Disciplines: Celerity 2 → 3 (6 XP)"."""
    category = text(row.get("category")).replace("_", " ").capitalize() or "Sheet"
    name = text(row.get("name"))
    old, new = number(row.get("old_value")), number(row.get("value"))
    if old is None and new is None:
        before, after = text(row.get("old_text")), text(row.get("new_text"))
        what = f"{before} → {after}" if before else after
    elif old is None:
        what = f"added at {new}"
    elif new is None:
        what = f"removed (was {old})"
    else:
        what = f"{old} → {new}"
    cost = number(row.get("cost"))
    old_cost = number(row.get("old_cost")) or 0
    paid = (cost - old_cost) if cost is not None else None
    said = f"{category}: {name} {what}" if name else f"{category}: {what}"
    return said + (f" ({paid} XP)" if paid else "")


def owners(folder: Path) -> dict[str, Owner]:
    return {
        row["objectId"]: Owner(
            row["objectId"],
            text(row.get("username")),
            text(row.get("email")).casefold() or None,
        )
        for row in rows(folder, "_User")
        if isinstance(row.get("objectId"), str)
    }


@contextmanager
def open_bundle(manifest_path: Path) -> Iterator[Bundle]:
    """The bundle whose manifest is at `manifest_path`, while it is open: its rows are
    in an Index on disk until then."""
    manifest = read_manifest(manifest_path)
    folder = manifest_path.parent
    users = owners(folder)
    troupe = next(rows(folder, "Troupe"), {})
    staff = [
        (text(row.get("title")) or "Staff", users[user])
        for row in rows(folder, "staff")
        if (user := row.get("user")) in users
    ]
    index = Index(folder)
    try:
        reader = Reader(folder, index)
        characters: list[BundleCharacter] = []
        for vampire in rows(folder, "Vampire"):
            if not isinstance(vampire.get("objectId"), str):
                continue
            owner_id = pointed(vampire.get("owner"))
            characters.append(
                BundleCharacter(
                    printed=reader.printed(vampire),
                    type=text(vampire.get("type")),
                    state=text(vampire.get("state")),
                    owner=users.get(owner_id or ""),
                    earned=number(vampire.get("experience_earned")),
                    spent=number(vampire.get("experience_spent")),
                )
            )
        characters.sort(key=lambda c: c.printed.name.casefold())
        yield Bundle(manifest, troupe, staff, characters, index)
    finally:
        index.close()


# The classes the import reads.
READ = ("_User", "Troupe", "staff", *Index.BY, "Vampire")


@dataclass
class Outline:
    """What an upload needs of a bundle: which troupe, and how many characters and
    portraits."""

    manifest: dict[str, Any]
    vampires: int
    portraits: int


def look_over(manifest_path: Path) -> Outline:
    """Look over the bundle whose manifest is at `manifest_path`, a row at a time:
    every row the import reads must be JSON."""
    manifest = read_manifest(manifest_path)
    folder = manifest_path.parent
    vampires = portraits = 0
    for name in READ:
        for row in rows(folder, name):
            if (
                name == "Vampire"
                and isinstance(row.get("objectId"), str)
                and text(row.get("type")) in VAMPIRE_TYPES
            ):
                vampires += 1
                portraits += portrait_of(folder, row) is not None
    return Outline(manifest, vampires, portraits)


def kinds(characters: Sequence[BundleCharacter]) -> Counter[str]:
    """The characters Yorick has of kinds Horatio doesn't import, by kind."""
    return Counter(c.type or "(none)" for c in characters if not c.vampire)
