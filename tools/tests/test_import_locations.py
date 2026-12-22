#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "pytest>=8",
#     "requests>=2.31",
#     "rich>=13",
#     "python-dotenv>=1.0",
#     "google-auth>=2.20",
#     "google-auth-oauthlib>=1.2",
#     "openpyxl>=3.1",
# ]
# ///
"""The pure parts of tools/import_locations.py (#1550): reading each column of a made-up
sheet in the troupe's layout, matching names, and what is sent to Horatio, so that a
second run sends nothing. Google and Horatio themselves are checked by hand, and the
import's endpoint by backend/tests/test_api_location_import.py.

    uv run tools/tests/test_import_locations.py
"""

import importlib.util
import sys
from pathlib import Path
from typing import Any

import pytest

TOOLS = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(TOOLS))
spec = importlib.util.spec_from_file_location("import_locations", TOOLS / "import_locations.py")
assert spec is not None and spec.loader is not None
tool = importlib.util.module_from_spec(spec)
sys.modules["import_locations"] = tool
spec.loader.exec_module(tool)

# A made-up Master tab, in the troupe's layout: the name has no heading, and the second
# Feeding Block and the mail-out columns are left alone.
MASTER_HEAD = [
    "",
    "Conglomerate",
    "Controlled by",
    "Influence Category",
    "Google Place",
    "Address",
    "Web Address",
    "Feeding Block",
    "Type",
    *[f"Feature {n}" for n in range(1, 11)],
    "Requirements",
    "Locked",
    "Create Quest",
    "Send Owned",
    "Send Quest",
    "Recipient",
    "Send Qualities",
    "Send log",
    "Feeding Block",
    "latitude",
    "longitude",
]


def master_row(**cells: str) -> list[str]:
    row = [""] * len(MASTER_HEAD)
    names = {
        "name": 0,
        "conglomerate": 1,
        "controller": 2,
        "influence": 3,
        "place": 4,
        "address": 5,
        "web": 6,
        "block": 7,
        "type": 8,
        "requirements": 19,
        "locked": 20,
        "send_log": 26,
        "block2": 27,
        "lat": 28,
        "lon": 29,
    }
    for key, value in cells.items():
        if key.startswith("feature"):
            row[8 + int(key.removeprefix("feature"))] = value
        else:
            row[names[key]] = value
    return row


MASTER = [
    MASTER_HEAD,
    master_row(
        name="  \n Grove Market\n",
        controller="Agnès Moreau",
        influence="Elite: Finance",
        place="@Grove\u200b Market",
        address="1 Market Square\nAshford",
        web="grovemarket.example.com",
        block="The Rack",
        type="Prestige 3",
        feature1="Conglomerate",
        feature2="guards",
        requirements="Streetwise 3, Fame 1",
        locked="FALSE",
        send_log="someone@example.com",
        block2="Ignored",
        lat="35.5951",
        lon="-82.5515",
    ),
    master_row(
        name="Grove Market Bakery",
        conglomerate="Grove Market",
        controller="The Night Baron",
        type="Simple 2",
        feature1="Laboratory (Baking)",
        feature2="Rooftop Garden",
        locked="TRUE",
    ),
    master_row(name="Old Mill", controller="Lucien", type="Simple 4", block="Brujah"),
    master_row(name="Odd Place", type="Mythic 2"),
    master_row(),
]

HAVENS = [
    [
        "",
        "Owner",
        "Google Place",
        "Address",
        "Haven Rating",
        *[f"Feature {n}" for n in range(1, 8)],
        "Notes",
    ],
    [
        "",
        "Agnes Moreau",
        "",
        "4 Mill Lane\nAshford",
        "N/A",
        "Luxury",
        "Moat",
        "",
        "",
        "",
        "",
        "",
        "Up three flights.",
    ],
    ["Lucien's crypt", "Lucien", "", "", "2", "", "", "", "", "", "", "", ""],
]

QUALITIES = [
    ["Stock Trait", "Description", "Skill / Ability 1", "Skill / Ability 2", "Skill / Ability 3"],
    ["Rooftop Garden", "A garden on the roof.", "Survival", "Crafts", ""],
]

BLOCKS = [
    ["Name", "WKT", "Description"],
    ["A1", "POLYGON ((-82.49 35.41, -82.50 35.41, -82.50 35.42, -82.49 35.41))", "By the river."],
]

CATALOGUE: dict[str, Any] = {
    "qualities": [{"name": n} for n in ("Conglomerate", "Guards", "Laboratory", "Staff")],
    "haven_advantages": [{"name": n} for n in ("Luxury", "Security")],
    "influence_areas": {"elite": ["Finance", "High Society"], "underworld": ["Finance", "Street"]},
    "characters": [
        {"id": "c-agnes", "name": "Agnes Moreau", "kind": "pc", "haven": 2},
        {"id": "c-lucien", "name": "Lucien", "kind": "npc", "haven": 1},
        {"id": "c-lucie", "name": "Lucien", "kind": "pc", "haven": 0},
    ],
}


def new_run(**kwargs: Any) -> Any:
    run = tool.Run(horatio=None, troupe={"id": "t"}, dry_run=False, ask=False, **kwargs)
    run.catalogue = CATALOGUE
    run.sheet_qualities = {tool.normalise(q.name): q for q in tool.read_qualities(QUALITIES)}
    return run


# --- cells ------------------------------------------------------------------------------------


def test_cells_lose_what_does_not_show() -> None:
    assert tool.one_line("  \n Grove\u200b  Market\n") == "Grove Market"
    assert tool.clean("\ufeffStreetwise 3\u00a0") == "Streetwise 3"
    assert tool.lines_joined("1 Market Square,\n\n  Ashford ") == "1 Market Square, Ashford"
    assert tool.place_text("@\u200bGrove Market ") == "Grove Market"


def test_a_downloaded_cell_reads_as_google_shows_it() -> None:
    assert [tool.cell_text(v) for v in (None, True, False, 4.0, 35.5951, "x")] == [
        "",
        "TRUE",
        "FALSE",
        "4",
        "35.5951",
        "x",
    ]


def test_the_sheets_id_comes_from_its_link() -> None:
    sheet = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ab"
    assert (
        tool.sheet_id(f"https://docs.google.com/spreadsheets/d/{sheet}/edit?gid=0#gid=0") == sheet
    )
    assert tool.sheet_id(sheet) == sheet
    with pytest.raises(ValueError):
        tool.sheet_id("not a sheet")


@pytest.mark.parametrize(
    ("text", "found"),
    [
        ("Simple 4", ("standard", 4)),
        ("simple4", ("standard", 4)),
        ("Complex 2", ("prestige", 2)),
        ("Epic 5", ("iconic", 5)),
        ("Heroic 1", ("iconic", 1)),
        ("Prestige 3", ("prestige", 3)),
        ("Iconic 2", ("iconic", 2)),
        ("Standard 1", ("standard", 1)),
        ("Simple 6", None),
        ("Mythic 2", None),
        ("Simple", None),
        ("", None),
    ],
)
def test_a_type_is_a_kind_and_rating(text: str, found: tuple[str, int] | None) -> None:
    assert tool.parse_type(text) == found


def test_locked_latitude_longitude_and_haven_rating() -> None:
    assert [tool.parse_bool(t) for t in ("TRUE", "FALSE", "", "maybe")] == [
        True,
        False,
        False,
        None,
    ]
    assert tool.parse_pin("35.5951", "-82.5515") == (35.5951, -82.5515)
    assert tool.parse_pin("", "") is None
    assert isinstance(tool.parse_pin("35.5", ""), str)
    assert isinstance(tool.parse_pin("135", "10"), str)
    assert tool.parse_haven_rating("N/A") is None
    assert tool.parse_haven_rating("3") == 3
    assert isinstance(tool.parse_haven_rating("9"), str)


def test_a_feature_carries_its_detail_in_brackets() -> None:
    assert tool.feature_parts("Laboratory (Baking)") == ("Laboratory", "Baking")
    assert tool.feature_parts(" Guards ") == ("Guards", "")


def test_a_wkt_polygon_is_its_outer_ring() -> None:
    assert tool.parse_polygon(
        "POLYGON ((-82.49 35.41, -82.50 35.41, -82.50 35.42, -82.49 35.41))"
    ) == [[-82.49, 35.41], [-82.50, 35.41], [-82.50, 35.42]]
    for bad in ("LINESTRING (1 2, 3 4)", "POLYGON ((1 2, 3 4, 1 2))", "POLYGON ((1 x, 2 3, 4 5))"):
        with pytest.raises(ValueError):
            tool.parse_polygon(bad)


def test_web_addresses_and_map_links() -> None:
    assert tool.web_address("grovemarket.example.com") == ("https://grovemarket.example.com", None)
    assert tool.web_address("https://x.example.com/a") == ("https://x.example.com/a", None)
    assert tool.web_address("ask at the bar")[0] == ""
    assert (
        tool.map_link_for("Grove Market")
        == "https://www.google.com/maps/search/?api=1&query=Grove+Market"
    )
    assert tool.map_link_for("") == ""


# --- the tabs ---------------------------------------------------------------------------------


def test_the_master_tab_reads_each_column() -> None:
    market, bakery, mill, odd = tool.read_master(MASTER)
    assert (market.row, market.name, market.controller) == (2, "Grove Market", "Agnès Moreau")
    assert (market.influence, market.place) == ("Elite: Finance", "Grove Market")
    assert (market.address, market.web, market.block) == (
        "1 Market Square, Ashford",
        "grovemarket.example.com",
        "The Rack",
    )
    assert (market.type_text, market.features) == ("Prestige 3", ["Conglomerate", "guards"])
    assert (market.requirements, market.locked) == ("Streetwise 3, Fame 1", "FALSE")
    assert (market.lat, market.lon) == ("35.5951", "-82.5515")
    assert bakery.conglomerate == "Grove Market" and bakery.locked == "TRUE"
    assert mill.block == "Brujah" and odd.type_text == "Mythic 2"


def test_the_other_tabs() -> None:
    agnes, lucien = tool.read_havens(HAVENS)
    assert (agnes.name, agnes.owner, agnes.rating) == ("", "Agnes Moreau", "N/A")
    assert (agnes.address, agnes.features, agnes.notes) == (
        "4 Mill Lane, Ashford",
        ["Luxury", "Moat"],
        "Up three flights.",
    )
    assert (lucien.name, lucien.rating) == ("Lucien's crypt", "2")
    (garden,) = tool.read_qualities(QUALITIES)
    assert (garden.name, garden.skills) == ("Rooftop Garden", ["Survival", "Crafts"])
    (block,) = tool.read_blocks(BLOCKS)
    assert (block.name, block.description) == ("A1", "By the river.")
    assert tool.tab({"Feeding Blocks ": BLOCKS}, tool.BLOCKS) is BLOCKS


# --- names ------------------------------------------------------------------------------------


def test_names_match_whatever_their_case_and_accents() -> None:
    people = new_run().people
    assert [p.id for p in tool.same_name(people, "agnès  MOREAU")] == ["c-agnes"]
    assert [p.id for p in tool.same_name(people, "Lucien")] == ["c-lucien", "c-lucie"]
    assert [p.id for p in tool.close_names(people, "Agnes")] == ["c-agnes"]
    assert tool.close_names(people, "Bertha") == []


def test_an_influence_category_is_a_type_and_area() -> None:
    areas = CATALOGUE["influence_areas"]
    assert tool.influence_of("Elite: Finance", areas) == ("elite", "Finance")
    assert tool.influence_of("Finance (Underworld)", areas) == ("underworld", "Finance")
    assert tool.influence_of("Street", areas) == ("underworld", "Street")
    # In both lists, and in none.
    assert tool.influence_of("Finance", areas) is None
    assert tool.influence_of("Bowling", areas) is None


def test_controllers_without_asking() -> None:
    run = new_run()
    assert run.controller("Agnes Moreau", "row").id == "c-agnes"
    assert run.controller("", "row") is None
    assert run.controller("N/A", "row") is None
    assert run.controller("Uncontrollable", "row") == "uncontrollable"
    # Two characters called Lucien, and nobody called the Night Baron: names in words.
    assert run.controller("Lucien", "row") == "Lucien"
    assert run.controller("The Night Baron", "row") == "The Night Baron"


def test_an_answer_counts_for_the_whole_run(monkeypatch: pytest.MonkeyPatch) -> None:
    run = new_run()
    run.ask = True
    answers = iter(["2"])
    monkeypatch.setattr(tool.Prompt, "ask", lambda *a, **k: next(answers))
    assert run.controller("Lucien", "row 4").id == "c-lucie"
    assert run.controller("lucien", "row 9").id == "c-lucie"


# --- what is sent -----------------------------------------------------------------------------


def test_each_master_column_becomes_a_locations_field() -> None:
    run = new_run(add_qualities=True)
    market, bakery, mill, odd = [run.plan_location(s) for s in tool.read_master(MASTER)]
    assert market.body == {
        "name": "Grove Market",
        "kind": "prestige",
        "rating": 3,
        "control": "character",
        "controller_id": "c-agnes",
        "influence_type": "elite",
        "influence_area": "Finance",
        "address": "1 Market Square, Ashford",
        "map_link": "https://www.google.com/maps/search/?api=1&query=Grove+Market",
        "web_address": "https://grovemarket.example.com",
        "feeding_block": "The Rack",
        "qualities": [{"name": "Conglomerate", "detail": ""}, {"name": "Guards", "detail": ""}],
        "quest_requirements": "Streetwise 3, Fame 1",
        "locked": False,
        "pin": {"lat": 35.5951, "lon": -82.5515},
    }
    assert market.notes == [] and market.failed is None
    assert bakery.body["parent"] == "Grove Market"
    assert (bakery.body["control"], bakery.body["controller_name"]) == ("named", "The Night Baron")
    assert bakery.body["qualities"] == [
        {"name": "Laboratory", "detail": "Baking"},
        {"name": "Rooftop Garden", "detail": ""},
    ]
    assert bakery.body["locked"] is True
    assert [q["name"] for q in run.quality_bodies()] == ["Rooftop Garden"]
    assert run.quality_bodies()[0]["suggested"] == [{"text": "Survival"}, {"text": "Crafts"}]
    assert mill.body["controller_name"] == "Lucien" and mill.body["feeding_block"] == "Brujah"
    assert odd.failed is not None and "Mythic 2" in odd.failed


def test_a_feature_horatio_has_not_is_reported_without_add_qualities() -> None:
    run = new_run()
    bakery = run.plan_location(tool.read_master(MASTER)[1])
    assert bakery.body["qualities"] == [{"name": "Laboratory", "detail": "Baking"}]
    assert bakery.notes == [
        "Feature “Rooftop Garden” isn't a quality in Horatio (--add-qualities adds it from"
        " the Qualities tab): left out"
    ]
    assert run.quality_bodies() == []


def test_a_haven_is_its_owners() -> None:
    run = new_run()
    agnes, lucien = [run.plan_haven(h) for h in tool.read_havens(HAVENS)]
    assert agnes.name == "Agnes Moreau's Haven"
    assert agnes.body == {
        "kind": "haven",
        "haven_of_id": "c-agnes",
        "address": "4 Mill Lane, Ashford",
        "haven_advantages": ["Luxury"],
        "notes": "Up three flights.",
        "name": "Agnes Moreau's Haven",
    }
    assert agnes.notes == ["Feature “Moat” isn't a Haven advantage in Horatio: left out"]
    # Two characters called Lucien: without asking, the Haven is left out.
    assert lucien.failed == "its owner, Lucien, isn't one of the troupe's characters"


def test_a_conglomerate_goes_before_its_subsidiaries() -> None:
    plans = [
        tool.Planned("Master", 2, "Bakery", {"name": "Bakery", "parent": "Grove Market"}),
        tool.Planned("Master", 3, "Kiosk", {"name": "Kiosk", "parent": "bakery"}),
        tool.Planned("Master", 4, "Grove Market", {"name": "Grove Market"}),
        tool.Planned("Master", 5, "Ring A", {"name": "Ring A", "parent": "Ring B"}),
        tool.Planned("Master", 6, "Ring B", {"name": "Ring B", "parent": "Ring A"}),
    ]
    assert [p.name for p in tool.ordered(plans)] == [
        "Grove Market",
        "Bakery",
        "Kiosk",
        "Ring B",
        "Ring A",
    ]
    assert [len(c) for c in tool.chunks(plans, 2)] == [2, 2, 1]


def as_listed(body: dict[str, Any], names: dict[str, str], ids: dict[str, str]) -> dict[str, Any]:
    """A location as Horatio would list it, made from what was sent."""
    control = body.get("control", "none")
    controller = None
    if control == "character":
        controller = {"id": body["controller_id"], "name": names[body["controller_id"]]}
    elif control == "named":
        controller = {"id": None, "name": body["controller_name"]}
    owner = body.get("haven_of_id")
    parent = body.get("parent")
    return {
        "id": ids[body["name"]],
        "name": body["name"],
        "kind": body.get("kind", "standard"),
        "rating": body.get("rating", 2),
        "control": control,
        "controller": controller,
        "influence_type": body.get("influence_type"),
        "influence_area": body.get("influence_area", ""),
        "address": body.get("address", ""),
        "web_address": body.get("web_address", ""),
        "map_link": body.get("map_link", ""),
        "feeding_block": body.get("feeding_block", ""),
        "quest_requirements": body.get("quest_requirements", ""),
        "notes": body.get("notes", ""),
        "locked": body.get("locked", False),
        "qualities": [
            {"name": q["name"], "detail": q["detail"]} for q in body.get("qualities", [])
        ],
        "haven_advantages": body.get("haven_advantages", []),
        "haven_of": {"id": owner, "name": names[owner]} if owner else None,
        "parent": {"id": ids[parent], "name": parent} if parent else None,
    }


def test_a_second_run_sends_nothing() -> None:
    first = new_run(add_qualities=True)
    plans = [first.plan_location(s) for s in tool.read_master(MASTER)]
    plans += [first.plan_haven(h) for h in tool.read_havens(HAVENS)]
    sending = first.decide(plans)
    assert [p.name for p in sending] == [
        "Grove Market",
        "Grove Market Bakery",
        "Old Mill",
        "Agnes Moreau's Haven",
    ]
    assert [(o.name, o.result) for o in first.outcomes] == [
        ("Odd Place", "failed"),
        ("Lucien's crypt", "failed"),
    ]

    # What Horatio lists after the first run, with the market's pin on the main map.
    ids = {p.body["name"]: f"l-{n}" for n, p in enumerate(sending)}
    second = new_run(add_qualities=True)
    second.catalogue = {
        **CATALOGUE,
        "qualities": [*CATALOGUE["qualities"], {"name": "Rooftop Garden"}],
    }
    second.locations = [as_listed(p.body, first.names, ids) for p in sending]
    second.pins = {"l-0": (35.5951, -82.5515)}
    plans = [second.plan_location(s) for s in tool.read_master(MASTER)]
    plans += [second.plan_haven(h) for h in tool.read_havens(HAVENS)]
    assert second.decide(plans) == []
    assert [o.result for o in second.outcomes if o.result != "failed"] == ["unchanged"] * 4
    assert second.quality_bodies() == []

    # A changed row is shown beside Horatio's, and with --existing update, sent with its id.
    changed = [row[:] for row in MASTER]
    changed[3][8] = "Simple 5"
    third = new_run(add_qualities=True)
    third.catalogue, third.locations, third.pins = second.catalogue, second.locations, second.pins
    third.policy = "update"
    plans = [third.plan_location(s) for s in tool.read_master(changed)]
    (mill,) = third.decide(plans)
    assert (mill.name, mill.body["id"], mill.body["rating"]) == ("Old Mill", "l-2", 5)
    assert tool.differences(mill.body, mill.existing, None, third.names) == [
        ("Type", "standard 4", "standard 5")
    ]


def test_a_haven_its_player_named_is_found_by_its_owner() -> None:
    run = new_run()
    run.locations = [
        as_listed(
            {"name": "The Loft", "kind": "haven", "haven_of_id": "c-agnes", "rating": 2},
            run.names,
            {"The Loft": "l-9"},
        )
    ]
    (agnes,) = [run.plan_haven(h) for h in tool.read_havens(HAVENS)[:1]]
    assert agnes.existing is not None and agnes.name == "The Loft"
    assert "name" not in agnes.body


def test_a_dry_run_sends_only_the_import_as_a_dry_run() -> None:
    client = tool.Client("http://localhost:5173", dry_run=True)
    with pytest.raises(tool.WriteRefused):
        client.call("POST", "/troupes/t/locations/import", {"dry_run": False})
    with pytest.raises(tool.WriteRefused):
        client.call("POST", "/maps/m/areas", {"dry_run": True})


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q", "-p", "no:cacheprovider"]))
