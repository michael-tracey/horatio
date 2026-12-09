"""Casting a ritual at a game (issue #1368): the rituals a sheet holds, by kind,
each with what casting it costs and takes and what it is tested with, for the
Rituals card on the Play View's Pools tab.

The rule for every ritual of a kind, and each ritual whose own text departs from
it, are in rules/data/bns_met_vampire_rituals.toml. Casting one is an ordinary tap
on the Play View: its Blood spent, with the ritual named in the tap's note, or a
note alone for one that costs none (horatio.play). Nothing here keeps what a
ritual leaves in force after the game.
"""

import tomllib
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Any

from pydantic import BaseModel

from horatio.rules.model import RuleSetData

RITUALS_FILE = Path(__file__).parent / "rules" / "data" / "bns_met_vampire_rituals.toml"
CATEGORY = "rituals"
# The skill every kind's test is made on (core pp. 171, 187; Vol. 2, p. 99).
SKILL = "Occult"
# The pool key a kind's test has among the Pools tab's pools.
POOL = "ritual:"
# The Pools tab group their pools are in.
GROUP = "Rituals"


@dataclass(frozen=True)
class Kind:
    prefix: str
    name: str
    blood: int | None
    minutes: int | None
    attribute: str | None
    versus: str | None
    page: str | None

    @property
    def pool(self) -> str:
        return f"{POOL}{self.prefix}"


@dataclass(frozen=True)
class Rules:
    kinds: tuple[Kind, ...]
    # Each ritual whose text departs from its kind's rule, by trait name.
    rituals: Mapping[str, Mapping[str, Any]]

    def kind(self, prefix: str) -> Kind | None:
        return next((k for k in self.kinds if k.prefix == prefix), None)


@cache
def rules() -> Rules:
    with RITUALS_FILE.open("rb") as f:
        raw = tomllib.load(f)
    return Rules(
        kinds=tuple(
            Kind(
                prefix=k["prefix"],
                name=k["name"],
                blood=k.get("blood"),
                minutes=k.get("minutes"),
                attribute=k.get("attribute"),
                versus=k.get("versus"),
                page=k.get("page"),
            )
            for k in raw.get("kinds", [])
        ),
        rituals={r["name"]: r for r in raw.get("rituals", [])},
    )


class Ritual(BaseModel):
    # Its name without its kind: "Blood Mastery".
    name: str
    # The trait's name on the sheet: "Thaumaturgy: Blood Mastery".
    trait: str
    level: int
    note: str | None = None
    page: str | None = None
    # The Blood casting it spends; 0 for one that costs none, or whose kind has no rule.
    blood: int = 0
    # How long it takes to cast, in words: "10 minutes", "3 hours in a trance".
    time: str | None = None
    # False for one made over days or with a downtime action: it has no Cast button.
    at_game: bool = True


class RitualKind(BaseModel):
    name: str
    # Its test in words: "Mental + Occult against Mental + Willpower".
    test: str | None = None
    # The key of its test's pool among the Pools tab's pools, if it has one.
    pool: str | None = None
    # Its page, for the rule every ritual of the kind follows.
    page: str | None = None
    # What every ritual of the kind costs and takes, unless it says otherwise.
    rule: str | None = None
    rituals: list[Ritual]


def split(trait: str) -> tuple[str, str]:
    """ "Thaumaturgy: Blood Mastery" → ("Thaumaturgy", "Blood Mastery"); a house
    ritual named without its kind has none."""
    prefix, sep, name = trait.partition(": ")
    return (prefix, name) if sep else ("", trait)


def held(ratings: Iterable[tuple[str, str]]) -> list[str]:
    """The rituals among a sheet's traits, by their trait names."""
    return sorted(name for category, name in ratings if category == CATEGORY)


def kinds_held(ratings: Iterable[tuple[str, str]]) -> list[Kind]:
    """The kinds of the rituals a sheet holds, in the rules' order."""
    prefixes = {split(name)[0] for name in held(ratings)}
    return [k for k in rules().kinds if k.prefix in prefixes]


def minutes_text(minutes: int) -> str:
    if minutes % 60 == 0:
        hours = minutes // 60
        return f"{hours} hour{'s' if hours != 1 else ''}"
    return f"{minutes} minutes"


def rule_text(kind: Kind) -> str | None:
    if kind.blood is None or kind.minutes is None:
        return None
    return (
        f"Unless a ritual says otherwise: {kind.blood} Blood, and {kind.minutes} minutes of"
        " casting a level. Its ingredients are used up. It needs line of sight, or"
        " reaches beyond it with a focus the ritual names."
    )


def ritual(trait: str, kind: Kind | None, rule_set: RuleSetData) -> Ritual:
    _, name = split(trait)
    found = rule_set.traits.get((CATEGORY, trait))
    level = int((rule_set.trait_properties(CATEGORY, trait) or {}).get("rating") or 1)
    own = rules().rituals.get(trait, {})
    blood = own.get("blood", kind.blood if kind is not None else None)
    time = own.get("time")
    if time is None and kind is not None and kind.minutes is not None:
        time = minutes_text(kind.minutes * level)
    return Ritual(
        name=name,
        trait=trait,
        level=level,
        note=found.description if found else None,
        page=found.page_reference if found else None,
        blood=blood or 0,
        time=time,
        at_game=own.get("at_game", True),
    )


def cards(ratings: Iterable[tuple[str, str]], rule_set: RuleSetData) -> list[RitualKind]:
    """The sheet's rituals, by kind in the rules' order, each by level then name.
    Those of a kind the rules don't know (a house ritual) come last, under Rituals."""
    by_kind: dict[str, list[Ritual]] = {}
    for trait in held(ratings):
        prefix, _ = split(trait)
        kind = rules().kind(prefix)
        by_kind.setdefault(kind.prefix if kind else "", []).append(ritual(trait, kind, rule_set))
    out: list[RitualKind] = []
    for kind in rules().kinds:
        if kind.prefix not in by_kind:
            continue
        out.append(
            RitualKind(
                name=kind.name,
                test=f"{kind.attribute} + {SKILL} against {kind.versus}"
                if kind.attribute and kind.versus
                else None,
                pool=kind.pool if kind.attribute else None,
                page=kind.page,
                rule=rule_text(kind),
                rituals=sorted(by_kind[kind.prefix], key=lambda r: (r.level, r.name)),
            )
        )
    if "" in by_kind:
        out.append(
            RitualKind(name="Rituals", rituals=sorted(by_kind[""], key=lambda r: (r.level, r.name)))
        )
    return out
