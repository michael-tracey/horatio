"""The sects' colours on a troupe's maps (horatio.sect_colours, #1628)."""

from itertools import combinations
from math import dist

import pytest

from horatio.map_colours import DARK_MAP, GREY, LIGHT_PICTURE, contrast
from horatio.models import MapArea, Troupe
from horatio.rules.files import DATA_DIR, load_rule_set
from horatio.sect_colours import COLOURS, DEFAULTS, claim_colour

MAIN = ("Camarilla", "Sabbat", "Anarch", "Independent Alliance")
Row = tuple[float, float, float]
# How each kind of colour blindness, at its fullest, mixes linear red, green and blue
# (Machado, Oliveira and Fernandes, 2009).
SIGHT: dict[str, tuple[Row, Row, Row]] = {
    "full colour": ((1, 0, 0), (0, 1, 0), (0, 0, 1)),
    "protanopia": (
        (0.152286, 1.052583, -0.204868),
        (0.114503, 0.786281, 0.099216),
        (-0.003882, -0.048116, 1.051998),
    ),
    "deuteranopia": (
        (0.367322, 0.860646, -0.227968),
        (0.280085, 0.672501, 0.047413),
        (-0.011820, 0.042940, 0.968881),
    ),
    "tritanopia": (
        (1.255528, -0.076749, -0.178779),
        (-0.078411, 0.930809, 0.147602),
        (0.004733, 0.691367, 0.303900),
    ),
}


def mixed(rows: tuple[Row, Row, Row], values: Row) -> Row:
    a, b, c = (sum(m * v for m, v in zip(row, values, strict=True)) for row in rows)
    return (a, b, c)


def seen_as(colour: str, sight: str) -> Row:
    """The colour as someone with that sight sees it, in OKLab, where distance is
    how different two colours look."""

    def linear(at: int) -> float:
        c = int(colour[at : at + 2], 16) / 255
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    r, g, b = (
        min(1.0, max(0.0, v)) for v in mixed(SIGHT[sight], (linear(1), linear(3), linear(5)))
    )
    x, y, z = mixed(
        (
            (0.4122214708, 0.5363325363, 0.0514459929),
            (0.2119034982, 0.6806995451, 0.1073969566),
            (0.0883024619, 0.2817188376, 0.6299787005),
        ),
        (r, g, b),
    )
    return mixed(
        (
            (0.2104542553, 0.7936177850, -0.0040720468),
            (1.9779984951, -2.4285922050, 0.4505937099),
            (0.0259040371, 0.7827717662, -0.8086757660),
        ),
        (x ** (1 / 3), y ** (1 / 3), z ** (1 / 3)),
    )


def apart(a: str, b: str, sight: str) -> float:
    """How different the two look, in hundredths: about 2 can just be told apart."""
    return 100 * dist(seen_as(a, sight), seen_as(b, sight))


def test_every_sect_in_the_catalogue_has_a_colour_of_its_own() -> None:
    traits = load_rule_set(DATA_DIR / "bns_met_vampire.toml").traits
    assert set(DEFAULTS) == {name for category, name in traits if category == "sect"}
    colours = [*DEFAULTS.values(), COLOURS.fallback]
    assert len(set(colours)) == len(colours)
    for a, b in combinations(colours, 2):
        assert apart(a, b, "full colour") >= 10, (a, b)


def test_every_colour_stands_out_on_a_dark_map_and_a_light_picture() -> None:
    """At least 4 to 1 against both, as the clans' colours are."""
    for colour in (*DEFAULTS.values(), COLOURS.fallback, GREY):
        assert contrast(colour, DARK_MAP) >= 4, colour
        assert contrast(colour, LIGHT_PICTURE) >= 4, colour


@pytest.mark.parametrize("sight", SIGHT)
def test_the_main_sects_are_told_apart_by_someone_colour_blind(sight: str) -> None:
    for a, b in combinations(MAIN, 2):
        assert apart(DEFAULTS[a], DEFAULTS[b], sight) >= 8, (a, b)


def test_a_claim_takes_the_colour_of_the_sect_said_with_it_or_grey() -> None:
    troupe = Troupe(sect_colours={"Sabbat": "#123456"})

    def claim(claimant: str, name: str = "", sect: str = "") -> str:
        return claim_colour(
            troupe, MapArea(claimant=claimant, claimant_name=name, claimant_sect=sect)
        )

    assert claim("sect", "Camarilla") == DEFAULTS["Camarilla"]
    assert claim("sect", "Sabbat") == claim("character", sect="Sabbat") == "#123456"
    assert claim("named", "The Wharf Rats", "Anarch") == DEFAULTS["Anarch"]
    assert claim("character") == claim("named", "Anarch") == claim("unclaimed") == GREY
    # A sect of the troupe's own, or one the catalogue gains later.
    assert claim("sect", "Court of Ash") == COLOURS.fallback
