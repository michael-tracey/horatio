"""The colours a troupe's maps show clan territories in (#1543; horatio.map_colours).

A troupe's staff can change a clan's colour for their troupe in Setup › The world
(Troupe.clan_colours), and put it back.

Colours are by clan without the bloodline ("Toreador", never "Toreador: Ishtarri"), and
the clans are the rules catalogue's (horatio.rules.grants.clan_families). "Assamite"
stays the key whatever the troupe calls the clan (horatio.clan_names).
"""

from sqlalchemy.orm import Session

from horatio.map_colours import GREY, Colours
from horatio.models import Troupe
from horatio.rules.grants import clan_families
from horatio.rules.store import read_troupe_rules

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


def clans(db: Session, troupe: Troupe) -> list[str]:
    """The clans, without their bloodlines, from the troupe's vampire rules."""
    return sorted(clan_families(read_troupe_rules(db, "vampire", troupe.id).rule_set))


def _keep(troupe: Troupe, colours: dict[str, str]) -> None:
    troupe.clan_colours = colours


COLOURS = Colours(
    kind="clan",
    action="map.clan_colour",
    defaults=DEFAULTS,
    # A clan the catalogue gains before it has a colour of its own.
    fallback=GREY,
    names=clans,
    kept=lambda troupe: troupe.clan_colours,
    keep=_keep,
)
