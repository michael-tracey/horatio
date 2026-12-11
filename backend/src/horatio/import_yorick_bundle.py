"""What importing a bundle from Yorick's database does beyond the print import
(horatio.import_yorick_print, #1386), once each character is an NPC of the troupe.

**Its player.** A character whose player in Yorick has an account here, under the
same email (ignoring case), is given to them (horatio.npc_gifts): at home in the
troupe and accepted, its sheet bought at the troupe's prices, and what Yorick says it
has unspent carried over as its own award, so its XP stands as it did in Yorick. The
player isn't told by the bell: the troupe tells its players it has moved. Their
account takes Yorick's id for them, where it has none. A character whose player has no
account here stays an NPC, to give them when they sign up: import a newer bundle
then, or give it by hand. No account is ever made, and no email sent.

**Its XP history and change log** are kept in its log, a line each, as Yorick had
them ("From Yorick's XP history, 3 Jan 2026: Game attendance (+2 earned)"): Horatio's
own XP starts from the award above, as Yorick's prices aren't the troupe's (#1386,
option (b)). Importing again adds only the lines not kept before.

**The troupe** takes Yorick's id for it, where it has none, so a bundle of another
troupe can't be imported into it by mistake.

A dry run does all of this but give the characters, and says what it would do.
"""

import uuid
from collections import Counter
from collections.abc import Mapping, Sequence
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from horatio import audit, npc_gifts
from horatio.import_yorick_print import Result, plural
from horatio.models import AuditEvent, Character, Troupe, User
from horatio.yorick_bundle import Bundle, BundleCharacter, History, Owner, kinds, troupe_id_of

XP_HISTORY = "npc.yorick_xp"
CHANGE_LOG = "npc.yorick_change"
HISTORY = (XP_HISTORY, CHANGE_LOG)
CARRIED_REASON = "unspent in Yorick"
DONE = ("made", "updated", "overwritten")


def troupe_refusal(db: Session, troupe: Troupe, manifest: Mapping[str, Any]) -> str | None:
    """Why the bundle with this manifest can't be imported into this troupe, or None if
    it can."""
    troupe_id = troupe_id_of(manifest)
    if troupe.legacy_id is not None and troupe.legacy_id != troupe_id:
        return (
            f"This bundle is of another troupe in Yorick ({manifest['troupe'].get('name')})"
            f" than the one {troupe.name} was brought across from."
        )
    other = db.scalar(
        select(Troupe.name).where(Troupe.legacy_id == troupe_id, Troupe.id != troupe.id)
    )
    if other is not None:
        return f"{other} here was brought across from that troupe in Yorick already."
    return None


def accounts(db: Session, people: Sequence[Owner]) -> dict[str, User]:
    """The accounts here of people in Yorick, by their email in Yorick."""
    emails = {p.email for p in people if p.email}
    if not emails:
        return {}
    found = db.scalars(
        select(User).where(func.lower(User.email).in_(emails), User.merged_into_id.is_(None))
    )
    return {u.email.casefold(): u for u in found}


def keep_history(db: Session, npc: Character, history: History) -> int:
    """Its XP history and change log from Yorick in its log, the lines not kept before.
    How many lines it added."""
    kept = set(
        db.scalars(
            select(AuditEvent.data["source_id"].astext).where(
                AuditEvent.character_id == npc.id, AuditEvent.action.in_(HISTORY)
            )
        )
    )
    added = 0
    for notation in history.notations:
        if notation.object_id not in kept:
            audit.record(
                db,
                None,
                XP_HISTORY,
                character_id=npc.id,
                source_id=notation.object_id,
                when=notation.entered,
                text=notation.text,
            )
            added += 1
    for change in history.changes:
        if change.object_id not in kept:
            audit.record(
                db,
                None,
                CHANGE_LOG,
                character_id=npc.id,
                source_id=change.object_id,
                when=change.at,
                text=change.text,
            )
            added += 1
    return added


def xp_notes(character: BundleCharacter, history: History) -> list[str]:
    earned, spent = character.earned, character.spent
    if earned is None or spent is None:
        return ["Yorick's XP: the bundle doesn't say what it earned and spent."]
    notes = [f"Yorick's XP: {earned} earned, {spent} spent, {earned - spent} unspent."]
    if history.notations:
        summed = (
            sum(n.earned for n in history.notations),
            sum(n.spent for n in history.notations),
        )
        if summed != (earned, spent):
            notes.append(
                f"Its XP history in Yorick adds up to {summed[0]} earned and {summed[1]} spent,"
                " not its totals: the totals are carried over."
            )
    return notes


def carried(character: BundleCharacter) -> int:
    return max(min(character.unspent or 0, npc_gifts.CARRIED_MAX), 0)


def finish(
    db: Session,
    actor: User,
    troupe: Troupe,
    bundle: Bundle,
    results: Sequence[Result],
    *,
    dry_run: bool,
) -> None:
    """After the characters are in: their players, XP, history, and the troupe's id."""
    by_id = {c.printed.legacy_id: c for c in bundle.vampires}
    players = accounts(db, [c.owner for c in bundle.vampires if c.owner is not None])
    for result in results:
        character = by_id[result.printed.legacy_id]
        # Read now, a character at a time: the bundle's history is most of it (#1406).
        history = bundle.history(character)
        owner = character.owner
        result.player_email = owner.email if owner else None
        result.notes += xp_notes(character, history)
        waiting = sum(c.approved is False for c in history.changes)
        if waiting:
            result.notes.append(
                f"{plural(waiting, 'change')} waiting for approval in Yorick: put"
                f" {'it' if waiting == 1 else 'them'} through the troupe's approvals here by hand."
            )
        if result.outcome not in DONE or result.character_id is None:
            continue
        npc = db.get_one(Character, uuid.UUID(result.character_id))
        added = keep_history(db, npc, history)
        if added:
            result.notes.append(
                f"{plural(added, 'line')} of Yorick's history {'to be ' if dry_run else ''}kept in"
                " its log."
            )
        player = players.get(owner.email) if owner and owner.email else None
        if player is None:
            result.notes.append(
                "Its player in Yorick has no email in the bundle: it stays an NPC."
                if owner is None or owner.email is None
                else "Its player in Yorick has no account here under their email: it stays an"
                " NPC, to give them once they sign up."
            )
            continue
        if player.legacy_id is None and owner is not None:
            taken = db.scalar(select(User.id).where(User.legacy_id == owner.object_id))
            if taken is None:
                player.legacy_id = owner.object_id
        why = npc_gifts.refusal(db, npc, player)
        if why is not None:
            result.notes.append(f"Not given to @{player.handle}: {why}")
            continue
        xp = carried(character)
        with_xp = f", with {xp} XP unspent in Yorick carried over" if xp else ""
        if dry_run:
            result.notes.append(f"To be given to its player, @{player.handle}{with_xp}.")
            continue
        npc_gifts.give(db, actor, npc, player, xp, CARRIED_REASON, notify_player=False)
        result.notes.append(f"Given to its player, @{player.handle}{with_xp}.")
    if not dry_run and troupe.legacy_id is None:
        troupe.legacy_id = bundle.troupe_id
    db.flush()


def summary(db: Session, troupe: Troupe, bundle: Bundle, results: Sequence[Result]) -> list[str]:
    """What the report says of the bundle as a whole, besides its characters."""
    yorick = bundle.manifest["troupe"]
    lines = [
        f"Exported from Yorick's database on {bundle.manifest.get('exported_at', '')[:10]}:"
        f" the troupe {yorick.get('name') or yorick['objectId']}"
        + (f", in {bundle.troupe.get('location')}" if bundle.troupe.get("location") else "")
        + "."
        + (
            ""
            if troupe.legacy_id == bundle.troupe_id
            else f" {troupe.name} takes its id there ({bundle.troupe_id}) when it is imported."
        )
    ]
    others = kinds(bundle.characters)
    if others:
        lines.append(
            "Left out, as Horatio imports only Yorick's vampires: "
            + ", ".join(
                f"{plural(n, 'character')} of the type {k}" for k, n in sorted(others.items())
            )
            + "."
        )
    states = Counter(c.state or "(none)" for c in bundle.vampires)
    lines.append(
        "Their states in Yorick: "
        + ", ".join(f"{state} {n}" for state, n in sorted(states.items()))
        + "."
    )
    given = sum(any(n.startswith(("Given to", "To be given to")) for n in r.notes) for r in results)
    held = sum(any("stays an NPC" in n for n in r.notes) for r in results)
    lines.append(
        f"Players: {plural(given, 'character')} given (or to be given) to their players here by"
        f" email, {held} staying NPCs until their players sign up."
    )
    people = accounts(db, [p for _, p in bundle.staff])
    if bundle.staff:
        named = [
            f"{title} "
            + (f"@{people[p.email].handle}" if p.email in people else "(no account here)")
            for title, p in bundle.staff
        ]
        lines.append(
            "The troupe's staff in Yorick: " + "; ".join(named) + ". Staff here are set by hand."
        )
    return lines
