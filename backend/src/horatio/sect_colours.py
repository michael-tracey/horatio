"""The colours a troupe's maps show sects' domains in (#1628; horatio.map_colours).

A troupe's staff can change a sect's colour for their troupe in Setup › The world
(Troupe.sect_colours), and put it back. The Camarilla, the Sabbat, the Anarchs and the
Independent Alliance, the sects most often on one map, are picked to be told apart by
someone colour-blind too (tests/test_sect_colours.py).

A domain claim takes the colour of the sect it is claimed by or, for a character's or
someone named in words, of the sect staff say it is for (MapArea.claimant_sect). It
never takes one from a character's sheet: players see the map, and a character's sect
may be a secret.
"""

from sqlalchemy.orm import Session

from horatio.map_colours import GREY, Colours
from horatio.models import MapArea, Troupe
from horatio.rules.store import read_troupe_rules

DEFAULTS: dict[str, str] = {
    "Anarch": "#558c41",
    "Anarch Republic": "#a07800",
    "Autarkis": "#c85f41",
    "Camarilla": "#0578ff",
    "Inconnu": "#0087b4",
    "Independent Alliance": "#916eb9",
    "Nictuku": "#d237d2",
    "Sabbat": "#fa1900",
    "Unaffiliated": GREY,
}


def sects(db: Session, troupe: Troupe) -> list[str]:
    """The sects in the troupe's vampire rules."""
    traits = read_troupe_rules(db, "vampire", troupe.id).rule_set.traits
    return sorted(name for category, name in traits if category == "sect")


def _keep(troupe: Troupe, colours: dict[str, str]) -> None:
    troupe.sect_colours = colours


COLOURS = Colours(
    kind="sect",
    action="map.sect_colour",
    defaults=DEFAULTS,
    # A sect of the troupe's own, or one the catalogue gains before it has a colour of
    # its own: not grey, which says there is no sect.
    fallback="#eb2d7d",
    names=sects,
    kept=lambda troupe: troupe.sect_colours,
    keep=_keep,
)


def sect_of(area: MapArea) -> str:
    """The sect a domain claim is for, as staff said it; "" for none."""
    return area.claimant_name if area.claimant == "sect" else area.claimant_sect


def claim_colour(troupe: Troupe, area: MapArea) -> str:
    """The colour a domain claim is shown in: its sect's, or grey with none, as land
    declared unclaimed is."""
    return colour_of(troupe, sect_of(area))


def colour_of(troupe: Troupe, sect: str) -> str:
    return COLOURS.of(troupe, sect) if sect else GREY
