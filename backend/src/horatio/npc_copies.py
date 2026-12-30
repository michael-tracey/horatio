"""An NPC copied from a retired player character (issue #764): when a character turns
villain, or its player can no longer run it, its home troupe's running staff take a
copy of it to play as an NPC.

**What is copied.** Its sheet as it stands: every trait (clan, sect, disciplines,
merits and flaws, backgrounds, Humanity or Path), its primary paths, its picture, its
backstory, its pronouns, its Jyhad card text, its sire and a ghoul's domitor. It is
copied the way a troupe imports a character file as an NPC
(horatio.troupe_import.fill_npc), from the file the character's export writes
(horatio.character_backup.export), so the two never differ. The copy is named
"[NPC] <name>" so it doesn't collide with the original in lists and searches.

**What staff choose.** Its titles, status, equipment, boons and blood bonds stay with
the original unless staff tick them, when they move to the NPC (horatio.npc_carrying,
#1712).

**What is not.** Its XP history (an NPC keeps none), Retainers' own records, the
Vinculum, Lesser Harpy access and its Who's Who entry: these stay with the original,
and staff give the NPC what it needs by hand. The copy starts active and off the Who's
Who, but for a title it takes, which lists it.

**The original** stays in its player's vault. Any retired character can be copied,
however it left (Final Death too: a character believed dead may not be). An active one
is retired as it is copied (`retire_and_copy`, #1712): both happen, or neither. Its
player is told it was retired, by whom and why, and never of the copy: the original's
log has the copy for staff, kept out of the player's own view of it
(horatio.api.character_log), and so do the chronicle's public events.
"""

import uuid
from collections.abc import Callable

from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, leaving, notifications, npc_carrying, pictures, troupe_import
from horatio import character_backup as backup
from horatio.models import AuditEvent, Character, Troupe, User
from horatio.npc_carrying import Ticked
from horatio.sheets import conflict

PREFIX = "[NPC] "

# The log entry on the original, which its player doesn't see.
COPIED_AS_NPC = "character.copied_as_npc"
# And the one on the copy.
COPIED_FROM = "npc.copied_from_character"


# With nothing ticked, the NPC takes only what is copied.
NOTHING = Ticked()


def copy_name(character: Character, ticked: Ticked = NOTHING) -> str:
    """The copy's name, "[NPC] <name>"; or the name as it is, where what the NPC takes shows it to
    players, who would read there that it is an NPC."""
    return character.name if ticked.shows else PREFIX + character.name


def original_id(db: Session, npc: Character) -> uuid.UUID | None:
    """The character the NPC was copied from, if it was."""
    found = db.scalar(
        select(AuditEvent.data["original_id"].astext)
        .where(AuditEvent.character_id == npc.id, AuditEvent.action == COPIED_FROM)
        .limit(1)
    )
    return uuid.UUID(found) if found else None


def refusal(
    db: Session,
    character: Character,
    troupe: Troupe,
    ticked: Ticked = NOTHING,
    *,
    retiring: bool = False,
) -> str | None:
    """Why the character can't be copied as an NPC of `troupe`, or None. With
    `retiring`, it is retired as it is copied, so it must still be active."""
    if character.kind != "pc":
        return f"{character.name} is already an NPC."
    if retiring and character.status != "active":
        return f"{character.name} is retired already: make an NPC of it instead."
    if not retiring and character.status == "active":
        return f"{character.name} is still active: only a retired character can be made an NPC."
    name = troupe_import.same_name(copy_name(character, ticked))
    taken = db.scalars(
        select(Character.name).where(
            Character.kind == "npc", Character.owner_troupe_id == troupe.id
        )
    )
    if any(troupe_import.same_name(n) == name for n in taken):
        return f"The troupe already has an NPC named {copy_name(character, ticked)}."
    return None


def retire_and_copy(
    db: Session,
    staff: User,
    character: Character,
    troupe: Troupe,
    ticked: Ticked,
    reason: leaving.Reason,
    note: str,
    listed: bool,
) -> backup.Imported:
    """Staff retire the active `character` and make an NPC of it, in one step: its
    player is told it was retired, and why, and not of the NPC. Callers lock it, and
    commit both together."""
    refused = refusal(db, character, troupe, ticked, retiring=True)
    if refused is not None:
        raise conflict(refused)
    found = make(
        db,
        staff,
        character,
        troupe,
        ticked,
        retire=lambda: leaving.retire(db, staff, character, reason, note, listed),
    )
    if character.player_id != staff.id:
        said = f"{staff.display_name} retired {character.name}: {leaving.reason_name(reason)}."
        notifications.notify(
            db,
            [character.player_id],
            "character.retired",
            f"{said} {note.strip()}".strip(),
            f"/characters/{character.id}",
            troupe_id=troupe.id,
            character_id=character.id,
        )
    return found


def copy_as_npc(
    db: Session, staff: User, character: Character, troupe: Troupe, ticked: Ticked = NOTHING
) -> backup.Imported:
    """A copy of the retired `character` as a sheeted NPC of `troupe`, its home, which
    takes what is `ticked`. Callers commit."""
    refused = refusal(db, character, troupe, ticked)
    if refused is not None:
        raise conflict(refused)
    return make(db, staff, character, troupe, ticked)


def make(
    db: Session,
    staff: User,
    character: Character,
    troupe: Troupe,
    ticked: Ticked,
    retire: Callable[[], None] | None = None,
) -> backup.Imported:
    """The NPC, with what it takes; `retire` retires the character once what is ticked
    has left it, so a bond that goes to the NPC doesn't fade, and before the NPC is
    given its titles, which retiring gives up."""
    root = pictures.upload_dir()
    document = backup.export(db, character, root=root)
    document = document.model_copy(
        update={
            "character": document.character.model_copy(
                update={"name": copy_name(character, ticked)}
            )
        }
    )
    # One entry of its own for the whole copy, not the import's and the backstory's.
    with audit.quiet(db):
        found = troupe_import.fill_npc(
            db, staff, troupe, document, root=root, files={}, write_pictures=True
        )
    npc = found.character
    # What the file carries only by name, copied as the original has it.
    npc.sire_id = character.sire_id
    npc.sire_name = character.sire_name
    npc.sire_clan = character.sire_clan
    npc.sire_secret = character.sire_secret
    npc.domitor_id = character.domitor_id
    npc.domitor_name = character.domitor_name
    npc.feeding_numbers = (
        dict(character.feeding_numbers) if character.feeding_numbers is not None else None
    )
    npc.visible_note = character.visible_note
    db.flush()
    had = npc_carrying.held(db, character, troupe)
    carried = npc_carrying.carry(db, staff, character, npc, troupe, ticked)
    if retire is not None:
        retire()
    if ticked.titles:
        npc_carrying.give_titles(db, staff, troupe, npc, had.titles, had.active)
    # Its own wording says what it took (horatio.api.roster).
    took = {"kind": "carrying", "carried": carried} if carried else {}
    player = db.get(User, character.player_id)
    handle = player.handle if player is not None else ""
    left_out = [i.label for i in found.items if i.status == "cannot"]
    audit.record(
        db,
        staff,
        COPIED_FROM,
        troupe_id=troupe.id,
        character_id=npc.id,
        original=character.name,
        original_id=character.id,
        from_handle=handle,
        left_out=len(left_out),
        **took,
    )
    audit.record(
        db,
        staff,
        COPIED_AS_NPC,
        troupe_id=troupe.id,
        character_id=character.id,
        npc=npc.name,
        npc_id=npc.id,
        **took,
    )
    return found
