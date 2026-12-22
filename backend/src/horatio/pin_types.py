"""The types of pin on a map (#1608; CONTEXT.md: Pin Type): what kind of place a pin
stands for, which the maps show as an icon in it and name in words. A location's is its
own, the same on every map; a labelled pin has one of its own. Kept apart from a
location's standard, prestige or iconic, and it changes no rule.

The list is fixed. frontend/src/pages/maps/pinTypes.ts has each one's name and icon.
"""

from typing import Literal, get_args

PinType = Literal[
    "bar",
    "restaurant",
    "shop",
    "office",
    "hotel",
    "house",
    "church",
    "graveyard",
    "hospital",
    "police",
    "school",
    "museum",
    "theatre",
    "park",
    "industrial",
    "docks",
    "station",
    "landmark",
]

PIN_TYPES: tuple[str, ...] = get_args(PinType)
# What the database allows, for a table's CHECK.
KNOWN = "pin_type is null or pin_type in ({})".format(", ".join(f"'{t}'" for t in PIN_TYPES))
