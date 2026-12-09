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
the report. The bundle holds players' emails and real names: it is kept as the page
is (horatio.yorick_imports) and never shown but to the custodian.
"""

import json
import shutil
import zipfile
from collections import Counter
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from io import BytesIO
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


def is_bundle(data: bytes) -> bool:
    """Whether a zip holds a bundle (a manifest.json) rather than a saved page."""
    try:
        with zipfile.ZipFile(BytesIO(data)) as archive:
            return any(PurePosixPath(n).name == MANIFEST for n in archive.namelist())
    except zipfile.BadZipFile:
        return False


def unpack(data: bytes, into: Path, safe_parts: Any, max_unpacked: int) -> str:
    """Unpack a bundle into `into`: its data files (.jsonl, .json) and pictures,
    nothing else, and nothing that would land outside it (`safe_parts` says). The
    manifest's path inside it."""
    try:
        archive = zipfile.ZipFile(BytesIO(data))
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


def rows(folder: Path, name: str) -> Iterator[dict[str, Any]]:
    path = folder / f"{name}.jsonl"
    if not path.is_file():
        return
    with path.open(encoding="utf-8") as lines:
        for number, line in enumerate(lines, 1):
            if not line.strip():
                continue
            try:
                row = json.loads(without_nul(line))
            except json.JSONDecodeError as error:
                raise CannotRead(f"{name}.jsonl line {number} isn't JSON: {error.msg}") from error
            if isinstance(row, dict):
                yield row


def pointed(value: Any) -> str | None:
    """The objectId a Parse pointer (or included object) names."""
    if isinstance(value, dict) and isinstance(value.get("objectId"), str):
        return value["objectId"]
    return None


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
    printed: PrintedCharacter
    type: str
    state: str
    owner: Owner | None
    earned: int | None
    spent: int | None
    notations: list[Notation] = field(default_factory=list[Notation])
    changes: list[Change] = field(default_factory=list[Change])

    @property
    def vampire(self) -> bool:
        return self.type in VAMPIRE_TYPES

    @property
    def unspent(self) -> int | None:
        if self.earned is None or self.spent is None:
            return None
        return self.earned - self.spent


@dataclass
class Bundle:
    manifest: dict[str, Any]
    troupe: dict[str, Any]
    # (LST, AST or Narrator, the person) for each of the troupe's staff in Yorick.
    staff: list[tuple[str, Owner]]
    characters: list[BundleCharacter]

    @property
    def troupe_id(self) -> str:
        return str(self.manifest["troupe"]["objectId"])

    @property
    def vampires(self) -> list[BundleCharacter]:
        return [c for c in self.characters if c.vampire]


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


class Reader:
    """Reads a bundle's characters, given the folder its manifest is in."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self.traits: dict[str, dict[str, Any]] = {}
        self.owned: dict[str, list[dict[str, Any]]] = {}
        for row in rows(folder, "SimpleTrait"):
            self.traits[row.get("objectId", "")] = row
            owner = pointed(row.get("owner"))
            if owner is not None:
                self.owned.setdefault(owner, []).append(row)

    def held(self, vampire: Mapping[str, Any], category: str) -> list[dict[str, Any]]:
        """The character's traits in a category: as its own list names them where it
        has one, else every trait row of its in that category."""
        listed = vampire.get(category)
        if isinstance(listed, list):
            found = []
            for item in listed:
                row = self.traits.get(pointed(item) or "")
                if row is None and isinstance(item, dict) and "name" in item:
                    row = item
                if row is not None:
                    found.append(row)
            return found
        mine = self.owned.get(vampire.get("objectId", ""), [])
        return [t for t in mine if t.get("category") == category]

    def portrait(self, vampire: Mapping[str, Any]) -> str | None:
        portrait = pointed(vampire.get("portrait"))
        if portrait is None:
            return None
        found = sorted((self.folder / "pictures" / "CharacterPortrait").glob(f"{portrait}.*"))
        return f"pictures/CharacterPortrait/{found[0].name}" if found else None

    def printed(self, vampire: Mapping[str, Any], extended_text: str) -> PrintedCharacter:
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
            text(item) or text((self.traits.get(pointed(item) or "") or {}).get("name"))
            for item in vampire.get(EXTRA_IN_CLAN) or []
        ]
        identity = {heading: text(vampire.get(key)) for heading, key in IDENTITY}
        return PrintedCharacter(
            legacy_id=str(vampire.get("objectId")),
            printed_name=printed_name,
            name=name,
            label=label,
            portrait=self.portrait(vampire),
            identity={k: v for k, v in identity.items() if v},
            attributes=attributes,
            morality=morality,
            skills=skills,
            sections=sections,
            extended_text=extended_text,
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


def read_bundle(manifest_path: Path) -> Bundle:
    """The bundle whose manifest is at `manifest_path`."""
    manifest = read_manifest(manifest_path)
    folder = manifest_path.parent
    users = {
        row["objectId"]: Owner(
            row["objectId"],
            text(row.get("username")),
            text(row.get("email")).casefold() or None,
        )
        for row in rows(folder, "_User")
        if isinstance(row.get("objectId"), str)
    }
    troupe = next(rows(folder, "Troupe"), {})
    staff = [
        (text(row.get("title")) or "Staff", users[user])
        for row in rows(folder, "staff")
        if (user := row.get("user")) in users
    ]

    long_texts: dict[str, list[str]] = {}
    for row in rows(folder, "LongText"):
        owner = pointed(row.get("owner"))
        if (
            owner is not None
            and row.get("category") == "extended_print_text"
            and text(row.get("text"))
        ):
            long_texts.setdefault(owner, []).append(text(row.get("text")))

    notations: dict[str, list[tuple[str, Notation]]] = {}
    for row in rows(folder, "ExperienceNotation"):
        owner = pointed(row.get("owner"))
        if owner is None:
            continue
        entered = row.get("entered") or row.get("createdAt")
        sort = (entered.get("iso") if isinstance(entered, dict) else entered) or ""
        notations.setdefault(owner, []).append(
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
    for row in rows(folder, "VampireApproval"):
        change = pointed(row.get("change"))
        if change is not None:
            approvals[change] = bool(row.get("approved")) or approvals.get(change, False)
    changes: dict[str, list[tuple[str, Change]]] = {}
    for row in rows(folder, "VampireChange"):
        owner = pointed(row.get("owner"))
        if owner is None:
            continue
        object_id = str(row.get("objectId"))
        at = row.get("createdAt") or ""
        changes.setdefault(owner, []).append(
            (
                str(at),
                Change(object_id, day(at), change_text(row), approvals.get(object_id)),
            )
        )

    reader = Reader(folder)
    characters: list[BundleCharacter] = []
    for vampire in rows(folder, "Vampire"):
        object_id = vampire.get("objectId")
        if not isinstance(object_id, str):
            continue
        owner_id = pointed(vampire.get("owner"))
        characters.append(
            BundleCharacter(
                printed=reader.printed(vampire, "\n\n".join(long_texts.get(object_id, []))),
                type=text(vampire.get("type")),
                state=text(vampire.get("state")),
                owner=users.get(owner_id or ""),
                earned=number(vampire.get("experience_earned")),
                spent=number(vampire.get("experience_spent")),
                notations=[n for _, n in sorted(notations.get(object_id, []), key=lambda p: p[0])],
                changes=[c for _, c in sorted(changes.get(object_id, []), key=lambda p: p[0])],
            )
        )
    characters.sort(key=lambda c: c.printed.name.casefold())
    return Bundle(manifest, troupe, staff, characters)


def kinds(characters: Sequence[BundleCharacter]) -> Counter[str]:
    """The characters Yorick has of kinds Horatio doesn't import, by kind."""
    return Counter(c.type or "(none)" for c in characters if not c.vampire)
