"""The rules for an NPC's own numbers (horatio.rules.npc_numbers, issue #1691)."""

import pytest

from horatio.rules import stock
from horatio.rules.npc_kinds import Resource, kinds_for
from horatio.rules.npc_numbers import (
    OWN_WILLPOWER_RULE,
    STOCK_HEALTH,
    Own,
    Track,
    numbers,
    to_sheet,
    told,
    with_own,
)


def test_what_is_kept_reads_back_and_nothing_set_is_none() -> None:
    own = Own(
        health={"Healthy": 0},
        willpower=0,
        resource_per_turn=2,
        tracks=(Track("a", "Armour", 3),),
        heals="1 a round",
        members={2: "Bramble"},
        gone={"b": "Hide"},
    )
    assert Own.read(own.kept()) == own
    assert Own().kept() is None
    assert Own.read(None) == Own()


@pytest.mark.parametrize(
    ("total", "each"), [(12, [4, 4, 4]), (11, [4, 4, 3]), (10, [4, 3, 3]), (1, [1, 0, 0])]
)
def test_a_stock_npcs_health_is_shared_over_a_sheets_three(total: int, each: list[int]) -> None:
    own = to_sheet(Own(health={STOCK_HEALTH: total}, willpower=2, members={1: "Bramble"}))
    assert list(own.health.values()) == each
    assert (own.willpower, own.members) == (2, {})


def test_an_npc_is_never_left_with_no_health_levels() -> None:
    # Set while its sheet had injured levels, which it has since lost.
    own = Own(health={"Healthy": 0, "Incapacitated": 0})
    book = (("Healthy", 3), ("Injured", 0), ("Incapacitated", 3))
    assert numbers(own, book, 1, Resource("Blood", 10, 1)).health_total == 6


def test_willpower_given_or_taken_changes_whether_it_retests() -> None:
    thug = stock.stat_block(kinds_for()["mortal"], 2, [])
    given = with_own(thug, Own(willpower=2))
    assert (given.retests, given.rules[0]) == (True, OWN_WILLPOWER_RULE)
    assert with_own(thug, Own()) == thug
    none = with_own(given, Own(willpower=0))
    assert (none.retests, none.rules) == (False, stock.STOCK_RULES)


def test_what_is_set_in_words() -> None:
    own = Own(health={STOCK_HEALTH: 12}, resource_size=15, resists="2 damage", members={1: "Rook"})
    assert told(own) == ["Health 12", "resource 15", "resists “2 damage”", "member 1 is Rook"]
