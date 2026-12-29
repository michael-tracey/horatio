"""Setting an NPC's own numbers (issue #1691, horatio.rules.npc_numbers): its troupe's
staff give it more or less than the book does, on its page. What it then has is
`horatio.play.numbers`, which the Play View, scenes and print read.

They go with the NPC: kept through Reset, archiving and being made a full sheet, and
in its export and import. A player's character has none, so an NPC given to a player
loses them (horatio.npc_gifts), which staff are told first.
"""

import uuid
from collections.abc import Sequence
from dataclasses import replace

from sqlalchemy.orm import Session

from horatio import audit, npcs, play
from horatio.models import Character, User
from horatio.rules.npc_numbers import NumbersError, Own, Track, check, told
from horatio.sheets import unprocessable


def put(db: Session, npc: Character, own: Own) -> Own:
    """Keep `own` as the NPC's numbers, in place of what was set, if it can have them.
    A track with an id it has keeps its taps; any other is new."""
    before = npcs.own_numbers(npc)
    book = play.numbers(db, npc)
    members = npcs.stock_of(db, npc).count if npc.npc_form == "stock" else 1
    try:
        found = check(own, book, members if members > 1 else 0)
    except NumbersError as error:
        raise unprocessable(str(error)) from error
    known = {t.id for t in before.tracks}
    tracks: list[Track] = []
    for track in found.tracks:
        if track.id in known:
            known.remove(track.id)
            tracks.append(track)
        else:
            tracks.append(replace(track, id=uuid.uuid4().hex[:12]))
    gone = {**before.gone, **{t.id: t.name for t in before.tracks if t.id in known}}
    kept = replace(found, tracks=tuple(tracks), gone=gone)
    npc.npc_numbers = kept.kept()
    db.flush()
    return kept


def set_numbers(db: Session, staff: User, npc: Character, own: Own) -> None:
    """Set the NPC's own numbers as staff give them, all at once: what is left out goes
    back to Horatio's."""
    before = npcs.own_numbers(npc)
    kept = put(db, npc, own)
    if kept == before:
        return
    audit.record(
        db,
        staff,
        "npc.numbers_changed",
        troupe_id=npc.owner_troupe_id,
        character_id=npc.id,
        what="; ".join(told(kept)) or "all as Horatio works them out",
    )


def with_ids(npc: Character, tracks: Sequence[tuple[str, int]]) -> tuple[Track, ...]:
    """Tracks known by name, from a file, each with the id of the NPC's track of that
    name now, so what is marked on it stays."""
    here = {t.name.casefold(): t.id for t in npcs.own_numbers(npc).tracks}
    return tuple(Track(here.get(name.casefold(), ""), name, boxes) for name, boxes in tracks)
