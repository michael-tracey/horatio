"""What every kind of item in a shared settings document has in common
(horatio.troupe_settings_share): the troupe it is exported from or compared with
(`Target`), and how a kind is exported, matched, described and applied (`Kind`)."""

import json
from collections.abc import Mapping
from dataclasses import dataclass
from functools import cached_property
from typing import Any, cast

from fastapi import HTTPException, status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio.models import RuleSet, Troupe, User
from horatio.rules.model import TroupeRules
from horatio.rules.splats import SPLATS
from horatio.rules.store import read_troupe_rules
from horatio.settings_share_document import SettingsDocument

# --- reading a troupe ------------------------------------------------------------------------


@dataclass
class Target:
    """A troupe, read for exporting its settings or comparing a document with it."""

    db: Session
    troupe: Troupe
    # The document coming in, for what it brings with it: splats, house merits.
    document: SettingsDocument | None = None
    # Who is importing it, for what only some may set: the troupe's abbreviation.
    user: User | None = None

    def rules(self, splat: str) -> TroupeRules:
        return read_troupe_rules(self.db, splat, self.troupe.id)

    @cached_property
    def loaded(self) -> set[str]:
        """The splats this Horatio has a rule set for."""
        return set(self.db.scalars(select(RuleSet.splat)))

    @property
    def splats(self) -> list[str]:
        return ["vampire", *(s for s in self.troupe.allowed_splats if s != "vampire")]

    @cached_property
    def incoming_splats(self) -> set[str]:
        found = set(self.splats)
        if self.document is not None:
            for item in self.document.sections.who_may_join:
                if item.key == "allowed_splats" and isinstance(item.value, list):
                    found |= {str(s) for s in item.value}
        return found

    @cached_property
    def incoming_traits(self) -> set[tuple[str, str, str]]:
        """The house merits and flaws the document brings, by splat, category and name."""
        if self.document is None:
            return set()
        return {(h.splat, h.category, h.name) for h in self.document.sections.house_traits}

    def splat_problem(self, splat: str) -> str | None:
        if splat not in SPLATS or splat not in self.loaded:
            return f"This Horatio has no rules for {splat} characters."
        if splat not in self.incoming_splats:
            return f"{self.troupe.name} doesn't take {SPLATS[splat].label.lower()} characters."
        return None

    def category_name(self, splat: str, category: str) -> str:
        if splat not in self.loaded:
            return category
        found = self.rules(splat).rule_set.categories.get(category)
        return found.name if found else category

    def has_trait(self, splat: str, category: str, name: str) -> bool:
        return (category, name) in self.rules(splat).rule_set.traits or (
            splat,
            category,
            name,
        ) in self.incoming_traits

    def trait_problem(self, splat: str, category: str, name: str | None) -> str | None:
        """Why a trait (or with no name, a category) can't be found in the troupe's rules."""
        problem = self.splat_problem(splat)
        if problem:
            return problem
        if category not in self.rules(splat).rule_set.categories:
            return f"This troupe's rule set has no category {category!r}."
        if name is not None and not self.has_trait(splat, category, name):
            return f"{name} isn't in this troupe's rule set."
        return None


def for_splat(text: str, splat: str) -> str:
    found = SPLATS.get(splat)
    return text if splat == "vampire" else f"{text} for {found.label.lower() if found else splat}s"


# --- each kind of item -------------------------------------------------------------------------


@dataclass(frozen=True)
class Editable:
    """A field of an item with free text, which can be edited on the way in."""

    field: str
    label: str
    # Long text, edited in a box of several lines; or `lines`, a list edited one per line.
    multiline: bool = False
    lines: bool = False


class Kind[I: BaseModel]:
    """How one kind of item is exported, matched, described and applied."""

    editable: tuple[Editable, ...] = ()
    # What each field is called, where its name won't do.
    labels: Mapping[str, str] = {}

    def export(self, target: Target) -> list[I]:
        raise NotImplementedError

    def label(self, target: Target, item: I) -> str:
        raise NotImplementedError

    def current(self, target: Target, item: I) -> I | None:
        """The troupe's own item matching this one, in the same shape; None for none."""
        raise NotImplementedError

    def problem(self, target: Target, item: I) -> str | None:
        """Why the item can't be imported here, or None."""
        return None

    def apply(self, target: Target, user: User, item: I, current: I | None) -> None:
        raise NotImplementedError

    def same(self, item: I, current: I | None) -> bool:
        return current is not None and current.model_dump() == item.model_dump()

    def words(self, item: I, current: I) -> tuple[str, str]:
        """What changes, before and after, field by field."""
        before: list[str] = []
        after: list[str] = []
        now, then = current.model_dump(), item.model_dump()
        for name, value in then.items():
            if name == "type" or now.get(name) == value:
                continue
            label = self.labels.get(name) or name.replace("_", " ").capitalize()
            before.append(f"{label}: {shown(now.get(name))}")
            after.append(f"{label}: {shown(value)}")
        return "; ".join(before), "; ".join(after)


def shown(value: Any) -> str:
    """A value in words, for before and after."""
    if value is None or value == "" or value == [] or value == {}:
        return "None"
    if isinstance(value, bool):
        return "Yes" if value else "No"
    if isinstance(value, list):
        value = cast(list[Any], value)
        if all(isinstance(v, str | int) for v in value):
            return ", ".join(str(v) for v in value)
        return json.dumps(value)
    if isinstance(value, dict):
        return json.dumps(value)
    text = str(value)
    return text if len(text) <= 300 else f"{text[:299]}…"


def unprocessable(message: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, message)
