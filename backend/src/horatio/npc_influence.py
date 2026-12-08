"""The troupe's NPCs' influence in a downtime cycle, entered by staff many at once
(issue #1363), on the cycle's NPC influence tab.

NPCs fill in no downtime form of their own. Their spends go straight into the
influence log (horatio.influence_log) with the source "npc", in the cycle, dated
when staff save them, so lookups, discovery blocks, the charts and each NPC's
influence history find them as they find any other entry.

**Who is listed.** The troupe's own sheeted NPCs, not retired and not Quick NPCs,
with a rating in Elite or Underworld influence, or with spends already in this
cycle. Each shows its ratings and its own specialisations, its actions this cycle
(one per dot under the troupe's allowance rules, as a participant's would be
worked out from its sheet), and how many of them the log already holds for it in
this cycle, from any source.

**Assigned NPCs** (horatio.npc_assignments, #1341) are shown with whom they are
assigned to and where their downtime stands, but take no spends here: the person
they are assigned to spends their influence in their downtime, as a player does
(horatio.downtime_players, #1361). Where it stands comes from its participant and
submission rows: not started, in draft, or submitted; or not in the cycle at all,
if staff took it out of it.

**Saving** writes every spend at once, or none. A spend that repeats one already
entered here for the cycle (the same NPC, type, action, specialisation and
purpose) adds to its times, as a repeated downtime answer does. A targeted action
with no target is marked as needing details, for staff to finish on the log; a
Defend with none protects the NPC's own influence.

**Warnings, never refusals,** as in the Log influence tool: spends that take an
NPC past its actions for the cycle, and actions above its rating (one less with
one of its own specialisations, MET: VtM core p. 512). Staff may mean either.

"Copy last cycle" offers each NPC's spends entered here in the troupe's cycle
before this one, for staff to change and save again.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Literal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from horatio import audit, influence, influence_log, influence_targets, quick_npcs
from horatio.downtimes import allowance_sheet, effective_allowance
from horatio.influence import InfluenceType, Standing
from horatio.models import (
    Character,
    CycleParticipant,
    DowntimeCycle,
    InfluenceEntry,
    NpcAssignment,
    Submission,
    Troupe,
    User,
)
from horatio.rules.allowance import allowance
from horatio.rules.store import read_troupe_rules
from horatio.sheets import conflict, unprocessable

SOURCE = "npc"

# Where an assigned NPC's downtime stands in the cycle.
DowntimeState = Literal["not_taking_part", "not_started", "draft", "submitted"]


@dataclass
class TypeUse:
    """One NPC's influence of one type in the cycle."""

    standing: Standing
    # Its actions of the type this cycle.
    actions: int
    # Actions of the type the log holds for it in the cycle, times included.
    logged: int


@dataclass
class Row:
    npc: Character
    types: dict[InfluenceType, TypeUse]
    # The people it is assigned to, by name: it takes no spends here then.
    assigned_to: list[str] = field(default_factory=list)
    # Where its downtime stands, for an assigned NPC; None for the rest.
    downtime: DowntimeState | None = None
    # Its spends entered here for this cycle, and for the cycle before.
    entries: list[InfluenceEntry] = field(default_factory=list)
    previous: list[InfluenceEntry] = field(default_factory=list)


@dataclass
class Spend:
    character_id: uuid.UUID
    influence_type: InfluenceType
    action_key: str
    specialization: str = ""
    purpose: str = ""
    times: int = 1
    target: influence_targets.Target = influence_targets.NONE


@dataclass
class Saved:
    # Entries made, and entries a repeat added to.
    made: list[InfluenceEntry]
    added_to: list[InfluenceEntry]
    warnings: list[str]


def npcs(db: Session, troupe: Troupe) -> list[Character]:
    """The troupe's own sheeted NPCs, not retired and not Quick NPCs, by name."""
    return list(
        db.scalars(
            select(Character)
            .where(
                Character.kind == "npc",
                Character.npc_form == "sheeted",
                Character.owner_troupe_id == troupe.id,
                Character.status != "retired",
                quick_npcs.listed(),
            )
            .order_by(Character.name, Character.id)
        )
    )


def previous_cycle(db: Session, cycle: DowntimeCycle) -> DowntimeCycle | None:
    """The troupe's cycle before this one: the last to close before it, opened."""
    return db.scalar(
        select(DowntimeCycle)
        .where(
            DowntimeCycle.troupe_id == cycle.troupe_id,
            DowntimeCycle.id != cycle.id,
            DowntimeCycle.status != "draft",
            DowntimeCycle.closes_at < cycle.closes_at,
        )
        .order_by(DowntimeCycle.closes_at.desc(), DowntimeCycle.id.desc())
        .limit(1)
    )


def participation(
    db: Session, cycle: DowntimeCycle, npc: Character
) -> tuple[CycleParticipant | None, Submission | None]:
    participant = db.scalar(
        select(CycleParticipant).where(
            CycleParticipant.cycle_id == cycle.id,
            CycleParticipant.character_id == npc.id,
            CycleParticipant.removed_at.is_(None),
        )
    )
    if participant is None:
        return None, None
    return participant, db.scalar(
        select(Submission).where(Submission.participant_id == participant.id)
    )


def downtime_state(
    participant: CycleParticipant | None, submission: Submission | None
) -> DowntimeState:
    if participant is None:
        return "not_taking_part"
    if submission is None:
        return "not_started"
    return "submitted" if submission.status == "submitted" else "draft"


def actions_of(
    db: Session, troupe: Troupe, npc: Character, participant: CycleParticipant | None
) -> dict[InfluenceType, int]:
    """Its actions of each type this cycle: a participant's allowance, or what one
    would be, worked out from its sheet under the troupe's rules."""
    if participant is not None:
        totals = effective_allowance(db, participant)
    else:
        rules = read_troupe_rules(db, npc.splat, troupe.id)
        totals, _ = allowance(rules, allowance_sheet(db, npc))
    return {t: totals.get(influence.ACTION_KINDS[t], 0) for t in influence.TYPES}


def logged_in(
    db: Session, troupe: Troupe, cycle: DowntimeCycle, character_ids: Sequence[uuid.UUID]
) -> dict[tuple[uuid.UUID, str], int]:
    """Actions the log holds in the cycle for each character and type, times included."""
    if not character_ids:
        return {}
    found = db.execute(
        select(InfluenceEntry.character_id, InfluenceEntry.type, func.sum(InfluenceEntry.times))
        .where(
            InfluenceEntry.troupe_id == troupe.id,
            InfluenceEntry.cycle_id == cycle.id,
            InfluenceEntry.character_id.in_(character_ids),
        )
        .group_by(InfluenceEntry.character_id, InfluenceEntry.type)
    ).all()
    return {(c, t): int(n or 0) for c, t, n in found if c is not None}


def entered(
    db: Session, troupe: Troupe, cycle: DowntimeCycle | None
) -> dict[uuid.UUID, list[InfluenceEntry]]:
    """The spends entered on this tab for a cycle, by NPC, oldest first."""
    if cycle is None:
        return {}
    found: dict[uuid.UUID, list[InfluenceEntry]] = {}
    for entry in db.scalars(
        select(InfluenceEntry)
        .where(
            InfluenceEntry.troupe_id == troupe.id,
            InfluenceEntry.cycle_id == cycle.id,
            InfluenceEntry.source == SOURCE,
            InfluenceEntry.character_id.is_not(None),
        )
        .order_by(InfluenceEntry.happened_at, InfluenceEntry.type, InfluenceEntry.number)
    ):
        assert entry.character_id is not None
        found.setdefault(entry.character_id, []).append(entry)
    return found


def assignees(db: Session, troupe: Troupe) -> dict[uuid.UUID, list[str]]:
    """Whom each of the troupe's assigned NPCs is assigned to, by name."""
    found: dict[uuid.UUID, list[str]] = {}
    for character_id, name in db.execute(
        select(NpcAssignment.character_id, User.display_name)
        .join(User, User.id == NpcAssignment.user_id)
        .where(NpcAssignment.troupe_id == troupe.id)
        .order_by(NpcAssignment.created_at, NpcAssignment.id)
    ):
        found.setdefault(character_id, []).append(name)
    return found


def rows(db: Session, troupe: Troupe, cycle: DowntimeCycle) -> list[Row]:
    """The tab's rows: each NPC with influence, or with spends in the cycle."""
    characters = npcs(db, troupe)
    logged = logged_in(db, troupe, cycle, [c.id for c in characters])
    this_cycle = entered(db, troupe, cycle)
    last_cycle = entered(db, troupe, previous_cycle(db, cycle))
    assigned = assignees(db, troupe)
    found: list[Row] = []
    for npc in characters:
        held = influence.standings(db, npc)
        spent = any(logged.get((npc.id, t)) for t in influence.TYPES)
        if all(s.rating <= 0 for s in held.values()) and not spent:
            continue
        participant, submission = participation(db, cycle, npc)
        actions = actions_of(db, troupe, npc, participant)
        names = assigned.get(npc.id, [])
        found.append(
            Row(
                npc=npc,
                types={
                    t: TypeUse(held[t], actions[t], logged.get((npc.id, t), 0))
                    for t in influence.TYPES
                },
                assigned_to=names,
                downtime=downtime_state(participant, submission) if names else None,
                entries=this_cycle.get(npc.id, []),
                previous=last_cycle.get(npc.id, []),
            )
        )
    return found


# --- saving -----------------------------------------------------------------------------


def needs_target(spend: Spend) -> bool:
    """A targeted action saved with nothing to aim at, for staff to finish on the
    log. A Defend with none protects the NPC's own influence."""
    if spend.action_key not in influence_targets.TARGETED or spend.action_key == influence.DEFEND:
        return False
    t = spend.target
    return t.character_id is None and t.entry_id is None and not t.activity.strip()


def repeat_of(
    db: Session, troupe: Troupe, cycle: DowntimeCycle, spend: Spend
) -> InfluenceEntry | None:
    """A spend already entered here for the cycle that this one repeats. Targeted
    actions are never merged: each keeps its own target."""
    if spend.action_key in influence_targets.TARGETED:
        return None
    candidates = db.scalars(
        select(InfluenceEntry).where(
            InfluenceEntry.troupe_id == troupe.id,
            InfluenceEntry.source == SOURCE,
            InfluenceEntry.cycle_id == cycle.id,
            InfluenceEntry.character_id == spend.character_id,
            InfluenceEntry.type == spend.influence_type,
            InfluenceEntry.action_key == spend.action_key,
            InfluenceEntry.specialization == spend.specialization.strip(),
        )
    )
    return next(
        (e for e in candidates if influence_log.same_purpose(e.purpose, spend.purpose)), None
    )


def spender(
    db: Session, troupe: Troupe, character_id: uuid.UUID, assigned: dict[uuid.UUID, list[str]]
) -> Character:
    npc = db.get(Character, character_id)
    if (
        npc is None
        or npc.kind != "npc"
        or npc.npc_form != "sheeted"
        or npc.owner_troupe_id != troupe.id
        or npc.status == "retired"
        or npc.quick_npc
    ):
        raise unprocessable("Only this troupe's sheeted NPCs spend influence here.")
    names = assigned.get(npc.id)
    if names:
        raise conflict(
            f"{npc.name} is assigned to {', '.join(names)}, who spends its influence "
            "in its downtime."
        )
    return npc


def warnings(
    db: Session,
    troupe: Troupe,
    cycle: DowntimeCycle,
    spends: Sequence[tuple[Character, Spend]],
) -> list[str]:
    """What the spends would do that staff may not mean: go past an NPC's actions in
    the cycle, or take an action above its rating."""
    found: list[str] = []
    rules = influence_log.troupe_rules(db, troupe.id)
    characters = {npc.id: npc for npc, _ in spends}
    logged = logged_in(db, troupe, cycle, list(characters))
    standings = {i: influence.standings(db, npc) for i, npc in characters.items()}
    for npc, spend in spends:
        standing = standings[npc.id][spend.influence_type]
        action = influence.find(rules, spend.influence_type, spend.action_key)
        if action is not None and not standing.reachable(action, spend.specialization.strip()):
            type_name = influence.TYPE_NAMES[spend.influence_type]
            found.append(
                f"{npc.name}: {action.label} needs {type_name} {action.level}, or "
                f"{(action.level or 1) - 1} with one of its {type_name} specialisations; "
                f"it has {type_name} {standing.rating}."
            )
    adding: dict[tuple[uuid.UUID, InfluenceType], int] = {}
    for npc, spend in spends:
        key = (npc.id, spend.influence_type)
        adding[key] = adding.get(key, 0) + spend.times
    for (character_id, influence_type), more in adding.items():
        npc = characters[character_id]
        participant, _ = participation(db, cycle, npc)
        has = actions_of(db, troupe, npc, participant)[influence_type]
        total = logged.get((character_id, influence_type), 0) + more
        if total > has:
            type_name = influence.TYPE_NAMES[influence_type]
            found.append(
                f"{npc.name} has {has} {type_name} {'action' if has == 1 else 'actions'} "
                f"in {cycle.name}, and this makes {total}."
            )
    return found


def details(spend: Spend, cycle: DowntimeCycle, happened_at: datetime) -> influence_log.Details:
    return influence_log.Details(
        influence_type=spend.influence_type,
        happened_at=happened_at,
        character_id=spend.character_id,
        specialization=spend.specialization,
        action_key=spend.action_key,
        purpose=spend.purpose,
        times=spend.times,
        cycle_id=cycle.id,
        needs_details=needs_target(spend),
        target=spend.target,
    )


def save(
    db: Session, actor: User, troupe: Troupe, cycle: DowntimeCycle, spends: Sequence[Spend]
) -> Saved:
    """Enter the spends in the log, all of them or, on any error, none: the caller
    commits only when this returns."""
    if cycle.troupe_id != troupe.id:
        raise unprocessable("That cycle is another troupe's.")
    if cycle.status == "draft":
        raise conflict("Open the cycle before entering its NPCs' influence.")
    if not spends:
        raise unprocessable("Add a spend first.")
    assigned = assignees(db, troupe)
    happened_at = datetime.now(UTC)
    checked = [
        (spender(db, troupe, s.character_id, assigned), s, details(s, cycle, happened_at))
        for s in spends
    ]
    # Every spend is checked before any is written, so a bad one writes nothing.
    for _, _, d in checked:
        influence_log.checked(db, troupe.id, d)
    found = warnings(db, troupe, cycle, [(npc, s) for npc, s, _ in checked])
    rules = influence_log.troupe_rules(db, troupe.id)
    made: list[InfluenceEntry] = []
    added_to: list[InfluenceEntry] = []
    for _, spend, d in checked:
        repeat = repeat_of(db, troupe, cycle, spend)
        if repeat is not None:
            repeat.times += spend.times
            db.flush()
            audit.record(
                db,
                actor,
                "influence.repeated",
                troupe_id=troupe.id,
                times=repeat.times,
                **influence_log.describe(rules, repeat),
            )
            if repeat not in made and repeat not in added_to:
                added_to.append(repeat)
            continue
        made.append(influence_log.add_entry(db, actor, troupe, d, source=SOURCE))
    return Saved(made=made, added_to=added_to, warnings=found)
