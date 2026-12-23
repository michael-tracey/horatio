"""The clans' colours on a troupe's maps (horatio.clan_colours, #1543)."""

from horatio.clan_colours import DEFAULTS
from horatio.map_colours import DARK_MAP, LIGHT_PICTURE, contrast
from horatio.rules.files import DATA_DIR, load_rule_set
from horatio.rules.grants import clan_families


def test_every_clan_in_the_catalogue_has_a_colour_of_its_own() -> None:
    clans = clan_families(load_rule_set(DATA_DIR / "bns_met_vampire.toml"))
    assert set(DEFAULTS) == set(clans)
    assert len(set(DEFAULTS.values())) == len(DEFAULTS)


def test_every_colour_stands_out_on_a_dark_map_and_a_light_picture() -> None:
    """At least 4 to 1 against both, beyond the 3 to 1 WCAG asks of shapes."""
    for clan, colour in DEFAULTS.items():
        assert contrast(colour, DARK_MAP) >= 4, clan
        assert contrast(colour, LIGHT_PICTURE) >= 4, clan
