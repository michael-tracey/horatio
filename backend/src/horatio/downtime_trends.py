"""How a troupe's downtimes are changing from cycle to cycle (#1432), for the Downtime
dashboard's trends: each cycle's participants, submissions, responses and those written,
its Elite and Underworld influence actions, and which earlier cycles each comparison
baseline is made of.

Elite and Underworld are kept apart all the way through: nothing here ever adds one to
the other. The influence log is the source of truth for influence: an entry logged
against a cycle counts in that cycle, and one logged without one (a game's tap, staff
by hand) in the cycle whose window it fell in, from the close of the cycle before to
this one's, as the influence log's "Actions in each downtime cycle" chart counts them.

Every number comes from a handful of grouped queries for all the troupe's cycles at
once, never a query per cycle.
"""

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from horatio import downtimes, influence, influence_log
from horatio.influence import InfluenceType
from horatio.models import DowntimeCycle, InfluenceEntry
from horatio.rules.model import TroupeRules

# "The same cycle last year" is the earlier cycle that closed nearest a year before this
# one did, if it closed within this much of that day; otherwise there is no such cycle,
# and the comparison falls back to the previous cycle.
LAST_YEAR_SLACK = timedelta(days=46)
YEAR = timedelta(days=365)

# How many cycles "the average of the last 3 cycles" averages.
AVERAGED = 3

GENERAL = "general"
NEEDS_DETAILS = "details"
NO_SPECIALIZATION = "No specialisation"


@dataclass
class Breakdown:
    """Some of one type's actions in a cycle: a category of action, or a specialisation."""

    key: str
    label: str
    actions: int = 0


@dataclass
class TypeTrend:
    """One influence type's actions in a cycle: times taken (`actions`), the log's
    entries they are in, and the same actions by category and by specialisation."""

    actions: int = 0
    entries: int = 0
    categories: list[Breakdown] = field(default_factory=list)
    specializations: list[Breakdown] = field(default_factory=list)


@dataclass
class Baselines:
    """The earlier cycles each comparison is made with, as ids, oldest first. With no
    cycle a year before, `last_year` is the previous cycle and `last_year_fell_back`
    says so."""

    previous: list[uuid.UUID]
    last_three: list[uuid.UUID]
    last_year: list[uuid.UUID]
    last_year_fell_back: bool


@dataclass
class CycleTrend:
    cycle: DowntimeCycle
    counts: downtimes.Counts
    influence: dict[InfluenceType, TypeTrend]
    baselines: Baselines


def trends(db: Session, troupe_id: uuid.UUID) -> list[CycleTrend]:
    """Every cycle of the troupe's that has opened, oldest first, with its measures."""
    every = list(
        db.scalars(
            select(DowntimeCycle)
            .where(DowntimeCycle.troupe_id == troupe_id)
            .order_by(DowntimeCycle.closes_at, DowntimeCycle.id)
        )
    )
    # A draft has had no one take part yet.
    cycles = [c for c in every if c.status != "draft"]
    if not cycles:
        return []
    counts = downtimes.counts(db, [c.id for c in cycles])
    by_cycle = influence_by_cycle(db, troupe_id, influence_log.troupe_rules(db, troupe_id))
    return [
        CycleTrend(
            cycle=c,
            counts=counts.get(c.id, downtimes.Counts()),
            influence={t: by_cycle.get((c.id, t), TypeTrend()) for t in influence.TYPES},
            baselines=baselines(cycles, i),
        )
        for i, c in enumerate(cycles)
    ]


def baselines(cycles: Sequence[DowntimeCycle], i: int) -> Baselines:
    """What cycle `i` of `cycles` (oldest first) is compared with, under each baseline."""
    earlier = cycles[:i]
    previous = [earlier[-1].id] if earlier else []
    a_year_before = cycles[i].closes_at - YEAR
    near = [c for c in earlier if abs(c.closes_at - a_year_before) <= LAST_YEAR_SLACK]
    last_year = min(near, key=lambda c: abs(c.closes_at - a_year_before), default=None)
    return Baselines(
        previous=previous,
        last_three=[c.id for c in earlier[-AVERAGED:]],
        last_year=[last_year.id] if last_year else previous,
        last_year_fell_back=last_year is None,
    )


def influence_by_cycle(
    db: Session, troupe_id: uuid.UUID, rules: TroupeRules
) -> dict[tuple[uuid.UUID, InfluenceType], TypeTrend]:
    """The troupe's influence actions by cycle and type, in one grouped query."""
    # The cycle whose window an entry logged without a cycle fell in: the first to close
    # at or after it was taken. Drafts count, as the log's chart counts them.
    window = (
        select(DowntimeCycle.id)
        .where(
            DowntimeCycle.troupe_id == InfluenceEntry.troupe_id,
            DowntimeCycle.closes_at >= InfluenceEntry.happened_at,
        )
        .order_by(DowntimeCycle.closes_at, DowntimeCycle.id)
        .limit(1)
        .correlate(InfluenceEntry)
        .scalar_subquery()
    )
    placed = (
        select(
            func.coalesce(InfluenceEntry.cycle_id, window).label("cycle_id"),
            InfluenceEntry.type,
            InfluenceEntry.specialization,
            InfluenceEntry.action_key,
            InfluenceEntry.times,
        )
        .where(InfluenceEntry.troupe_id == troupe_id)
        .subquery()
    )
    rows = db.execute(
        select(
            placed.c.cycle_id,
            placed.c.type,
            placed.c.specialization,
            placed.c.action_key,
            func.sum(placed.c.times),
            func.count(),
        )
        .where(placed.c.cycle_id.is_not(None))
        .group_by(placed.c.cycle_id, placed.c.type, placed.c.specialization, placed.c.action_key)
    )
    found: dict[tuple[uuid.UUID, InfluenceType], TypeTrend] = {}
    categories: dict[tuple[uuid.UUID, InfluenceType], dict[str, Breakdown]] = {}
    specializations: dict[tuple[uuid.UUID, InfluenceType], dict[str, Breakdown]] = {}
    for cycle_id, entry_type, specialization, action_key, actions, entries in rows:
        influence_type: InfluenceType = entry_type  # checked by the database
        key = (cycle_id, influence_type)
        trend = found.setdefault(key, TypeTrend())
        trend.actions += actions
        trend.entries += entries
        category_key, category_label = category(rules, influence_type, action_key)
        for bucket, k, label in (
            (categories, category_key, category_label),
            (specializations, specialization, specialization or NO_SPECIALIZATION),
        ):
            row = bucket.setdefault(key, {}).setdefault(k, Breakdown(key=k, label=label))
            row.actions += actions
    for key, trend in found.items():
        trend.categories = most_first(categories.get(key, {}).values())
        trend.specializations = most_first(specializations.get(key, {}).values())
    return found


def category(
    rules: TroupeRules, influence_type: InfluenceType, action_key: str | None
) -> tuple[str, str]:
    """An action's category, as a key and a label: every general action is one
    category, each conflict action (Attack, Block, Boost, Defend, a discovery block)
    its own, and an entry still waiting for its details another."""
    if action_key is None:
        return NEEDS_DETAILS, "Needs details"
    action = influence.find(rules, influence_type, action_key)
    if action is not None and action.general:
        return GENERAL, "General actions"
    if action is not None:
        return action.key, action.name
    return action_key, influence.label(rules, influence_type, action_key)


def most_first(rows: Iterable[Breakdown]) -> list[Breakdown]:
    """Most actions first, then by name."""
    return sorted(rows, key=lambda b: (-b.actions, b.label.casefold(), b.key))
