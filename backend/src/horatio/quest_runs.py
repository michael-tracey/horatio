"""Running a quest's scenario (issue #1378; MET: VTM Vol. II Issue 1, pp. 101-105;
CONTEXT.md: Quest Throw).

Horatio tracked a scenario's result alone (horatio.quests). Here staff run it as the
book does: **each party member tests** (rock, paper, scissors, p. 101) and staff record
a win, a tie or a loss for each. A win succeeds; a tie succeeds with a consequence; a
loss fails with one. The scenario passes if the successes are at least half the party.
Horatio says which; staff can overrule it, saying why. A scenario tried again is a new
attempt, numbered on.

**Consequences** come from the quest's category's list (p. 103 Simple, p. 104 Complex,
p. 105 Epic; `rules/data/bns_met_vampire_quest_consequences.toml`). A type already
suffered in this scenario can't be chosen again until every type has been (p. 101);
the two the book allows only to a character with something to lose (an item; three
dots among some backgrounds) count only for those who have it. Applying one does what
the book says, with its end:

- a flaw for 60 days, or a derangement for a week or 60 days: a lasting condition
  ending on that day (horatio.lasting_conditions), giving the flaw for a while;
- Beast traits: added to the character's next game (horatio.play.add_beast);
- background dots expended: the backgrounds lowered until staff give them back
  (horatio.lowered_backgrounds), which happens by itself once the scenario is passed,
  the quest ends, or the character leaves it (p. 101: losses can't be recovered until
  the scenario is completed);
- an item: out of use until the quest is over, by itself again then, and not
  equipped at a game meanwhile;
- the rest (Blood, Willpower, time, Humanity): recorded and told, for staff to apply at
  the table or on the sheet.

**Costs** (p. 102). Nothing's Simple: a Complex or Epic scenario run at a game takes a
downtime action from each member, owed to the next cycle (horatio.downtimes.owe_actions),
unless they put in a Quest action for it this cycle; once a scenario, however often it
is tried. The Burden of Heroism: each member of an active Epic quest has 1 Willpower
held on the Play View, as Willpower out teaching is, until the quest ends or they leave.

**Checks when a party forms** (p. 101) are warnings staff may pass: a character on one
Complex or Epic quest still under way can't join another, and a leader takes no more
than two others for each dot of Leadership.
"""

import tomllib
import uuid
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from functools import cache
from typing import Literal

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from horatio import (
    audit,
    downtimes,
    equipment,
    lasting_conditions,
    locations,
    lowered_backgrounds,
    play,
    quest_actions,
    quests,
    request_cache,
)
from horatio.models import (
    BackgroundChange,
    Character,
    CharacterCondition,
    Quest,
    QuestMember,
    QuestScenario,
    QuestThrow,
    Troupe,
    User,
)
from horatio.rules.files import DATA_DIR
from horatio.sheets import conflict, unprocessable

CONSEQUENCES_FILE = DATA_DIR / "bns_met_vampire_quest_consequences.toml"
PAGES = {"simple": "p. 103", "complex": "p. 104", "epic": "p. 105"}
BOOK = "Vol. II Issue 1"
Outcome = Literal["win", "tie", "loss"]
OUTCOMES: tuple[Outcome, ...] = ("win", "tie", "loss")
UNDER_WAY = "active"


def now() -> datetime:
    return datetime.now(UTC)


# --- the book's consequences ---------------------------------------------------------------


@dataclass(frozen=True)
class Consequence:
    key: str
    name: str
    # beast | flaw | derangement | backgrounds | item | note
    kind: str
    page: str
    amount: int = 0
    days: int = 0
    flaw: str | None = None
    backgrounds: tuple[str, ...] = ()
    # "item" or "backgrounds": the book allows it only to a character with that to lose.
    needs: str | None = None


@cache
def all_consequences() -> dict[str, tuple[Consequence, ...]]:
    raw = tomllib.loads(CONSEQUENCES_FILE.read_text())
    return {
        category: tuple(
            Consequence(
                key=c["key"],
                name=c["name"],
                kind=c["kind"],
                page=c["page"],
                amount=c.get("amount", 0),
                days=c.get("days", 0),
                flaw=c.get("flaw"),
                backgrounds=tuple(c.get("backgrounds", ())),
                needs=c.get("needs"),
            )
            for c in raw[category]
        )
        for category in ("simple", "complex", "epic")
    }


def consequences(category: str) -> tuple[Consequence, ...]:
    """The consequences of a quest's category, in the book's order."""
    return all_consequences()[category]


def consequence(category: str, key: str) -> Consequence | None:
    return next((c for c in consequences(category) if c.key == key), None)


# --- what a member could lose --------------------------------------------------------------


@dataclass(frozen=True)
class Losable:
    """What a party member has that the item and backgrounds consequences take."""

    items: tuple[tuple[uuid.UUID, str], ...]
    # (trait, detail, dots it stands at now) among the backgrounds the book names.
    backgrounds: tuple[tuple[str, str, int], ...]


def losable(db: Session, character: Character, category: str) -> Losable:
    out = out_of_use(db, [character.id])
    items = tuple((i.id, i.name) for i in equipment.items_of(db, character) if i.id not in out)
    named = {b for c in consequences(category) for b in c.backgrounds}
    backgrounds = tuple(
        (c.trait, c.detail, c.now)
        for c in lowered_backgrounds.choices(db, character)
        if c.trait in named and c.now > 0
    )
    return Losable(items=items, backgrounds=backgrounds)


def available(c: Consequence, has: Losable) -> bool:
    """Whether the character can be given it: the book allows the item and backgrounds
    ones only to a character with that to lose (p. 103)."""
    if c.needs == "item":
        return bool(has.items)
    if c.needs == "backgrounds":
        return sum(dots for trait, _, dots in has.backgrounds if trait in c.backgrounds) >= c.amount
    return True


def allowed(category: str, key: str, used: Counter[str], has: Losable) -> bool:
    """A type already suffered in the scenario can't be chosen again until every type
    has been (p. 101): among those this character could be given, `key` must be one
    used least so far."""
    choosable = [c.key for c in consequences(category) if available(c, has)]
    if key not in choosable:
        return False
    return used[key] == min(used[k] for k in choosable)


# --- the half rule -------------------------------------------------------------------------


def successes(outcomes: Sequence[str]) -> int:
    return sum(1 for o in outcomes if o in ("win", "tie"))


def half_rule(outcomes: Sequence[str]) -> Literal["passed", "failed"]:
    """Passed if the successes are at least half the party (p. 101)."""
    return "passed" if successes(outcomes) * 2 >= len(outcomes) else "failed"


# --- running it ----------------------------------------------------------------------------


@dataclass(frozen=True)
class Expended:
    trait: str
    detail: str
    dots: int


@dataclass(frozen=True)
class Asked:
    """One member's test as staff record it."""

    character_id: uuid.UUID
    outcome: str
    consequence: str | None = None
    # A derangement's name.
    detail: str = ""
    item_id: uuid.UUID | None = None
    expended: tuple[Expended, ...] = field(default_factory=tuple[Expended, ...])


def throws_of(db: Session, scenario: QuestScenario) -> list[QuestThrow]:
    return list(
        db.scalars(
            select(QuestThrow)
            .where(QuestThrow.scenario_id == scenario.id)
            .order_by(QuestThrow.attempt, QuestThrow.id)
        )
    )


def quest_throws(db: Session, quest: Quest) -> list[QuestThrow]:
    return list(
        db.scalars(
            select(QuestThrow)
            .where(QuestThrow.quest_id == quest.id)
            .order_by(QuestThrow.attempt, QuestThrow.id)
        )
    )


def used_in(throws: Sequence[QuestThrow]) -> Counter[str]:
    return Counter(t.consequence for t in throws if t.consequence)


@dataclass(frozen=True)
class Checked:
    asked: Asked
    character: Character
    consequence: Consequence | None


def check(
    db: Session, quest: Quest, scenario: QuestScenario, asked: Sequence[Asked]
) -> list[Checked]:
    """Each member's test, checked: one for each of the party, each tie and loss with a
    consequence it may have, in the order given. Or 422."""
    party = quests.party(db, quest)
    by_id = {c.id: c for c in party}
    seen: set[uuid.UUID] = set()
    for a in asked:
        if a.character_id not in by_id:
            raise unprocessable("Record tests only for the quest's party.")
        if a.character_id in seen:
            raise unprocessable(f"{by_id[a.character_id].name} has two tests.")
        seen.add(a.character_id)
    missing = [c.name for c in party if c.id not in seen]
    if missing:
        raise unprocessable(f"Record a test for each of the party: {', '.join(missing)}.")
    used = used_in(throws_of(db, scenario))
    out: list[Checked] = []
    for a in asked:
        character = by_id[a.character_id]
        if a.outcome not in OUTCOMES:
            raise unprocessable("A test is a win, a tie or a loss.")
        if a.outcome == "win":
            if a.consequence:
                raise unprocessable(f"{character.name} won: a win has no consequence.")
            out.append(Checked(a, character, None))
            continue
        if not a.consequence:
            raise unprocessable(f"Choose {character.name}'s consequence for the {a.outcome}.")
        c = consequence(quest.category, a.consequence)
        if c is None:
            raise unprocessable(f"That isn't a consequence of a {quest.category} quest.")
        has = losable(db, character, quest.category)
        if not available(c, has):
            raise unprocessable(
                f"{character.name} has nothing to lose to {c.name.lower()} ({BOOK}, {c.page})."
            )
        if not allowed(quest.category, c.key, used, has):
            raise unprocessable(
                f"{c.name} was suffered already in this scenario: choose another until "
                f"every consequence has been ({BOOK}, p. 101)."
            )
        check_details(c, a, character, has)
        used[c.key] += 1
        out.append(Checked(a, character, c))
    return out


def check_details(c: Consequence, a: Asked, character: Character, has: Losable) -> None:
    if c.kind == "derangement" and not a.detail.strip():
        raise unprocessable(f"Name {character.name}'s derangement.")
    if c.kind == "item" and (a.item_id is None or a.item_id not in {i for i, _ in has.items}):
        raise unprocessable(f"Choose which of {character.name}'s items is out of use.")
    if c.kind == "backgrounds":
        standing = {(t, d): dots for t, d, dots in has.backgrounds if t in c.backgrounds}
        total = 0
        for e in a.expended:
            if e.dots < 1:
                raise unprocessable("Expend at least 1 dot of each background chosen.")
            if (e.trait, e.detail) not in standing:
                raise unprocessable(
                    f"{character.name} has no {lowered_backgrounds.named(e.trait, e.detail)} "
                    "to expend."
                )
            if e.dots > standing[(e.trait, e.detail)]:
                raise unprocessable(
                    f"{lowered_backgrounds.named(e.trait, e.detail)} is at "
                    f"{standing[(e.trait, e.detail)]} now."
                )
            total += e.dots
        if total != c.amount:
            raise unprocessable(f"Expend {c.amount} dots in all among {', '.join(c.backgrounds)}.")


def run(
    db: Session,
    staff: User,
    quest: Quest,
    scenario: QuestScenario,
    asked: Sequence[Asked],
    *,
    result: Literal["passed", "failed"] | None,
    overruled: str,
    text: str | None,
    ends: bool,
) -> None:
    """Record each member's test in the scenario, apply the consequences, and send its
    result: the half rule's, or staff's with why."""
    quests.ensure_active(quest)
    if quest.downtime_only:
        raise conflict(
            "This quest is downtime only: its results are recorded from a Quest action "
            "in a downtime cycle."
        )
    if scenario.result == "passed":
        raise conflict(f"Scenario {scenario.number} is already passed.")
    current = quests.current_scenario(db, quest)
    if current is None or current.id != scenario.id:
        raise conflict(f"Scenario {scenario.number} isn't the one the party faces next.")
    checked = check(db, quest, scenario, asked)
    by_rule = half_rule([c.asked.outcome for c in checked])
    chosen = result or by_rule
    overruled = overruled.strip()
    if chosen != by_rule and not overruled:
        raise unprocessable(
            f"By the members' tests the scenario {by_rule}: say why it {chosen} instead."
        )
    troupe = db.get_one(Troupe, quest.troupe_id)
    before = throws_of(db, scenario)
    attempt = max((t.attempt for t in before), default=0) + 1
    tested_before = {t.character_id for t in before}
    for c in checked:
        row = QuestThrow(
            quest_id=quest.id,
            scenario_id=scenario.id,
            attempt=attempt,
            character_id=c.character.id,
            character_name=c.character.name,
            outcome=c.asked.outcome,
            consequence=c.consequence.key if c.consequence else None,
            consequence_name=c.consequence.name if c.consequence else "",
            detail=c.asked.detail.strip(),
            recorded_by=staff.id,
        )
        if c.consequence is not None:
            row.applied = apply(db, staff, quest, scenario, troupe, c)
        db.add(row)
    db.flush()
    owe(db, staff, quest, scenario, [c.character for c in checked], tested_before)
    quests.log(
        db,
        quest,
        staff,
        f"ran scenario {scenario.number}"
        + (f" (attempt {attempt})" if attempt > 1 else "")
        + ": "
        + "; ".join(throw_line(c) for c in checked),
    )
    scenario.overruled = overruled if chosen != by_rule else ""
    if scenario.overruled:
        quests.log(db, quest, staff, f"marked it {chosen} against the tests: {overruled}")
    quests.send_result(db, staff, quest, scenario, chosen, text, ends=ends)
    audit.record(
        db,
        staff,
        "quest.run",
        troupe_id=quest.troupe_id,
        quest=quest.name,
        scenario=scenario.number,
        attempt=attempt,
        result=chosen,
    )


def throw_line(c: Checked) -> str:
    said = {"win": "won", "tie": "tied", "loss": "lost"}[c.asked.outcome]
    line = f"{c.character.name} {said}"
    if c.consequence is not None:
        line += f" ({c.consequence.name}" + (f": {c.asked.detail}" if c.asked.detail else "") + ")"
    return line


def source_of(quest: Quest, scenario: QuestScenario) -> str:
    return f"The quest {quest.name}, scenario {scenario.number}"


def apply(
    db: Session,
    staff: User,
    quest: Quest,
    scenario: QuestScenario,
    troupe: Troupe,
    c: Checked,
) -> dict[str, object]:
    """Do what the consequence says (p. 101: it is suffered at once), and say what was
    done, to show and release it."""
    consequence = c.consequence
    assert consequence is not None
    character = c.character
    page = f"{BOOK}, {consequence.page}"
    match consequence.kind:
        case "beast":
            play.add_beast(db, character, consequence.amount)
            return {"beast": consequence.amount}
        case "flaw" | "derangement":
            derangement = consequence.kind == "derangement"
            flaw = "Derangement" if derangement else consequence.flaw
            name = f"Derangement: {c.asked.detail.strip()}" if derangement else str(flaw)
            ends_on = quests.today(troupe) + timedelta(days=consequence.days)
            row = lasting_conditions.add(
                db,
                staff,
                character,
                troupe,
                lasting_conditions.Asked(
                    name=name,
                    effect=f"{consequence.name}: a consequence of the quest.",
                    source=source_of(quest, scenario),
                    page=page,
                    flaw=flaw,
                    ends="date",
                    ends_on=ends_on,
                ),
            )
            return {"condition_id": str(row.id), "ends_on": ends_on.isoformat()}
        case "backgrounds":
            ids = [
                str(
                    lowered_backgrounds.lower(
                        db,
                        staff,
                        character,
                        troupe,
                        trait=e.trait,
                        detail=e.detail,
                        dots=e.dots,
                        reason=f"Expended on {source_of(quest, scenario).lower()} ({page}): "
                        "back once the scenario is completed or the quest ends",
                        recovery="staff",
                        reason_shown=True,
                    ).id
                )
                for e in c.asked.expended
            ]
            return {
                "background_change_ids": ids,
                "expended": [
                    {"trait": e.trait, "detail": e.detail, "dots": e.dots} for e in c.asked.expended
                ],
            }
        case "item":
            item = next(i for i in equipment.items_of(db, character) if i.id == c.asked.item_id)
            return {"item_id": str(item.id), "item_name": item.name}
        case _:
            return {}


def owe(
    db: Session,
    staff: User,
    quest: Quest,
    scenario: QuestScenario,
    members: Sequence[Character],
    tested_before: set[uuid.UUID],
) -> None:
    """Nothing's Simple (p. 102): a Complex or Epic scenario takes a downtime action
    from each member, once a scenario. One who put in a Quest action for it in the open
    cycle has spent it already."""
    if quest.category == "simple":
        return
    cycle = quest_actions.cycle_now(db, quest.troupe_id)
    acted = (
        {
            a.character.id
            for a in quest_actions.actions(db, quest, cycle)
            if a.scenario == scenario.number
        }
        if cycle is not None and cycle.status == "open"
        else set()
    )
    for character in members:
        if character.id in tested_before or character.id in acted:
            continue
        downtimes.owe_actions(
            db,
            staff,
            character,
            1,
            f"{source_of(quest, scenario)}: Nothing's Simple ({BOOK}, p. 102)",
            source="quest",
        )


# --- releasing what is held until the scenario or the quest is over ------------------------


def release(
    db: Session,
    actor: User | None,
    quest: Quest,
    *,
    scenario: QuestScenario | None = None,
    character_id: uuid.UUID | None = None,
) -> None:
    """Give back what consequences hold: the backgrounds expended in a scenario once it
    is passed; once the quest is over, or for a character who leaves it, those and its
    items too (p. 101)."""
    query = select(QuestThrow).where(
        QuestThrow.quest_id == quest.id, QuestThrow.released_at.is_(None)
    )
    if scenario is not None:
        query = query.where(QuestThrow.scenario_id == scenario.id)
    if character_id is not None:
        query = query.where(QuestThrow.character_id == character_id)
    over = quest.status != UNDER_WAY or character_id is not None
    for row in db.scalars(query):
        ids = row.applied.get("background_change_ids") or []
        holds_item = "item_id" in row.applied
        if not ids and not holds_item:
            continue
        if holds_item and not over:
            # Back in use only once the quest is over.
            for change in changes(db, ids):
                give_back(db, actor, change)
            row.applied = {**row.applied, "background_change_ids": []}
            continue
        for change in changes(db, ids):
            give_back(db, actor, change)
        row.released_at = now()
    db.flush()


def changes(db: Session, ids: Sequence[str]) -> list[BackgroundChange]:
    if not ids:
        return []
    return list(
        db.scalars(
            select(BackgroundChange).where(BackgroundChange.id.in_([uuid.UUID(i) for i in ids]))
        )
    )


def give_back(db: Session, actor: User | None, change: BackgroundChange) -> None:
    """Give the dots back, unless staff have already."""
    from horatio import downtime_effects

    if change.ended_at is not None or not downtime_effects.lasting(db, change).active:
        return
    if actor is None:
        change.ended_at = now()
        return
    lowered_backgrounds.give_back(db, actor, change)


# --- what it holds now ---------------------------------------------------------------------


def out_of_use(db: Session, character_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, str]:
    """Items a consequence has out of use, by id, with why: until the quest is over."""
    if not character_ids:
        return {}
    found: dict[uuid.UUID, str] = {}
    for row, quest in db.execute(
        select(QuestThrow, Quest)
        .join(Quest, QuestThrow.quest_id == Quest.id)
        .where(
            QuestThrow.character_id.in_(character_ids),
            QuestThrow.released_at.is_(None),
            QuestThrow.applied["item_id"].astext.is_not(None),
            Quest.status == UNDER_WAY,
        )
    ):
        item_id = uuid.UUID(row.applied["item_id"])
        found[item_id] = (
            f"Out of use: damaged on the quest {quest.name}, until it is over and repaired"
        )
    return found


def epic_quests(db: Session, character: Character) -> list[Quest]:
    """The Epic quests under way the character is in, as leader or member: each holds 1
    of its Willpower (The Burden of Heroism, p. 102)."""

    def read(ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, tuple[Quest, ...]]:
        under_way = (
            Quest.status == UNDER_WAY,
            Quest.category == "epic",
            Quest.sent_at.is_not(None),
        )
        led = select(Quest.leader_id.label("character_id"), Quest.id).where(
            Quest.leader_id.in_(ids), *under_way
        )
        joined = (
            select(QuestMember.character_id, Quest.id)
            .join(Quest, QuestMember.quest_id == Quest.id)
            .where(QuestMember.character_id.in_(ids), QuestMember.status == "joined", *under_way)
        )
        either = led.union(joined).subquery()
        found: dict[uuid.UUID, list[Quest]] = {}
        for character_id, quest in db.execute(
            select(either.c.character_id, Quest)
            .join(Quest, Quest.id == either.c.id)
            .order_by(Quest.name)
        ):
            found.setdefault(character_id, []).append(quest)
        return {k: tuple(v) for k, v in found.items()}

    return list(request_cache.per_character(db, "epic_quests", character.id, read, ()))


def willpower_held(db: Session, character: Character) -> int:
    return len(epic_quests(db, character))


def willpower_held_text(db: Session, character: Character) -> str | None:
    """ "1 Willpower held for the quest The Long Night until it ends"."""
    parts = [
        f"1 Willpower held for the quest {q.name} until it ends (The Burden of Heroism, "
        f"{BOOK}, p. 102)"
        for q in epic_quests(db, character)
    ]
    return "; ".join(parts) or None


def effect_text(row: QuestThrow, db: Session) -> str:
    """What the consequence did, for staff and the player: "Notoriety until 7 Feb 2027"."""
    applied = row.applied
    if not row.consequence:
        return ""
    if "beast" in applied:
        return f"{applied['beast']} Beast traits at the next game"
    if "condition_id" in applied:
        condition = db.get(CharacterCondition, uuid.UUID(applied["condition_id"]))
        name = condition.name if condition else row.consequence_name
        if condition is not None and condition.ended_at is not None:
            return f"{name}: ended"
        ends = applied.get("ends_on")
        if not ends:
            return name
        return f"{name} until {lasting_conditions.day_text(date.fromisoformat(ends))}"
    if "expended" in applied:
        dots = ", ".join(
            f"{lowered_backgrounds.named(e['trait'], e['detail'])} −{e['dots']}"
            for e in applied["expended"]
        )
        held = applied.get("background_change_ids") and row.released_at is None
        return f"{dots}: {'back once the scenario is completed' if held else 'given back'}"
    if "item_id" in applied:
        if row.released_at is not None:
            return f"{applied['item_name']}: back in use"
        return f"{applied['item_name']} out of use until the quest is over"
    return "For staff to apply"


# --- checks when the party forms -----------------------------------------------------------


def warnings(db: Session, quest: Quest) -> list[str]:
    """What the book says the party may not be, for staff to see and pass (p. 101)."""
    if quest.status not in ("draft", UNDER_WAY):
        return []
    party = quests.party(db, quest)
    found: list[str] = []
    if quest.category != "simple":
        for character in party:
            for other in other_quests(db, quest, character):
                found.append(
                    f"{character.name} is on the {other.category.capitalize()} quest "
                    f"{other.name} still: a character takes part in one Complex or Epic "
                    f"quest at a time ({BOOK}, p. 101)."
                )
    leader = db.get(Character, quest.leader_id) if quest.leader_id else None
    if leader is not None:
        others = len([c for c in party if c.id != leader.id])
        leadership = locations.rating_of(db, leader, "skills", "Leadership")
        if others > 2 * leadership:
            found.append(
                f"The party has {others} besides its leader; {leader.name}'s Leadership "
                f"{leadership} takes no more than {2 * leadership} ({BOOK}, p. 101)."
            )
    return found


def other_quests(db: Session, quest: Quest, character: Character) -> list[Quest]:
    return list(
        db.scalars(
            select(Quest)
            .outerjoin(
                QuestMember,
                (QuestMember.quest_id == Quest.id)
                & (QuestMember.character_id == character.id)
                & (QuestMember.status == "joined"),
            )
            .where(
                Quest.id != quest.id,
                Quest.troupe_id == quest.troupe_id,
                Quest.status == UNDER_WAY,
                Quest.category.in_(("complex", "epic")),
                or_(Quest.leader_id == character.id, QuestMember.id.is_not(None)),
            )
            .order_by(Quest.name)
        )
    )
