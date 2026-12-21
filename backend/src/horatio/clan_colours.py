"""The colours a troupe's maps show clan territories in (#1543).

Each clan has a colour of Horatio's, the same on every map, picked to be told apart and
to stand out from both a dark map and a light picture: every one has a contrast of 4
to 1 or more against the dark real-world map's land (#1f1f1f) and against white
(`contrast`, tests/test_clan_colours.py). A troupe's staff can change a clan's colour
for their troupe in Setup › The world (Troupe.clan_colours), and put it back.

Colours are by clan without the bloodline ("Toreador", never "Toreador: Ishtarri"), and
the clans are the rules catalogue's (horatio.rules.grants.clan_families). "Assamite"
stays the key whatever the troupe calls the clan (horatio.clan_names).
"""

import re
from dataclasses import dataclass

from sqlalchemy.orm import Session

from horatio import audit
from horatio.models import Troupe, User
from horatio.rules.grants import clan_families
from horatio.rules.store import read_troupe_rules
from horatio.sheets import unprocessable

DEFAULTS: dict[str, str] = {
    "Assamite": "#bc683f",
    "Baali": "#ee2b6c",
    "Brujah": "#ee3333",
    "Caitiff": "#7f7f7f",
    "Cappadocians": "#897e66",
    "Daughters of Cacophony": "#d826d8",
    "Followers of Set": "#987c08",
    "Gangrel": "#3b902a",
    "Gargoyles": "#68819a",
    "Giovanni": "#238b8b",
    "Lasombra": "#9667d9",
    "Lhiannan": "#1a9242",
    "Malkavian": "#bd47e5",
    "Nagaraja": "#358c77",
    "Nosferatu": "#6b8833",
    "Ravnos": "#cf5d0b",
    "Salubri": "#0e89b1",
    "Toreador": "#e72b99",
    "Tremere": "#bb608e",
    "Tzimisce": "#688851",
    "Ventrue": "#5177ec",
}
# A clan the catalogue gains before it has a colour of its own.
FALLBACK = "#7f7f7f"
# What the colours are measured against: the dark real-world map's land, and a light picture.
DARK_MAP = "#1f1f1f"
LIGHT_PICTURE = "#ffffff"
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


def clans(db: Session, troupe: Troupe) -> list[str]:
    """The clans, without their bloodlines, from the troupe's vampire rules."""
    return sorted(clan_families(read_troupe_rules(db, "vampire", troupe.id).rule_set))


def colour_of(troupe: Troupe, clan: str) -> str:
    """The colour the troupe's maps show the clan's territories in."""
    return troupe.clan_colours.get(clan) or DEFAULTS.get(clan, FALLBACK)


@dataclass(frozen=True)
class ClanColour:
    clan: str
    colour: str
    default: str

    @property
    def changed(self) -> bool:
        return self.colour != self.default


def palette(db: Session, troupe: Troupe) -> list[ClanColour]:
    """Every clan's colour for the troupe, with Horatio's."""
    return [
        ClanColour(clan, colour_of(troupe, clan), DEFAULTS.get(clan, FALLBACK))
        for clan in clans(db, troupe)
    ]


def change(db: Session, user: User, troupe: Troupe, clan: str, colour: str | None) -> None:
    """Give the clan a colour of the troupe's own, or put Horatio's back with None."""
    if clan not in clans(db, troupe):
        raise unprocessable(f"There is no clan {clan!r}.")
    kept = dict(troupe.clan_colours)
    if colour is None or colour.lower() == DEFAULTS.get(clan, FALLBACK):
        kept.pop(clan, None)
    else:
        colour = colour.lower()
        if not HEX.match(colour):
            raise unprocessable("A colour is written #rrggbb.")
        kept[clan] = colour
    if kept == troupe.clan_colours:
        return
    troupe.clan_colours = kept
    db.flush()
    audit.record(
        db,
        user,
        "map.clan_colour",
        troupe_id=troupe.id,
        clan=clan,
        colour=kept.get(clan, "Horatio's own"),
    )
