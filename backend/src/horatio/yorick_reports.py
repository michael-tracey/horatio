"""The report of a dry run or import from Yorick, as an import keeps it
(YorickImport.report): its shape, checked when it is kept and again when it is read.

A report kept today says its `version`. Those kept before #1559 have none: they are the
shapes the import wrote from #518 on, which only ever gained fields, so `upgraded` gives
an old one those it lacks. Nothing is written back: a report is kept for thirty days at
most (horatio.yorick_imports.KEPT_FOR).

To change the shape: raise `VERSION`, and have `upgraded` bring the version before up
to it.

A report holds players' names and emails, so what is said of one that can't be read, in
the log too, never quotes it."""

import logging
from collections.abc import Sequence
from typing import Any, Literal, cast

from pydantic import BaseModel, ConfigDict, ValidationError

from horatio.models import YorickImport

log = logging.getLogger(__name__)

VERSION = 1


class CannotRead(Exception):
    """The report kept is in no shape known here."""

    def __init__(self) -> None:
        super().__init__(
            "The report kept here can't be read. Upload the page again to make a new one."
        )


class CannotKeep(Exception):
    """The report made is not in the shape kept."""

    def __init__(self) -> None:
        super().__init__("The report could not be put together, so nothing was saved.")


class Part(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


# --- the character as read (horatio.yorick_print) ------------------------------------------


class Line(Part):
    text: str
    name: str
    rating: int | None
    detail: str


class Attribute(Part):
    rating: int
    focuses: str


class Printed(Part):
    legacy_id: str
    printed_name: str
    name: str
    label: str
    portrait: str | None
    identity: dict[str, str]
    attributes: dict[str, Attribute]
    morality: tuple[str, int] | None
    skills: list[Line]
    sections: dict[str, list[Line]]
    extended_text: str
    in_clan: list[str]
    free: dict[str, list[int]] | None


# --- as matched, and what became of it (horatio.yorick_names, horatio.import_yorick_print) ---


class Match(Part):
    character_id: str
    name: str
    whose: str
    overwritable: bool
    legacy_id: str | None


class Trait(Part):
    category: str
    name: str
    detail: str
    rating: int | None
    note: str
    source: str
    gives: list[tuple[str, str]]


class Unmatched(Part):
    heading: str
    text: str
    reason: str
    table: Literal["", "names", "values", "paths"]
    category: str
    key: str


class ReportCharacter(Part):
    printed: Printed
    outcome: Literal["made", "updated", "overwritten", "skipped", "undecided", "failed"]
    skipped_because: str
    character_id: str | None
    matches: list[Match]
    choice: Literal["overwrite", "skip", "new"] | None
    traits: list[Trait]
    unmatched: list[Unmatched]
    refused: list[tuple[str, str]]
    revalued: list[tuple[str, int, int]]
    left_out: list[str]
    split: list[str]
    problems: list[str]
    xp: int
    unpriced: list[tuple[str, str]]
    portrait: str
    notes: list[str]
    player_email: str | None


class Report(Part):
    version: Literal[1]
    summary: list[str]
    characters: list[ReportCharacter]


# --- keeping and reading -------------------------------------------------------------------


def with_missing(value: Any, **missing: Any) -> Any:
    """`value` with the fields it lacks; what isn't an object is left to be refused."""
    return missing | cast(dict[str, Any], value) if isinstance(value, dict) else value


def upgraded_character(raw: Any) -> Any:
    # From Yorick's database (#1386): what became of its player and XP.
    found = with_missing(raw, notes=[], player_email=None)
    if not isinstance(found, dict):
        return found
    character = cast(dict[str, Any], found)
    # In-clan disciplines, from the notes; then the free dots, from the database.
    character["printed"] = with_missing(character.get("printed"), in_clan=[], free=None)
    traits = character.get("traits")
    if isinstance(traits, list):
        # The merits a merit gives.
        character["traits"] = [with_missing(t, gives=[]) for t in cast(list[Any], traits)]
    return character


def upgraded(raw: Any) -> Any:
    """A report in today's shape. The one given is left as it is."""
    if not isinstance(raw, dict) or "version" in raw:
        return cast(Any, raw)
    found = cast(dict[str, Any], raw) | {"version": VERSION}
    characters = found.get("characters")
    if isinstance(characters, list):
        found["characters"] = [upgraded_character(c) for c in cast(list[Any], characters)]
    return found


def where(error: ValidationError) -> str:
    """What is wrong with a report, without its words: a place stops short of the
    headings and names a character's own parts are kept by."""
    places = dict.fromkeys(
        ".".join(str(part) for part in e["loc"][:4]) + f" ({e['type']})"
        for e in error.errors(include_input=False, include_url=False, include_context=False)
    )
    return ", ".join(list(places)[:5])


def to_keep(summary: Sequence[str], characters: Sequence[dict[str, Any]]) -> dict[str, Any]:
    """The report to keep, once it is in the shape one is read back in."""
    raw = {"version": VERSION, "summary": list(summary), "characters": list(characters)}
    try:
        return Report.model_validate(raw, strict=True).model_dump(mode="json")
    except ValidationError as error:
        log.error("A Yorick import's report is not in its shape: %s", where(error))
        raise CannotKeep from None


def read(record: YorickImport) -> Report | None:
    """The import's report, or None where it has none."""
    if record.report is None:
        return None
    try:
        return Report.model_validate(upgraded(record.report))
    except ValidationError as error:
        log.warning(
            "The Yorick import report of troupe %s can't be read: %s",
            record.troupe_id,
            where(error),
        )
        raise CannotRead from None
