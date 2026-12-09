"""The round tracker's rules (horatio.fights; MET: VtM core pp. 122, 214, 276–282)."""

from horatio import fights
from horatio.fights import Card


def test_celerity_rounds_come_from_rapidity_fleetness_and_quickness() -> None:
    assert [fights.celerity_rounds(c) for c in range(6)] == [0, 0, 0, 1, 1, 2]
    assert fights.celerity_rounds(5, quickness=True) == 3
    rows = [("disciplines", "Celerity", 5), ("elder_disciplines", "Celerity: Quickness", None)]
    assert fights.sheet_celerity_rounds(rows) == 3
    assert fights.sheet_celerity_rounds([("disciplines", "Potence", 5)]) == 0


def test_everyone_acts_in_the_everyman_round_and_only_the_fast_after() -> None:
    assert [fights.acts_in(r, 0) for r in range(4)] == [True, False, False, False]
    assert [fights.acts_in(r, 2) for r in range(4)] == [True, True, True, False]


def test_the_turn_ends_after_the_last_celerity_round_anyone_acts_in() -> None:
    assert fights.next_round(1, 0, [0, 0], "round") == (2, 0)
    assert fights.next_round(1, 0, [0, 2], "round") == (1, 1)
    assert fights.next_round(1, 1, [0, 2], "round") == (1, 2)
    assert fights.next_round(1, 2, [0, 2], "round") == (2, 0)
    # Next turn skips what is left of this one.
    assert fights.next_round(3, 1, [0, 2], "turn") == (4, 0)


def test_holding_both_actions_gives_5_the_next_round_it_acts_in_once() -> None:
    held = fights.leave_round(Card(rounds=0, holding=True, physical=2), 0)
    assert held == Card(rounds=0, bonus=True)
    # It has no actions in the Celerity rounds, so it keeps the +5 through them.
    assert fights.leave_round(held, 1).bonus
    # Used in the next everyman round, unless it holds again: never more than +5.
    assert not fights.leave_round(Card(rounds=0, bonus=True, acted=True), 0).bonus
    assert fights.leave_round(Card(rounds=0, bonus=True, holding=True), 0).bonus


def test_attack_limits_per_round() -> None:
    assert fights.LIMITS == {"physical": 2, "mental": 1, "social": 1}
    assert fights.over_limit(Card(rounds=0, physical=2, mental=1, social=1)) == []
    assert fights.over_limit(Card(rounds=0, physical=3, social=2)) == ["physical", "social"]
