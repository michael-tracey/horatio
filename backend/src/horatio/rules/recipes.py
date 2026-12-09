"""Recipes for the Produce action (#1374, horatio.production): what a character makes
in downtime, from `data/bns_met_vampire_recipes.toml`; see the top of that file for
its shape."""

import tomllib
from dataclasses import dataclass
from functools import cache
from typing import Any

from horatio.rules.files import DATA_DIR

RECIPES_FILE = DATA_DIR / "bns_met_vampire_recipes.toml"
UNITS = ("use", "dose", "point", "item")


@dataclass(frozen=True)
class Needs:
    """What a character must hold to make it: one of a trait, a dot of a discipline or
    path at `level`, or a skill."""

    category: str = ""
    name: str = ""
    discipline: str = ""
    level: int = 0
    skill: str = ""

    def text(self) -> str:
        if self.discipline:
            return self.discipline
        if self.skill:
            return self.skill
        return self.name.split(": ", 1)[-1]


@dataclass(frozen=True)
class Count:
    """Items one action makes: `base`, plus the maker's dots in `skill` (with `detail`)."""

    base: int
    skill: str = ""
    detail: str = ""


@dataclass(frozen=True)
class Choice:
    key: str
    name: str
    uses: int | None
    unit: str


@dataclass(frozen=True)
class Cap:
    """The most a character keeps: `most`, or its dots in `discipline` (doubled with
    `focus`, up to `most`) or `skill`."""

    most: int | None = None
    discipline: str = ""
    focus: str = ""
    skill: str = ""


@dataclass(frozen=True)
class Recipe:
    key: str
    name: str
    book: str
    page: str
    needs: Needs
    count: Count
    uses: int | None = None
    unit: str = ""
    choices: tuple[Choice, ...] = ()
    # More uses on each item with an attribute focus: {"Intelligence": 2}.
    focus: tuple[tuple[str, int], ...] = ()
    cap: Cap | None = None
    oldest_lost: bool = False
    life_months: int | None = None
    life_skill: str = ""
    blood: bool = False
    description: str = ""

    @property
    def page_text(self) -> str:
        pages = "pp." if "-" in self.page else "p."
        return f"{self.book} {pages} {self.page}"

    def choice(self, key: str | None) -> Choice | None:
        return next((c for c in self.choices if c.key == key), None)


def _count(raw: Any) -> Count:
    if isinstance(raw, int):
        return Count(raw)
    return Count(int(raw["base"]), raw.get("skill", ""), raw.get("detail", ""))


def _recipe(raw: dict[str, Any]) -> Recipe:
    unit = raw.get("unit", "")
    if unit and unit not in UNITS:
        raise ValueError(f"recipe {raw['key']}: unit {unit!r} is not one of {UNITS}")
    choices = tuple(
        Choice(c["key"], c["name"], c.get("uses"), c.get("unit", ""))
        for c in raw.get("choices", [])
    )
    for c in choices:
        if c.unit and c.unit not in UNITS:
            raise ValueError(f"recipe {raw['key']}: unit {c.unit!r} is not one of {UNITS}")
    cap = raw.get("cap")
    return Recipe(
        key=raw["key"],
        name=raw["name"],
        book=raw["book"],
        page=str(raw["page"]),
        needs=Needs(**raw["needs"]),
        count=_count(raw.get("count", 1)),
        uses=raw.get("uses"),
        unit=unit,
        choices=choices,
        focus=tuple((k, int(v)) for k, v in raw.get("focus", {}).items()),
        cap=Cap(**cap) if cap else None,
        oldest_lost=bool(raw.get("oldest_lost", False)),
        life_months=raw.get("life_months"),
        life_skill=raw.get("life_skill", ""),
        blood=bool(raw.get("blood", False)),
        description=raw.get("description", ""),
    )


@cache
def recipes() -> dict[str, Recipe]:
    """Every recipe, by key, in the file's order."""
    with RECIPES_FILE.open("rb") as f:
        raw = tomllib.load(f)
    found = [_recipe(r) for r in raw.get("recipes", [])]
    return {r.key: r for r in found}
