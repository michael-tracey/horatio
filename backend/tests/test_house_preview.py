"""The house rule preview's numbers (horatio.house_preview), which say what a house
merit's switch does to the pools as the Play View counts them."""

from pathlib import Path

from horatio import reference as R
from horatio.house_preview import switched_total
from horatio.rules.files import DATA_DIR, load_rule_set


def part(label: str, value: int) -> R.PoolPart:
    return R.PoolPart(label=label, value=value)


def test_a_swapped_part_counts_as_the_play_view_counts_it() -> None:
    """Issue #1288: Displacement Aura's Mental for Physical and Stealth for Dodge
    (Vol. 2 Issue 1 p. 63; #1249), as pools.test.ts has it. A change to Mental
    reaches "Mental (Displacement Aura)", and leaves Physical the higher."""
    horrid = R.SwitchedPart(
        switch="Horrid Form", label="Mental (Horrid Form)", value=-4, attribute="Mental"
    )
    dodge = R.TestPool(
        key="dodge",
        name="Dodge",
        group="Combat",
        parts=[part("Mental (Displacement Aura)", 6), part("Stealth (Displacement Aura)", 4)],
        total=10,
        switched=[R.SwitchedPart(switch="Celerity", label="Legerity", value=2), horrid],
        swaps=[
            R.PoolSwap(
                part=0,
                usual=part("Physical", 3),
                other=part("Mental (Displacement Aura)", 6),
                unless="Grappled",
            ),
            R.PoolSwap(
                part=1,
                usual=part("Dodge", 2),
                other=part("Stealth (Displacement Aura)", 4),
                unless="Grappled",
            ),
        ],
    )
    assert switched_total(dodge, "Celerity") == 12
    assert switched_total(dodge, "Horrid Form") == 3 + 4
    assert switched_total(dodge, "Grappled") == 3 + 2


def test_a_merit_held_for_two_details_counts_once() -> None:
    """Issue #1288: Keeper of a Sacred Text (core p. 453) held for two texts gives
    +5 to Lore with the text's specialization, not +10."""
    rule_set = load_rule_set(Path(DATA_DIR) / "bns_met_vampire.toml")

    def lore(*details: str) -> R.TestPool:
        sheet = R.Sheet()
        sheet.add("attributes", "Attributes", "Mental", 5, rule_set)
        sheet.add("skills", "Skills", "Lore", 3, rule_set)
        for detail in details:
            sheet.add("merits", "Merits", "Keeper of a Sacred Text", 1, rule_set, None, detail)
        worked = R.work_out(sheet, {})
        found = R.pools(sheet, worked.effects, worked.hurts, worked.switches)
        return next(p for p in found if p.key == "skill:Lore")

    once = lore("Sabbat Doctrine")
    assert [(v.total, [p.value for p in v.parts]) for v in once.variants] == [(13, [5])]
    twice = lore("Sabbat Doctrine", "Cainite Heresy")
    assert [v.total for v in twice.variants] == [13]
