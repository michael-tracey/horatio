"""Colours a troupe's maps show things in, by name: its clans' territories
(horatio.clan_colours, #1543) and its sects' domains (horatio.sect_colours, #1628).

Each name has a colour of Horatio's, the same on every map, picked to be told apart and
to stand out from both a dark map and a light picture: every one has a contrast of 4
to 1 or more against the dark real-world map's land (#1f1f1f) and against white
(`contrast`). A troupe's staff can change one for their troupe in Setup › The world,
and put it back; only those that differ are kept, on the troupe.
"""

import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from sqlalchemy.orm import Session

from horatio import audit
from horatio.models import Troupe, User
from horatio.sheets import unprocessable

# What the colours are measured against: the dark real-world map's land, and a light picture.
DARK_MAP = "#1f1f1f"
LIGHT_PICTURE = "#ffffff"
GREY = "#7f7f7f"
HEX = re.compile(r"^#[0-9a-f]{6}$")


def luminance(colour: str) -> float:
    """Its relative luminance, as WCAG measures it."""

    def channel(at: int) -> float:
        c = int(colour[at : at + 2], 16) / 255
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)


def contrast(a: str, b: str) -> float:
    """The contrast ratio of two colours, from 1 to 21."""
    la, lb = luminance(a), luminance(b)
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)


@dataclass(frozen=True)
class Colour:
    name: str
    colour: str
    default: str

    @property
    def changed(self) -> bool:
        return self.colour != self.default


@dataclass(frozen=True)
class Colours:
    """The colours of one kind of thing, and how a troupe changes them."""

    # What it is, "clan" or "sect": in a refusal, and in the troupe's log.
    kind: str
    # The log's action for a change.
    action: str
    defaults: Mapping[str, str]
    # The colour of a name with none of Horatio's.
    fallback: str
    # Every name the troupe can give a colour.
    names: Callable[[Session, Troupe], list[str]]
    # The troupe's own, by name, and where they are kept.
    kept: Callable[[Troupe], dict[str, str]]
    keep: Callable[[Troupe, dict[str, str]], None]

    def default(self, name: str) -> str:
        return self.defaults.get(name, self.fallback)

    def of(self, troupe: Troupe, name: str) -> str:
        """The colour the troupe's maps show it in."""
        return self.kept(troupe).get(name) or self.default(name)

    def palette(self, db: Session, troupe: Troupe) -> list[Colour]:
        """Every one's colour for the troupe, with Horatio's."""
        return [
            Colour(name, self.of(troupe, name), self.default(name))
            for name in self.names(db, troupe)
        ]

    def change(
        self, db: Session, user: User, troupe: Troupe, name: str, colour: str | None
    ) -> None:
        """Give it a colour of the troupe's own, or put Horatio's back with None."""
        if name not in self.names(db, troupe):
            raise unprocessable(f"There is no {self.kind} {name!r}.")
        was = self.kept(troupe)
        kept = dict(was)
        if colour is None or colour.lower() == self.default(name):
            kept.pop(name, None)
        else:
            colour = colour.lower()
            if not HEX.match(colour):
                raise unprocessable("A colour is written #rrggbb.")
            kept[name] = colour
        if kept == was:
            return
        self.keep(troupe, kept)
        db.flush()
        said: dict[str, Any] = {self.kind: name, "colour": kept.get(name, "Horatio's own")}
        audit.record(db, user, self.action, troupe_id=troupe.id, **said)

    def set_all(self, db: Session, user: User, troupe: Troupe, colours: Mapping[str, str]) -> None:
        """Make these the troupe's own, and put Horatio's back for the rest."""
        for name in sorted({*self.kept(troupe), *colours}):
            self.change(db, user, troupe, name, colours.get(name))
