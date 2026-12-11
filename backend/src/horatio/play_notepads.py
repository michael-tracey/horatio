"""A player's notepad on the Play View's Pools tab (#1410).

One per player character, kept from game to game: the special things the rules
don't cover, in the player's own words. Text only: it never changes a pool. Its
player writes it; the staff who see the sheet (`can_view_character`) read it, on
the Play View and the sheet; no one else sees it. An NPC has none.

The Play View saves it as the player types, so the audit log gets one line for a
spell of writing, not one for each save: none while the last one logged is under
`QUIET_FOR` old.
"""

from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit
from horatio.models import Character, PlayNotepad, User

# The most a notepad holds.
MAX_LENGTH = 10_000
# A save within this long of the last one logged isn't logged again.
QUIET_FOR = timedelta(minutes=15)


def has_notepad(character: Character) -> bool:
    return character.kind == "pc"


def writes(user: User, character: Character) -> bool:
    """Only its player writes it, whoever else sees the sheet."""
    return has_notepad(character) and character.player_id == user.id


def notepad_of(db: Session, character: Character) -> PlayNotepad | None:
    return db.scalar(select(PlayNotepad).where(PlayNotepad.character_id == character.id))


def save(db: Session, user: User, character: Character, text: str) -> PlayNotepad:
    """Keep the player's text, replacing what was there; logged once a spell of writing."""
    notepad = notepad_of(db, character)
    if notepad is None:
        notepad = PlayNotepad(character_id=character.id, text="")
        db.add(notepad)
    if notepad.text == text:
        return notepad
    notepad.text = text
    now = datetime.now(UTC)
    if notepad.logged_at is None or notepad.logged_at < now - QUIET_FOR:
        audit.record(db, user, "play.notepad_changed", character_id=character.id)
        notepad.logged_at = now
    db.flush()
    return notepad
