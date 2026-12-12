"""A downtime cycle's archive (#1430): the whole cycle as staff answered it, to keep, to
share with the troupe's staff or to give another tool as context, without copying it
out of the Responses tab.

It holds the troupe and cycle, the cycle's dates and status, when it was exported, a
summary (participants, actions, written, waiting), and one section per participating
character with each submitted action or question beside the storyteller's response.

An action still unanswered is in it by default, marked **Waiting**. Staff can leave
those out; then the archive says how many it left out, overall and for each character,
so nothing is dropped without a word.

It goes out as Markdown (`markdown`), as a page the browser prints or saves as a PDF
(the frontend's print view, from the same `Archive`), and as a Google Doc made from
`html` (horatio.drive_export). Making it reads the cycle and changes nothing.

Answers and responses are plain text, written in a textarea: in Markdown every
character that would change how it reads is escaped (`escape`), and each line break
is kept.
"""

import re
import uuid
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from html import escape as escape_html
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import responses
from horatio.models import Character, CycleParticipant, DowntimeCycle, Submission, Troupe

STATUS_NAMES = {"draft": "Draft", "open": "Open", "closed": "Closed", "complete": "Complete"}
WAITING = "Waiting"


@dataclass
class ArchiveAction:
    """One submitted action or question, and the response to it: None while waiting."""

    question: str
    # Its keyword, or what stands in for one ("Question" for a custom question).
    label: str
    answer: str
    response: str | None


@dataclass
class ArchiveCharacter:
    name: str
    npc: bool
    submitted: bool
    late: bool
    actions: list[ArchiveAction] = field(default_factory=list)
    # Unanswered actions left out of the archive.
    left_out: int = 0


@dataclass
class Archive:
    troupe: str
    cycle: str
    status: str
    opened_at: datetime | None
    closes_at: datetime
    grace_ends_at: datetime
    closed_at: datetime | None
    exported_at: datetime
    include_unanswered: bool
    participants: int
    # Every submitted action, those left out included.
    actions: int
    written: int
    waiting: int
    left_out: int
    characters: list[ArchiveCharacter]


def build(
    db: Session,
    cycle: DowntimeCycle,
    troupe: Troupe,
    *,
    include_unanswered: bool,
    labels: Mapping[uuid.UUID, str],
    now: datetime,
) -> Archive:
    """The cycle's archive as it stands. `labels` names each response's keyword, by
    response id. Reads only."""
    participants = db.execute(
        select(CycleParticipant, Character, Submission)
        .join(Character, CycleParticipant.character_id == Character.id)
        .outerjoin(Submission, Submission.participant_id == CycleParticipant.id)
        .where(CycleParticipant.cycle_id == cycle.id, CycleParticipant.removed_at.is_(None))
        .order_by(Character.name, Character.id)
    ).all()
    by_character: dict[uuid.UUID, ArchiveCharacter] = {}
    for _, character, submission in participants:
        by_character[character.id] = ArchiveCharacter(
            name=character.name,
            npc=character.kind == "npc",
            submitted=submission is not None and submission.status == "submitted",
            late=submission is not None and submission.late,
        )
    written = waiting = left_out = 0
    for item in responses.work_items(db, cycle):
        shown = by_character.get(item.character.id)
        if shown is None:
            continue
        done = item.response.status == "written"
        written += done
        waiting += not done
        if not done and not include_unanswered:
            shown.left_out += 1
            left_out += 1
            continue
        shown.actions.append(
            ArchiveAction(
                question=item.question.prompt,
                label=labels.get(item.response.id, ""),
                answer=item.answer.body,
                response=item.response.body if done else None,
            )
        )
    return Archive(
        troupe=troupe.name,
        cycle=cycle.name,
        status=cycle.status,
        opened_at=cycle.opened_at,
        closes_at=cycle.closes_at,
        grace_ends_at=cycle.grace_ends_at,
        closed_at=cycle.closed_at,
        exported_at=now,
        include_unanswered=include_unanswered,
        participants=len(by_character),
        actions=written + waiting,
        written=written,
        waiting=waiting,
        left_out=left_out,
        characters=list(by_character.values()),
    )


# --- in words --------------------------------------------------------------------------------


def plural(count: int, one: str, many: str | None = None) -> str:
    return f"{count} {one if count == 1 else (many or one + 's')}"


def day_text(at: datetime, zone: ZoneInfo) -> str:
    """ "14 November 2026", the day `at` fell on in `zone`."""
    return f"{at.astimezone(zone):%-d %B %Y}"


def dates(archive: Archive, zone: ZoneInfo) -> list[tuple[str, str]]:
    """The cycle's dates, as (what, day), those it has."""
    found: list[tuple[str, datetime | None]] = [
        ("Opened", archive.opened_at),
        ("Due", archive.closes_at),
        ("Accepted until", archive.grace_ends_at),
        ("Closed", archive.closed_at),
    ]
    return [(what, day_text(at, zone)) for what, at in found if at is not None]


def summary(archive: Archive) -> str:
    """ "12 participants · 40 actions · 35 written · 5 waiting"."""
    return " · ".join(
        [
            plural(archive.participants, "participant"),
            plural(archive.actions, "action"),
            f"{archive.written} written",
            f"{archive.waiting} waiting",
        ]
    )


def left_out_text(count: int) -> str:
    """What the header says when unanswered actions are left out."""
    return (
        f"{plural(count, 'unanswered action')} {'is' if count == 1 else 'are'} left out of"
        " this export."
    )


def character_note(character: ArchiveCharacter) -> str | None:
    """What a character's section says before (or in place of) its actions."""
    if not character.submitted and not character.actions and not character.left_out:
        return "No downtime submitted."
    if character.left_out:
        return f"{plural(character.left_out, 'unanswered action')} left out."
    return None


def file_name(troupe: str, cycle: str, extension: str) -> str:
    """ "lords-of-the-night-harvest-moon-downtime.md"."""
    slug = re.sub(r"[^a-z0-9]+", "-", f"{troupe} {cycle}".lower()).strip("-")[:80].strip("-")
    return f"{slug or 'cycle'}-downtime.{extension}"


# --- Markdown --------------------------------------------------------------------------------

# Characters that change how Markdown reads anywhere in a line; `&` only where it would
# start an entity ("&amp;").
_INLINE = re.compile(r"([\\`*_\[\]<>|~])|&(?=#?\w+;)")
# What makes a line a heading, a quote, a list item or a rule when it starts one.
_LINE_START = re.compile(r"^([#>+=-]|\d+(?=[.)]))")


def escape(line: str) -> str:
    """One line of plain text as Markdown that reads exactly as it was written."""
    line = _INLINE.sub(lambda m: "\\" + (m.group(1) or "&"), line.strip())
    match = _LINE_START.match(line)
    if match is None:
        return line
    if match.group(1)[0].isdigit():
        end = match.end()
        return f"{line[:end]}\\{line[end:]}"
    return f"\\{line}"


def text_block(text: str) -> str:
    """Plain text, as Markdown paragraphs: a blank line between paragraphs, and each
    line break within one kept (a `\\` at the end of the line)."""
    paragraphs = [p for p in re.split(r"\n\s*\n", text.replace("\r\n", "\n").strip()) if p.strip()]
    return "\n\n".join(
        "\\\n".join(escape(line) for line in p.split("\n") if line.strip()) for p in paragraphs
    )


def markdown(archive: Archive, zone: ZoneInfo) -> str:
    out = [
        f"# {escape(archive.troupe)}: {escape(archive.cycle)}",
        f"Downtime cycle archive, exported {day_text(archive.exported_at, zone)}.",
        "\n".join(
            [
                f"- **Status:** {STATUS_NAMES.get(archive.status, archive.status)}",
                *(f"- **{what}:** {day}" for what, day in dates(archive, zone)),
                f"- **Summary:** {summary(archive)}",
            ]
        ),
    ]
    if archive.left_out:
        out.append(f"> **{left_out_text(archive.left_out)}**")
    for character in archive.characters:
        out.append("---")
        out.append(f"## {escape(character.name)}{' (NPC)' if character.npc else ''}")
        if character.late:
            out.append("*Submitted late.*")
        if (note := character_note(character)) is not None:
            out.append(f"*{note}*")
        for n, action in enumerate(character.actions, start=1):
            heading = escape(action.question)
            if action.label and action.label != action.question:
                heading += f" · {escape(action.label)}"
            out.append(f"### {n}. {heading}")
            out.append("**Action**")
            out.append(text_block(action.answer) or "*Nothing written.*")
            if action.response is None:
                out.append(f"**Response: {WAITING}**")
                out.append("*Not answered yet.*")
            else:
                out.append("**Response**")
                out.append(text_block(action.response) or "*Written, with no words.*")
    return "\n\n".join(out) + "\n"


# --- HTML, for a Google Doc ------------------------------------------------------------------


def html_block(text: str, empty: str) -> str:
    """Plain text as HTML paragraphs, each line break kept; `empty` in italics if none."""
    paragraphs = [p for p in re.split(r"\n\s*\n", text.replace("\r\n", "\n").strip()) if p.strip()]
    if not paragraphs:
        return f"<p><i>{escape_html(empty)}</i></p>"
    return "".join(
        "<p>" + "<br>".join(escape_html(line.strip()) for line in p.split("\n")) + "</p>"
        for p in paragraphs
    )


def html(archive: Archive, zone: ZoneInfo) -> str:
    """The archive as a page Google Drive turns into a Google Doc: headings, lists and
    paragraphs only, which Docs keeps."""
    title = f"{archive.troupe}: {archive.cycle}"
    out = [
        '<!DOCTYPE html><html><head><meta charset="utf-8">',
        f"<title>{escape_html(title)}</title></head><body>",
        f"<h1>{escape_html(title)}</h1>",
        f"<p>Downtime cycle archive, exported {day_text(archive.exported_at, zone)}.</p>",
        "<ul>",
        f"<li><b>Status:</b> {escape_html(STATUS_NAMES.get(archive.status, archive.status))}</li>",
        *(f"<li><b>{what}:</b> {day}</li>" for what, day in dates(archive, zone)),
        f"<li><b>Summary:</b> {summary(archive)}</li>",
        "</ul>",
    ]
    if archive.left_out:
        out.append(f"<p><b>{left_out_text(archive.left_out)}</b></p>")
    for character in archive.characters:
        out.append("<hr>")
        out.append(f"<h2>{escape_html(character.name)}{' (NPC)' if character.npc else ''}</h2>")
        if character.late:
            out.append("<p><i>Submitted late.</i></p>")
        if (note := character_note(character)) is not None:
            out.append(f"<p><i>{note}</i></p>")
        for n, action in enumerate(character.actions, start=1):
            heading = escape_html(action.question)
            if action.label and action.label != action.question:
                heading += f" · {escape_html(action.label)}"
            out.append(f"<h3>{n}. {heading}</h3>")
            out.append("<p><b>Action</b></p>")
            out.append(html_block(action.answer, "Nothing written."))
            if action.response is None:
                out.append(
                    f'<p><b><span style="background-color:#fde68a">{WAITING.upper()}</span></b>'
                    " <i>Not answered yet.</i></p>"
                )
            else:
                out.append("<p><b>Response</b></p>")
                out.append(html_block(action.response, "Written, with no words."))
    out.append("</body></html>")
    return "\n".join(out)
