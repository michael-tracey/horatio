"""Flaws that cost an action every cycle (#1375): upkeep a character pays in downtime,
or bears what follows at its next game.

**The book.** Two clan flaws in Volume 2 take a downtime action each time, as a
chore: Humble Gardener (Tzimisce, Vol. 2 p. 278), one action between games tending
the homeland's plants, or the next game starts with a Beast trait; and Spell
Components (Tremere, p. 277), one action a month gathering them, which another
character may spend for them, or using Thaumaturgy costs 1 Willpower, for an hour's
use. A third, Feeding Fetish (Malkavian, p. 274), is one more feeding action or half
Blood: that is a feeding modifier (bns_met_vampire.toml), and the Feeding section asks
for it as it asks for any other.

**The rule is data**, an `upkeep` property on the flaw (bns_met_vampire_traits.toml):
the `action_kind` and how many `actions` it costs, whether another character may pay
it (`delegable`), and what follows when it goes unpaid: `unpaid = "beast"` puts
`beast` Beast traits on the next game (horatio.play.add_beast, as a diablerie does);
`unpaid = "reminder"` shows `unpaid_text` on the Play View until a later cycle closes
with it paid. A troupe's own flaw can carry one the same way.

**On the downtime form** each upkeep the character's sheet holds is a line of its own,
apart from the questions: pay it from the allowance, have another character do it
(where the flaw allows: named, for staff to see), or leave it unpaid. Paid, it spends
its actions as feeding does, so the allowance shows them used (horatio.downtimes).
The choice is kept on the submission (`Submission.upkeep`); a line not chosen is
unpaid.

**When the cycle closes** (horatio.downtimes.close_cycle) each character still taking
part bears what follows for each upkeep it holds and left unpaid: one whose downtime
wasn't submitted left it unpaid too. Staff can waive one for a participant on the
Participants tab, while the cycle is open. A character not taking part in the cycle
isn't judged: Horatio can't tell whether it should have been.
"""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, play
from horatio.models import (
    Character,
    CharacterTrait,
    CycleParticipant,
    DowntimeCycle,
    Submission,
    TraitCategory,
    TraitDefinition,
    Troupe,
    User,
)
from horatio.rules.model import RuleSetData
from horatio.rules.store import read_troupe_rules
from horatio.sheets import conflict, sheet_rows, unprocessable

Paid = Literal["self", "delegated", "no"]
PAID: tuple[Paid, ...] = ("self", "delegated", "no")
# The most a delegate's name may be.
DELEGATE_LENGTH = 100
FLAWS = "flaws"


@dataclass(frozen=True)
class Upkeep:
    """A flaw's upkeep, as its rules data has it."""

    # The flaw's name on the sheet: "Tzimisce: Humble Gardener".
    flaw: str
    action_kind: str
    actions: int
    # Another character may spend the action for them (Spell Components).
    delegable: bool
    unpaid: Literal["beast", "reminder"]
    # Beast traits the next game starts with, left unpaid.
    beast: int
    # What follows, left unpaid, in a line: "Starts the next game with 1 Beast trait".
    unpaid_text: str
    page: str | None

    @property
    def name(self) -> str:
        """ "Humble Gardener", without the clan."""
        return self.flaw.split(": ", 1)[-1]


@dataclass(frozen=True)
class Choice:
    """How the player pays one upkeep this cycle."""

    paid: Paid = "no"
    # Who spends the action for them, when delegated.
    delegate: str = ""

    def stored(self) -> dict[str, str]:
        if self.delegate:
            return {"paid": self.paid, "delegate": self.delegate}
        return {"paid": self.paid}


def of_trait(rules: RuleSetData, name: str) -> Upkeep | None:
    """The upkeep a flaw carries, if any."""
    found: Mapping[str, Any] | None = rules.trait_properties(FLAWS, name).get("upkeep")
    if not found:
        return None
    unpaid = found.get("unpaid", "reminder")
    trait = rules.traits.get((FLAWS, name))
    return Upkeep(
        flaw=name,
        action_kind=str(found.get("action_kind", "general")),
        actions=int(found.get("actions", 1)),
        delegable=bool(found.get("delegable", False)),
        unpaid="beast" if unpaid == "beast" else "reminder",
        beast=int(found.get("beast", 0)),
        unpaid_text=str(found.get("unpaid_text", "")),
        page=trait.page_reference if trait is not None else None,
    )


def held(db: Session, character: Character, troupe_id: uuid.UUID | None = None) -> list[Upkeep]:
    """The upkeep the character's sheet carries, by its troupe's rules (its home
    troupe's unless another is given)."""
    rules = read_troupe_rules(db, character.splat, troupe_id or character.home_troupe_id)
    found: dict[str, Upkeep] = {}
    for row in sheet_rows(db, character):
        trait = row.as_rules_trait()
        if trait.category != FLAWS or trait.name in found:
            continue
        upkeep = of_trait(rules.rule_set, trait.name)
        if upkeep is not None:
            found[trait.name] = upkeep
    return list(found.values())


def held_by(
    db: Session, characters: Sequence[Character], troupe_id: uuid.UUID
) -> dict[uuid.UUID, list[Upkeep]]:
    """`held` for many characters at once, by the troupe's rules, in one query: for
    the Participants tab."""
    out: dict[uuid.UUID, list[Upkeep]] = {c.id: [] for c in characters}
    if not characters:
        return out
    splats = {c.id: c.splat for c in characters}
    rows = db.execute(
        select(CharacterTrait.character_id, TraitDefinition.name)
        .join(TraitDefinition, CharacterTrait.trait_definition_id == TraitDefinition.id)
        .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
        .where(CharacterTrait.character_id.in_(splats), TraitCategory.key == FLAWS)
        .order_by(TraitDefinition.name)
    ).all()
    for character_id, name in rows:
        rules = read_troupe_rules(db, splats[character_id], troupe_id)
        upkeep = of_trait(rules.rule_set, name)
        if upkeep is not None and all(u.flaw != name for u in out[character_id]):
            out[character_id].append(upkeep)
    return out


def choices(submission: Submission | None) -> dict[str, Choice]:
    """The choices kept on a submission, by flaw."""
    kept: Mapping[str, Any] = submission.upkeep if submission is not None else {}
    out: dict[str, Choice] = {}
    for flaw, value in kept.items():
        paid = value.get("paid") if isinstance(value, dict) else None
        if paid in PAID:
            out[flaw] = Choice(paid=paid, delegate=str(value.get("delegate", "")))
    return out


def check(upkeeps: Sequence[Upkeep], given: Mapping[str, Choice]) -> dict[str, Choice]:
    """The player's choices, checked against the upkeep the sheet carries."""
    by_flaw = {u.flaw: u for u in upkeeps}
    out: dict[str, Choice] = {}
    for flaw, choice in given.items():
        upkeep = by_flaw.get(flaw)
        if upkeep is None:
            raise unprocessable(f"This character has no upkeep for {flaw!r}.")
        if choice.paid not in PAID:
            raise unprocessable(f"Unknown way to pay upkeep: {choice.paid!r}.")
        delegate = choice.delegate.strip()
        if choice.paid == "delegated":
            if not upkeep.delegable:
                raise unprocessable(f"{upkeep.name}'s upkeep can't be done by another character.")
            if not delegate:
                raise unprocessable(f"Say who does {upkeep.name}'s upkeep for this character.")
            if len(delegate) > DELEGATE_LENGTH:
                raise unprocessable(
                    f"Who does it can be at most {DELEGATE_LENGTH} characters long."
                )
        else:
            delegate = ""
        out[flaw] = Choice(paid=choice.paid, delegate=delegate)
    return out


def spent(upkeeps: Sequence[Upkeep], chosen: Mapping[str, Choice]) -> dict[str, int]:
    """The actions of each kind the character's own upkeep spends this cycle."""
    out: dict[str, int] = {}
    for upkeep in upkeeps:
        choice = chosen.get(upkeep.flaw)
        if choice is not None and choice.paid == "self":
            out[upkeep.action_kind] = out.get(upkeep.action_kind, 0) + upkeep.actions
    return out


def stored(chosen: Mapping[str, Choice]) -> dict[str, Any]:
    return {flaw: c.stored() for flaw, c in chosen.items()}


def is_paid(upkeep: Upkeep, submission: Submission | None, participant: CycleParticipant) -> bool:
    """Paid this cycle: by the character or another, on a submitted downtime, or
    waived by staff."""
    if upkeep.flaw in (participant.upkeep_waived or []):
        return True
    if submission is None or submission.status != "submitted":
        return False
    choice = choices(submission).get(upkeep.flaw)
    return choice is not None and choice.paid in ("self", "delegated")


def set_waived(
    db: Session,
    staff: User,
    cycle: DowntimeCycle,
    participant: CycleParticipant,
    flaw: str,
    waived: bool,
) -> None:
    """Waive a participant's upkeep for this cycle, or take the waiver back."""
    if cycle.status != "open":
        raise conflict("Upkeep can only be waived while the cycle is open.")
    character = db.get_one(Character, participant.character_id)
    upkeep = next((u for u in held(db, character, cycle.troupe_id) if u.flaw == flaw), None)
    if upkeep is None:
        raise unprocessable(f"{character.name} has no upkeep for {flaw!r}.")
    kept = [f for f in (participant.upkeep_waived or []) if f != flaw]
    participant.upkeep_waived = [*kept, flaw] if waived else kept
    db.flush()
    audit.record(
        db,
        staff,
        "downtime.upkeep_waived" if waived else "downtime.upkeep_unwaived",
        troupe_id=cycle.troupe_id,
        cycle_id=cycle.id,
        character_id=character.id,
        flaw=upkeep.name,
    )


def cycle_closed(db: Session, staff: User, cycle: DowntimeCycle) -> None:
    """Each character still taking part bears what follows for each upkeep it left
    unpaid; one paid clears the reminder a cycle before left."""
    troupe = db.get(Troupe, cycle.troupe_id)
    if troupe is None:
        return
    found = db.execute(
        select(CycleParticipant, Submission)
        .outerjoin(Submission, Submission.participant_id == CycleParticipant.id)
        .where(CycleParticipant.cycle_id == cycle.id, CycleParticipant.removed_at.is_(None))
        .order_by(CycleParticipant.id)
    ).all()
    for participant, submission in found:
        character = db.get(Character, participant.character_id, with_for_update=True)
        if character is None:
            continue
        upkeeps = held(db, character, cycle.troupe_id)
        reminders = list(character.unpaid_upkeep or [])
        for upkeep in upkeeps:
            if upkeep.flaw in reminders:
                reminders.remove(upkeep.flaw)
            if is_paid(upkeep, submission, participant):
                continue
            if upkeep.unpaid == "beast" and upkeep.beast > 0:
                play.add_beast(db, character, upkeep.beast)
            else:
                reminders.append(upkeep.flaw)
            audit.record(
                db,
                staff,
                "downtime.upkeep_unpaid",
                troupe_id=troupe.id,
                cycle_id=cycle.id,
                character_id=character.id,
                flaw=upkeep.name,
                follows=upkeep.unpaid_text,
            )
        # A flaw no longer held leaves no reminder.
        held_flaws = {u.flaw for u in upkeeps}
        character.unpaid_upkeep = [f for f in reminders if f in held_flaws]
    db.flush()


def play_notes(db: Session, character: Character) -> list[str]:
    """The Play View's reminders of upkeep left unpaid: "Spell Components: upkeep
    unpaid at the last downtime. Using Thaumaturgy costs 1 Willpower… (Vol. 2, p. 277)"."""
    if not character.unpaid_upkeep:
        return []
    return [
        f"{u.name}: upkeep unpaid at the last downtime. {u.unpaid_text}"
        + (f" ({u.page})." if u.page else ".")
        for u in held(db, character)
        if u.flaw in character.unpaid_upkeep and u.unpaid == "reminder"
    ]
