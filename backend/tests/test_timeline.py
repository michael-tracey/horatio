"""The timeline's grouping by game and its before and after (#1358)."""

import uuid
from datetime import UTC, datetime, timedelta

from horatio.timeline import Change, Game, change_of, game_before, until_game

START = datetime(2025, 1, 1, 19, tzinfo=UTC)


def a_game(days: int) -> Game:
    starts = START + timedelta(days=days)
    return Game(
        id=uuid.uuid4(),
        troupe_id=uuid.uuid4(),
        troupe_name="Lords of the Night",
        starts_at=starts,
        ends_at=starts + timedelta(hours=4),
        venue=None,
        since=starts,
    )


def test_a_change_comes_after_the_latest_game_by_then() -> None:
    second, first = a_game(30), a_game(10)
    games = [second, first]
    assert game_before(START, games) is None
    assert game_before(first.since, games) == first
    assert game_before(START + timedelta(days=29), games) == first
    assert game_before(START + timedelta(days=40), games) == second
    assert game_before(START, []) is None


def test_a_jump_to_a_game_starts_before_the_next() -> None:
    third, second, first = a_game(30), a_game(20), a_game(10)
    games = [third, second, first]
    assert until_game(first.id, games) == second.since
    assert until_game(second.id, games) == third.since
    assert until_game(third.id, games) is None
    assert until_game(uuid.uuid4(), games) is None


def test_before_and_after_from_what_events_hold() -> None:
    bought = {"name": "Dominate", "detail": "", "from_rating": 2, "to_rating": 3, "cost": 6}
    assert change_of("sheet.purchase", bought) == Change("Dominate", "2", "3", 6)
    first = {**bought, "from_rating": None, "to_rating": 1, "detail": "Singing", "free": "given"}
    assert change_of("sheet.purchase", first) == Change("Dominate: Singing", "0", "1", 0)
    assert change_of(
        "sheet.free_change", {"name": "Brawl", "from_rating": 3, "to_rating": 2, "refund": 4}
    ) == Change("Brawl", "3", "2", -4)
    assert change_of(
        "sheet.change", {"category": "clan", "from_name": "Brujah", "name": "Gangrel", "cost": 0}
    ) == Change("clan", "Brujah", "Gangrel", 0)
    corrected = {"award": "the game on 3 May", "was": 6, "now": 8}
    assert change_of("xp.corrected", corrected) == Change("XP", "6", "8", None)
    # One that holds no before and after, or an older one missing a part, has none.
    assert change_of("xp.award", {"amount": 3}) is None
    assert change_of("sheet.purchase", {"name": "Brawl"}) is None
