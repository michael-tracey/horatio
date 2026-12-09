"""Animal Retainer benefits (issue #1383): what a Retainer bought as an animal can
pick, up to its Retainer dots (MET: VTM Vol. II Issue 1 pp. 113–115). Each is rules
data, in `data/bns_met_vampire_animal_benefits.toml`; see the top of that file for
its shape.
"""

import tomllib
from collections.abc import Sequence
from dataclasses import dataclass
from functools import cache
from typing import Any

from horatio.rules.files import DATA_DIR

BENEFITS_FILE = DATA_DIR / "bns_met_vampire_animal_benefits.toml"
BOOK = "Vol. II Issue 1"
# Where the book has the benefits.
PAGES = "pp. 113–115"


@dataclass(frozen=True)
class PoolBonus:
    """A bonus to some of an animal Retainer's test pools: `skill`'s specialty adds
    its own +5 on top (core p. 105)."""

    label: str
    bonus: int
    skill: str = ""
    # A wild card bonus (Vol. II Issue 1).
    wild: bool = False


@dataclass(frozen=True)
class Benefit:
    name: str
    points: int
    page: int
    summary: str
    # Extra health levels (Huge).
    health: int = 0
    # Creatures of its kind that follow it (Species Alpha).
    followers: int = 0
    pools: tuple[PoolBonus, ...] = ()


def _benefit(raw: dict[str, Any]) -> Benefit:
    benefit = Benefit(
        name=raw["name"],
        points=raw["points"],
        page=raw["page"],
        summary=raw["summary"],
        health=raw.get("health", 0),
        followers=raw.get("followers", 0),
        pools=tuple(PoolBonus(**p) for p in raw.get("pools", ())),
    )
    if benefit.points not in (1, 2, 3):
        raise ValueError(f"animal benefit {benefit.name}: points are 1, 2 or 3")
    return benefit


@cache
def benefits() -> dict[str, Benefit]:
    """Every benefit, by name, in the book's order."""
    with BENEFITS_FILE.open("rb") as f:
        found = [_benefit(raw) for raw in tomllib.load(f)["benefits"]]
    named = {b.name: b for b in found}
    if len(named) != len(found):
        raise ValueError("animal benefits: each name once")
    return named


def points(names: Sequence[str]) -> int:
    """What the benefits named cost, those the rules know."""
    known = benefits()
    return sum(known[n].points for n in names if n in known)


def in_effect(names: Sequence[str], dots: int) -> list[str]:
    """Those that count while the Retainer has `dots`: all of them while their points
    fit its dots; once its dots fall below them, those picked first, as long as they
    fit, until the player chooses which go."""
    known = benefits()
    kept: list[str] = []
    spent = 0
    for name in names:
        benefit = known.get(name)
        if benefit is None or spent + benefit.points > dots:
            continue
        kept.append(name)
        spent += benefit.points
    return kept
