"""Investigating an Alternate Identity (Vol. II Issue 1 p. 88; #1376).

**The book.** An investigator spends a number of downtime actions of their choosing
on a character they suspect, then tests Mental + Investigation against the target's
Mental + Subterfuge. The cover breaks only if the test succeeds *and* the actions
spent meet or exceed the identity's dots. A failed test, too few actions, or no
identity at all: it appears legitimate. The Storyteller tests in secret and never
says how many actions are needed, nor whether there is a cover to find.

**In Horatio** it all lives in downtime, and only running staff (storytellers and
assistant storytellers, those who see who an action is aimed at, horatio.targets)
ever see it. The player's form doesn't change.

- **Counting.** On the response to an action aimed at a character, staff say it
  counts as investigating one of the target's identities, by its name on the sheet,
  or none ("no identity": there's nothing to find), and for how many actions
  (`IdentityInvestigation`, one per response).
- **The tally** is the actions counted by one investigator against one identity of
  one target in the troupe, across cycles, that no test has used up yet.
- **Enough to test** once the tally meets the identity's dots: the response shows
  both pools, and staff record the result, the cover holds or it's broken
  (`IdentityTest`). Staff can record that it holds sooner, as the investigator
  chooses when to test; a test with too few actions always holds.
- **A test uses up the actions** counted toward it, whatever its result: the book's
  investigator spends "your chosen number of actions" and then makes the one test.
  Investigating again starts from nothing. Undoing a test gives them back.
- **A broken cover** is marked on the identity for staff, with who broke it and in
  which cycle. What the investigator learns is the response staff write.

Nothing here reaches a player, a narrator or whoever an NPC is assigned to: the
counts and tests are kept apart from the answer, and the log entries name no
character as their own, so no character's log shows them. A player's own sheet
never shows the investigations into their identities.
"""

import uuid
from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass, field

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from horatio import audit, identities, responses, targets
from horatio.models import (
    Character,
    DowntimeCycle,
    IdentityInvestigation,
    IdentityTest,
    Troupe,
    User,
)
from horatio.sheets import SheetRow, conflict, sheet_rows, unprocessable

PAGE = "88"
HOLDS = "holds"
BROKEN = "broken"
RESULTS = (HOLDS, BROKEN)
# The most actions one response counts for.
MOST_ACTIONS = 10


def identity_words(name: str | None) -> str:
    """How an identity is named to staff: its name, or what stands for none."""
    if name is None:
        return "no identity"
    return name or "Alternate Identity"


def _rating(rows: Sequence[SheetRow], category: str, name: str) -> int:
    return max(
        (
            r.trait.rating or 0
            for r in rows
            if r.category.key == category and r.definition.name == name
        ),
        default=0,
    )


@dataclass(frozen=True)
class Pools:
    """The test (p. 88): the investigator's Mental + Investigation against the
    target's Mental + Subterfuge."""

    investigator: int
    investigator_parts: str
    target: int
    target_parts: str


def pools(db: Session, investigator: Character, target: Character) -> Pools:
    mine, theirs = sheet_rows(db, investigator), sheet_rows(db, target)
    mental, investigation = (
        _rating(mine, "attributes", "Mental"),
        _rating(mine, "skills", "Investigation"),
    )
    their_mental, subterfuge = (
        _rating(theirs, "attributes", "Mental"),
        _rating(theirs, "skills", "Subterfuge"),
    )
    return Pools(
        investigator=mental + investigation,
        investigator_parts=f"Mental {mental} + Investigation {investigation}",
        target=their_mental + subterfuge,
        target_parts=f"Mental {their_mental} + Subterfuge {subterfuge}",
    )


def dots_of(db: Session, target: Character) -> dict[str, int]:
    """The target's identities, by name, with their dots."""
    return {i.name: i.dots for i in identities.read(db, target)}


def _open(
    troupe_id: uuid.UUID, investigator_id: uuid.UUID, target_id: uuid.UUID, identity: str | None
):
    """The counts of one investigator against one identity no test has used up."""
    query = select(IdentityInvestigation).where(
        IdentityInvestigation.troupe_id == troupe_id,
        IdentityInvestigation.investigator_id == investigator_id,
        IdentityInvestigation.target_id == target_id,
        IdentityInvestigation.test_id.is_(None),
    )
    if identity is None:
        return query.where(IdentityInvestigation.identity.is_(None))
    return query.where(IdentityInvestigation.identity == identity)


def spent(
    db: Session,
    troupe_id: uuid.UUID,
    investigator_id: uuid.UUID,
    target_id: uuid.UUID,
    identity: str | None,
) -> int:
    """The tally: actions counted toward the identity and not yet used up by a test."""
    sub = _open(troupe_id, investigator_id, target_id, identity).subquery()
    return int(db.scalar(select(func.coalesce(func.sum(sub.c.actions), 0))) or 0)


def broken(db: Session, target_id: uuid.UUID, names: Collection[str]) -> dict[str, IdentityTest]:
    """Of the target's identities by name, those whose cover a test broke: the first test."""
    if not names:
        return {}
    found: dict[str, IdentityTest] = {}
    for test in db.scalars(
        select(IdentityTest)
        .where(
            IdentityTest.target_id == target_id,
            IdentityTest.result == BROKEN,
            IdentityTest.identity.in_(list(names)),
        )
        .order_by(IdentityTest.created_at, IdentityTest.id)
    ):
        assert test.identity is not None
        found.setdefault(test.identity, test)
    return found


@dataclass
class Summary:
    """What staff see of a response's count: the tally it adds to, and where it stands."""

    count: IdentityInvestigation
    target: Character
    # The identity's dots on the target's sheet now; None for no identity, or one
    # the sheet no longer has.
    dots: int | None
    # The tally the count is in: actions not yet used up, or, once a test used it
    # up, the actions that test used.
    spent: int
    enough: bool
    # The test that used the count up, if one has.
    test: IdentityTest | None
    # Both pools, once there are enough actions to test.
    pools: Pools | None
    # The cover was broken, by this test or another.
    broken_by: IdentityTest | None


def summarise(db: Session, count: IdentityInvestigation) -> Summary:
    target = db.get_one(Character, count.target_id)
    known = dots_of(db, target)
    dots = known.get(count.identity) if count.identity is not None else None
    test = db.get(IdentityTest, count.test_id) if count.test_id else None
    total = (
        test.actions
        if test is not None
        else spent(db, count.troupe_id, count.investigator_id, count.target_id, count.identity)
    )
    enough = test is None and dots is not None and total >= dots
    investigator = db.get_one(Character, count.investigator_id)
    cover = (
        broken(db, target.id, [count.identity]).get(count.identity)
        if count.identity is not None
        else None
    )
    return Summary(
        count=count,
        target=target,
        dots=dots,
        spent=total,
        enough=enough,
        test=test,
        pools=pools(db, investigator, target) if enough else None,
        broken_by=cover,
    )


def counts_on(
    db: Session, response_ids: Iterable[uuid.UUID]
) -> dict[uuid.UUID, IdentityInvestigation]:
    ids = list(response_ids)
    if not ids:
        return {}
    return {
        c.response_id: c
        for c in db.scalars(
            select(IdentityInvestigation).where(IdentityInvestigation.response_id.in_(ids))
        )
    }


def count_on(db: Session, response_id: uuid.UUID) -> IdentityInvestigation | None:
    return counts_on(db, [response_id]).get(response_id)


def _log(
    db: Session,
    staff: User,
    action: str,
    item: responses.WorkItem,
    troupe: Troupe,
    target: Character,
    identity: str | None,
    actions: int = 0,
    result: str = "",
) -> None:
    # In the troupe's log for its staff only: it names no character as its own, so
    # no character's log (which its player reads) shows it.
    audit.record(
        db,
        staff,
        action,
        troupe_id=troupe.id,
        cycle_id=item.cycle.id,
        character_name=item.character.name,
        question=item.question.prompt,
        target=target.name,
        identity=identity_words(identity),
        actions=actions,
        result=result,
    )


def count(
    db: Session,
    staff: User,
    item: responses.WorkItem,
    troupe: Troupe,
    target_id: uuid.UUID,
    identity: str | None,
    actions: int,
) -> IdentityInvestigation:
    """Count the response's action as investigating one of its target's identities
    (or none), for `actions` actions; or change how it counts, until a test uses it up."""
    if item.question.kind != "action":
        raise unprocessable("Only an action can investigate an identity.")
    if target_id not in targets.staff_targets(item.answer.structured):
        raise unprocessable("Count it against a character the action is aimed at.")
    if not 1 <= actions <= MOST_ACTIONS:
        raise unprocessable(f"An action counts for 1 to {MOST_ACTIONS} actions.")
    target = db.get_one(Character, target_id)
    if identity is not None and identity not in dots_of(db, target):
        raise unprocessable(
            f"{target.name} has no Alternate Identity called {identity_words(identity)}."
        )
    row = count_on(db, item.response.id)
    if row is not None and row.test_id is not None:
        raise conflict("A test has used this action up. Undo the test to change it.")
    if row is None:
        row = IdentityInvestigation(
            troupe_id=troupe.id,
            response_id=item.response.id,
            cycle_id=item.cycle.id,
            investigator_id=item.character.id,
            target_id=target.id,
            identity=identity,
            actions=actions,
            counted_by=staff.id,
        )
        db.add(row)
    else:
        row.target_id, row.identity, row.actions = target.id, identity, actions
        row.counted_by = staff.id
    db.flush()
    _log(db, staff, "downtime.identity_counted", item, troupe, target, identity, actions=actions)
    return row


def uncount(db: Session, staff: User, item: responses.WorkItem, troupe: Troupe) -> None:
    """Say the action doesn't count toward an investigation after all."""
    row = count_on(db, item.response.id)
    if row is None:
        return
    if row.test_id is not None:
        raise conflict("A test has used this action up. Undo the test to change it.")
    target = db.get_one(Character, row.target_id)
    identity = row.identity
    db.delete(row)
    db.flush()
    _log(db, staff, "downtime.identity_uncounted", item, troupe, target, identity)


def test(
    db: Session, staff: User, item: responses.WorkItem, troupe: Troupe, result: str
) -> IdentityTest:
    """Record the Storyteller's test of the investigation this response counts
    toward. It uses up every action counted toward it so far. Broken only with
    enough actions, against an identity there is."""
    if result not in RESULTS:
        raise unprocessable("The cover holds, or it's broken.")
    row = count_on(db, item.response.id)
    if row is None:
        raise conflict("Count the action as investigating an identity first.")
    if row.test_id is not None:
        raise conflict("A test has used this action up already.")
    summary = summarise(db, row)
    if result == BROKEN and not summary.enough:
        raise conflict(
            "Not enough actions to break it: the actions spent must meet the identity's dots."
            if summary.dots is not None
            else "There's no identity to break."
        )
    made = IdentityTest(
        troupe_id=troupe.id,
        investigator_id=row.investigator_id,
        target_id=row.target_id,
        identity=row.identity,
        result=result,
        actions=summary.spent,
        dots=summary.dots,
        response_id=item.response.id,
        cycle_id=item.cycle.id,
        tested_by=staff.id,
    )
    db.add(made)
    db.flush()
    for counted in db.scalars(_open(troupe.id, row.investigator_id, row.target_id, row.identity)):
        counted.test_id = made.id
    db.flush()
    _log(
        db,
        staff,
        "downtime.identity_tested",
        item,
        troupe,
        summary.target,
        row.identity,
        result="the cover was broken" if result == BROKEN else "the cover held",
        actions=summary.spent,
    )
    return made


def undo_test(db: Session, staff: User, item: responses.WorkItem, troupe: Troupe) -> None:
    """Undo the test recorded on this response: the actions it used up count again."""
    made = db.scalar(select(IdentityTest).where(IdentityTest.response_id == item.response.id))
    if made is None:
        raise conflict("No test was recorded on this response.")
    for counted in db.scalars(
        select(IdentityInvestigation).where(IdentityInvestigation.test_id == made.id)
    ):
        counted.test_id = None
    target = db.get_one(Character, made.target_id)
    identity = made.identity
    db.delete(made)
    db.flush()
    _log(db, staff, "downtime.identity_test_undone", item, troupe, target, identity)


def test_on(db: Session, response_id: uuid.UUID) -> IdentityTest | None:
    return db.scalar(select(IdentityTest).where(IdentityTest.response_id == response_id))


# --- an identity's page ---------------------------------------------------------------------


@dataclass
class Progress:
    """One investigator's investigation of an identity, as staff see it on its page."""

    investigator: Character
    troupe_id: uuid.UUID
    spent: int
    tests: list[IdentityTest] = field(default_factory=list[IdentityTest])


def on_identities(
    db: Session, target: Character, troupe_ids: Collection[uuid.UUID]
) -> dict[str, list[Progress]]:
    """For each of the target's identities, by name, who is investigating it in these
    troupes and how far each has got: the actions not yet used up, and the tests made."""
    if not troupe_ids:
        return {}
    found: dict[tuple[str, uuid.UUID, uuid.UUID], Progress] = {}

    def progress(name: str, troupe_id: uuid.UUID, investigator_id: uuid.UUID) -> Progress:
        key = (name, troupe_id, investigator_id)
        if key not in found:
            found[key] = Progress(db.get_one(Character, investigator_id), troupe_id, 0)
        return found[key]

    for row in db.scalars(
        select(IdentityInvestigation).where(
            IdentityInvestigation.target_id == target.id,
            IdentityInvestigation.troupe_id.in_(list(troupe_ids)),
            IdentityInvestigation.identity.is_not(None),
        )
    ):
        assert row.identity is not None
        held = progress(row.identity, row.troupe_id, row.investigator_id)
        if row.test_id is None:
            held.spent += row.actions
    for made in db.scalars(
        select(IdentityTest)
        .where(
            IdentityTest.target_id == target.id,
            IdentityTest.troupe_id.in_(list(troupe_ids)),
            IdentityTest.identity.is_not(None),
        )
        .order_by(IdentityTest.created_at, IdentityTest.id)
    ):
        assert made.identity is not None
        progress(made.identity, made.troupe_id, made.investigator_id).tests.append(made)
    by_name: dict[str, list[Progress]] = {}
    for (name, _, _), held in found.items():
        by_name.setdefault(name, []).append(held)
    for held in by_name.values():
        held.sort(key=lambda p: (p.investigator.name, p.investigator.id))
    return by_name


def cycle_names(db: Session, ids: Iterable[uuid.UUID | None]) -> dict[uuid.UUID, str]:
    wanted = {i for i in ids if i is not None}
    if not wanted:
        return {}
    return {
        c.id: c.name for c in db.scalars(select(DowntimeCycle).where(DowntimeCycle.id.in_(wanted)))
    }
