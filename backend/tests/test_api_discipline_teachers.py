"""Out-of-clan disciplines and their teachers (#1713; MET: VtM core, pp. 112-113): who can
teach one, the teacher's Willpower, 1 for each power, and its return one at a time after
two games or a month, whichever is longer; and teaching staff record by hand."""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import play, teaching
from horatio.models import (
    Approval,
    AuditEvent,
    Character,
    CharacterTrait,
    DisciplinePurchase,
    GameAttendance,
    ScheduledGame,
    Teaching,
    TraitCategory,
    TraitDefinition,
    User,
)
from tests.api_helpers import Person, Troupe, new_character, sign_up
from tests.test_api_leaving import retire
from tests.test_api_npc_gifts import given
from tests.test_api_npc_moves import moved
from tests.test_api_play import send, tap
from tests.test_api_teachers import (
    added,
    award,
    member_character_of,
    owed,
    queue,
    take,
    willpower,
)

pytestmark = pytest.mark.usefixtures("without_bank")


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture
def other(client_for: Callable[[], TestClient]) -> Person:
    """A second player in the troupe, whose character teaches."""
    return sign_up(client_for, "teacherplayer")


def hold(session: Session, character_id: str, category: str, name: str, rating: int) -> None:
    """Put a trait on the sheet as it is, for what a test is not about."""
    definition = session.scalars(
        select(TraitDefinition)
        .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
        .where(TraitCategory.key == category, TraitDefinition.name == name)
    ).first()
    assert definition is not None, name
    session.add(
        CharacterTrait(
            character_id=uuid.UUID(character_id),
            trait_definition_id=definition.id,
            rating=rating,
        )
    )
    session.flush()


def member(troupe: Troupe, player: Person, name: str, clan: str, **disciplines: int) -> str:
    """A character of `clan`, accepted in the troupe with these discipline dots."""
    made = member_character_of(troupe, player, new_character(troupe, player, name, clan=clan))
    for discipline, rating in disciplines.items():
        hold(troupe.session, made, "disciplines", discipline, rating)
    return made


@pytest.fixture
def osric(troupe: Troupe, other: Person) -> str:
    """A Brujah, so with Potence in-clan, at 4."""
    return member(troupe, other, "Osric", "Brujah", Potence=4, Auspex=2)


@pytest.fixture
def tamsin(troupe: Troupe) -> str:
    """A Toreador with XP to spend: Potence is out of clan, Auspex in it."""
    made = member(troupe, troupe.player, "Tamsin", "Toreador")
    award(troupe, made, 100)
    return made


def options(
    person: Person, character_id: str, name: str, rating: int, category: str = "disciplines"
) -> Any:
    response = person.client.get(
        f"/characters/{character_id}/teachers",
        params={"category": category, "name": name, "rating": rating},
    )
    assert response.status_code == 200, response.text
    return response.json()


def learn(troupe: Troupe, student: str, rating: int, **more: Any) -> Any:
    return take(troupe.player, student, "disciplines", "Potence", rating, **more)


def confirm(person: Person, teacher: str) -> Any:
    [asked] = person.client.get(f"/characters/{teacher}/teaching").json()["asked"]
    return person.client.post(f"/teachings/{asked['id']}/confirm")


def decide(troupe: Troupe, how: str) -> Any:
    [waiting] = queue(troupe)
    return troupe.lead.client.post(f"/approvals/{waiting['id']}/{how}", json={})


def setting(troupe: Troupe, on: bool = True, games: int = 2, months: int = 1) -> Any:
    return troupe.storyteller.client.put(
        f"/troupes/{troupe.id}/discipline-teachers",
        json={"on": on, "games": games, "months": months},
    )


def came_to(troupe: Troupe, character_id: str, start: datetime) -> None:
    """The character checked in to a game that began at `start`."""
    session = troupe.session
    game = ScheduledGame(
        troupe_id=uuid.UUID(troupe.id), starts_at=start, ends_at=start + timedelta(hours=5)
    )
    session.add(game)
    session.flush()
    lead = session.scalars(select(User).where(User.email == troupe.lead.email)).one()
    session.add(
        GameAttendance(game_id=game.id, character_id=uuid.UUID(character_id), checked_in_by=lead.id)
    )
    session.flush()


# --- who can teach ----------------------------------------------------------------------


def test_an_out_of_clan_dot_needs_a_teacher_with_it_in_clan(
    troupe: Troupe, other: Person, osric: str, tamsin: str
) -> None:
    # Potence out of clan, and in-clan but too low; and a Caitiff, who cannot teach (p. 69).
    member(troupe, other, "Hollis", "Tremere", Potence=5)
    member(troupe, other, "Wynn", "Brujah", Potence=1)
    caitiff = member(troupe, other, "Nameless", "Caitiff", Potence=5)
    hold(troupe.session, caitiff, "extra_in_clan_disciplines", "Potence", 1)

    found = options(troupe.player, tamsin, "Potence", 3)

    assert [c["name"] for c in found["candidates"]] == ["Osric"]
    assert (found["willpower"], found["games"], found["months"]) == (3, 2, 1)
    assert (found["in_clan"], found["one_by_one"]) == (True, True)
    without = learn(troupe, tamsin, 1)
    assert without.status_code == 422
    assert "Potence needs a teacher here" in without.json()["detail"]
    refused = learn(troupe, tamsin, 1, teacher_id=caitiff)
    assert refused.status_code == 422
    assert "Nameless cannot teach Potence" in refused.json()["detail"]


def test_an_npc_not_on_the_whos_who_is_not_offered(
    troupe: Troupe, tamsin: str, session: Session
) -> None:
    made = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/npcs", json={"name": "The Quiet Prelate", "splat": "vampire"}
    )
    assert made.status_code == 201, made.text
    npc = made.json()["id"]
    hold(session, npc, "clan", "Brujah", 0)
    hold(session, npc, "disciplines", "Potence", 3)

    assert options(troupe.player, tamsin, "Potence", 1)["candidates"] == []
    refused = learn(troupe, tamsin, 1, teacher_id=npc)
    assert refused.status_code == 422

    session.get_one(Character, uuid.UUID(npc)).on_whos_who = True
    session.flush()
    assert [c["name"] for c in options(troupe.player, tamsin, "Potence", 1)["candidates"]] == [
        "The Quiet Prelate"
    ]


def test_in_clan_dots_need_no_teacher(troupe: Troupe, tamsin: str) -> None:
    assert options(troupe.player, tamsin, "Auspex", 1) is None

    assert take(troupe.player, tamsin, "disciplines", "Auspex", 1).status_code == 200

    [waiting] = queue(troupe)
    assert waiting["discipline"]["teaching"] is None
    assert decide(troupe, "approve").status_code == 200


def test_before_acceptance_no_teacher_is_needed(troupe: Troupe) -> None:
    draft = new_character(troupe, troupe.player, "Bettany", clan="Toreador")

    assert options(troupe.player, draft, "Potence", 1) is None
    assert take(troupe.player, draft, "disciplines", "Potence", 1).status_code == 200


@pytest.mark.parametrize(
    ("clan", "merit", "name", "rating", "powers"),
    [
        ("Giovanni", "Mook", "Celerity", 2, None),
        ("Followers of Set", "Setite Sorcery", "Thaumaturgy: Path of Corruption", 1, None),
        # Only the first two dots of Vicissitude (p. 61): the third is taught.
        ("Toreador: Volgirre", "Bloodline: Volgirre", "Vicissitude", 2, None),
        ("Toreador: Volgirre", "Bloodline: Volgirre", "Vicissitude", 3, 1),
    ],
)
def test_a_merit_or_bloodline_lets_it_be_learned_alone(
    troupe: Troupe, clan: str, merit: str, name: str, rating: int, powers: int | None
) -> None:
    made = member_character_of(
        troupe, troupe.player, new_character(troupe, troupe.player, "Bettany")
    )
    hold(troupe.session, made, "clan", clan, 0)
    hold(troupe.session, made, "merits", merit, 1)

    found = options(troupe.player, made, name, rating)

    assert (found and found["willpower"]) == powers


def test_an_elder_power_costs_one_willpower_from_one_who_knows_it(
    troupe: Troupe, osric: str, other: Person, tamsin: str, session: Session
) -> None:
    power = session.scalars(
        select(TraitDefinition.name)
        .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
        .where(
            TraitCategory.key == "elder_disciplines", TraitDefinition.name.startswith("Potence:")
        )
        .order_by(TraitDefinition.name)
    ).first()
    assert power is not None
    asked = options(troupe.player, tamsin, power, 1, "elder_disciplines")
    assert (asked["willpower"], asked["candidates"]) == (1, [])

    hold(session, osric, "elder_disciplines", power, 1)

    asked = options(troupe.player, tamsin, power, 1, "elder_disciplines")
    assert [c["name"] for c in asked["candidates"]] == ["Osric"]


def test_dots_accepted_and_given_up_since_are_not_taught_again(troupe: Troupe, osric: str) -> None:
    made = new_character(troupe, troupe.player, "Bettany", clan="Toreador")
    assert take(troupe.player, made, "disciplines", "Potence", 2).status_code == 200
    member_character_of(troupe, troupe.player, made)
    held = troupe.session.scalars(
        select(CharacterTrait)
        .join(TraitDefinition, CharacterTrait.trait_definition_id == TraitDefinition.id)
        .where(CharacterTrait.character_id == uuid.UUID(made), TraitDefinition.name == "Potence")
    ).one()
    held.rating = 0
    troupe.session.flush()

    assert options(troupe.player, made, "Potence", 2) is None
    assert options(troupe.player, made, "Potence", 3)["willpower"] == 1


# --- the Willpower --------------------------------------------------------------------------


def test_efficient_learners_teacher_spends_none(
    troupe: Troupe, osric: str, tamsin: str, session: Session
) -> None:
    hold(session, tamsin, "merits", "Efficient Learner", 2)
    assert options(troupe.player, tamsin, "Potence", 2)["willpower"] == 0

    taught = learn(troupe, tamsin, 2, teacher_id=osric)

    assert taught.status_code == 200, taught.text
    [waiting] = queue(troupe)
    assert waiting["discipline"]["teaching"]["status"] == "not_needed"
    assert decide(troupe, "approve").status_code == 200


def test_the_player_confirms_and_one_willpower_a_power_is_spent(
    troupe: Troupe, other: Person, osric: str, tamsin: str
) -> None:
    full = willpower(other, osric)["willpower"]["value"]
    taught = learn(troupe, tamsin, 3, teacher_id=osric)
    assert taught.status_code == 200, taught.text
    early = decide(troupe, "approve")
    assert early.status_code == 409
    assert "Osric's player has not yet confirmed" in early.json()["detail"]
    assert willpower(other, osric)["willpower"]["value"] == full

    confirmed = confirm(other, osric)

    assert confirmed.status_code == 200, confirmed.text
    [out] = confirmed.json()["out"]
    assert (out["what"], out["out"], out["spent"]) == ("Potence 3 to Tamsin", 3, 3)
    assert out["back"].startswith("the next back after 2 more games, and not before ")
    assert out["back"].endswith(", then one at a time")
    assert willpower(other, osric)["willpower"]["value"] == full - 3
    assert decide(troupe, "approve").status_code == 200
    # The student's downtime action for each power is owed once, as before.
    assert owed(troupe.session, tamsin) == ["Learning Potence 3"]


def test_a_teacher_without_the_willpower_cannot_confirm(
    troupe: Troupe, other: Person, osric: str, tamsin: str
) -> None:
    full = willpower(other, osric)["willpower"]["value"]
    send(other, osric, tap("willpower", 1 - full))
    learn(troupe, tamsin, 2, teacher_id=osric)

    refused = confirm(other, osric)

    assert refused.status_code == 409
    assert "Osric has 1 Willpower now" in refused.json()["detail"]


@pytest.mark.parametrize("how", ["decline", "withdraw"])
def test_a_purchase_not_made_gives_it_back(
    troupe: Troupe, other: Person, osric: str, tamsin: str, how: str
) -> None:
    full = willpower(other, osric)["willpower"]["value"]
    learn(troupe, tamsin, 2, teacher_id=osric)
    assert confirm(other, osric).status_code == 200
    [waiting] = queue(troupe)

    if how == "decline":
        assert decide(troupe, "decline").status_code == 200
    else:
        withdrawn = troupe.player.client.delete(f"/characters/{tamsin}/disciplines/{waiting['id']}")
        assert withdrawn.status_code == 204, withdrawn.text

    assert other.client.get(f"/characters/{osric}/teaching").json()["out"] == []
    assert willpower(other, osric)["willpower"]["value"] == full


def test_a_teacher_named_in_words_spends_none(troupe: Troupe, tamsin: str) -> None:
    assert learn(troupe, tamsin, 1, teacher="Old Mother Grey").status_code == 200
    [waiting] = queue(troupe)
    assert waiting["discipline"]["teacher"] == "Old Mother Grey"
    assert waiting["discipline"]["teaching"]["status"] == "not_needed"
    assert decide(troupe, "approve").status_code == 200


def test_a_purchase_waiting_from_before_is_approved_as_it_was(
    troupe: Troupe, tamsin: str, session: Session
) -> None:
    """One made with no teaching kept: the teacher's name only."""
    assert setting(troupe, on=False).status_code == 200
    assert learn(troupe, tamsin, 1, teacher="Osric").status_code == 200
    assert setting(troupe).status_code == 200

    assert session.scalars(select(Teaching)).all() == []
    [bought] = session.scalars(select(DisciplinePurchase))
    assert bought.teacher == "Osric"
    assert decide(troupe, "approve").status_code == 200


# --- its return -------------------------------------------------------------------------------


def spent_three(troupe: Troupe, osric: str, tamsin: str, at: datetime) -> Character:
    """Osric spent 3 at `at`, teaching Tamsin three powers at once."""
    session = troupe.session
    potence = session.scalars(select(TraitDefinition).where(TraitDefinition.name == "Potence"))
    session.add(
        Teaching(
            character_id=uuid.UUID(tamsin),
            troupe_id=uuid.UUID(troupe.id),
            trait_definition_id=potence.first().id,  # type: ignore[union-attr]
            rating=4,
            teacher_id=uuid.UUID(osric),
            teacher_name="Osric",
            willpower=3,
            games=2,
            months=1,
            one_by_one=True,
            status="spent",
            spent_at=at,
        )
    )
    session.flush()
    return session.get_one(Character, uuid.UUID(osric))


def out_at(troupe: Troupe, teacher: Character, at: datetime) -> int:
    lent = teaching.lending(troupe.session, teacher)
    return sum(o.willpower for o in teaching.schedule(troupe.session, teacher, lent, at))


def day(month: int, day_of_month: int) -> datetime:
    return datetime(2026, month, day_of_month, 19, tzinfo=UTC)


def test_the_books_example_one_back_every_two_games(
    troupe: Troupe, osric: str, tamsin: str
) -> None:
    """Three powers at once (p. 112), with a game a month: two games take longer."""
    teacher = spent_three(troupe, osric, tamsin, day(1, 1))
    for month in range(1, 7):
        came_to(troupe, osric, day(month, 15))

    out = [out_at(troupe, teacher, day(m, 17)) for m in range(1, 7)]

    assert out == [3, 2, 2, 1, 1, 0]


def test_the_month_outlasts_two_games(troupe: Troupe, osric: str, tamsin: str) -> None:
    """With a game a week, each waits for its month, and the next starts from there."""
    teacher = spent_three(troupe, osric, tamsin, day(1, 1))
    for week in range(14):
        came_to(troupe, osric, day(1, 5) + timedelta(weeks=week))

    dates = [day(1, 31), day(2, 1), day(2, 28), day(3, 1), day(3, 31), day(4, 1)]

    assert [out_at(troupe, teacher, at) for at in dates] == [3, 2, 2, 1, 1, 0]


def test_a_later_teaching_waits_behind_an_earlier_one(
    troupe: Troupe, osric: str, tamsin: str
) -> None:
    teacher = spent_three(troupe, osric, tamsin, day(1, 1))
    spent_three(troupe, osric, tamsin, day(1, 2))

    lent = teaching.lending(troupe.session, teacher)
    first, second = teaching.schedule(troupe.session, teacher, lent, day(1, 20))

    assert (first.willpower, first.next.games_left, str(first.next.not_before)) == (
        3,
        2,
        "2026-02-01",
    )
    assert (second.willpower, second.next.behind) == (3, True)


def test_a_new_game_starts_lower_until_it_is_back(troupe: Troupe, osric: str, tamsin: str) -> None:
    now = datetime.now(UTC)
    teacher = spent_three(troupe, osric, tamsin, now - timedelta(days=40))
    full = play.limits(troupe.session, teacher).willpower
    assert play.limits(troupe.session, teacher).starting_willpower() == full - 3

    came_to(troupe, osric, now - timedelta(days=35))
    came_to(troupe, osric, now - timedelta(days=30))

    assert play.limits(troupe.session, teacher).starting_willpower() == full - 2


def test_an_npcs_comes_back_with_its_troupes_games(
    troupe: Troupe, osric: str, tamsin: str, session: Session
) -> None:
    teacher = spent_three(troupe, osric, tamsin, day(1, 1))
    teacher.kind, teacher.owner_troupe_id = "npc", uuid.UUID(troupe.id)
    teacher.home_troupe_id = None
    teacher.npc_kind, teacher.npc_form = "vampire", "sheeted"
    session.flush()
    for month in (1, 2):
        # Someone else's check-in: the NPC never has one.
        came_to(troupe, tamsin, day(month, 15))

    assert out_at(troupe, teacher, day(2, 17)) == 2


# --- what must not break ------------------------------------------------------------------------


def test_a_teacher_who_retires_or_leaves_the_troupe(
    troupe: Troupe, other: Person, osric: str, tamsin: str, session: Session
) -> None:
    learn(troupe, tamsin, 1, teacher_id=osric)
    teacher = session.get_one(Character, uuid.UUID(osric))
    teacher.status = "retired"
    session.flush()

    assert confirm(other, osric).status_code == 409
    assert not any(
        i["kind"] == "teaching" for i in other.client.get("/notifications").json()["items"]
    )
    approving = decide(troupe, "approve")
    assert approving.status_code == 409
    assert "Osric has retired" in approving.json()["detail"]

    # One in no troupe now can still say yes, and what it spent still counts down.
    teacher.status = "active"
    teacher.home_troupe_id = None
    session.flush()
    assert confirm(other, osric).status_code == 200
    found = other.client.get(f"/characters/{osric}/teaching").json()
    assert found["out"][0]["out"] == 1
    assert decide(troupe, "approve").status_code == 200


def test_a_teacher_deleted_while_asked_spends_nothing(
    troupe: Troupe, osric: str, tamsin: str, session: Session
) -> None:
    learn(troupe, tamsin, 1, teacher_id=osric)
    [asked] = session.scalars(select(Teaching))
    asked.teacher_id = None
    session.flush()

    assert decide(troupe, "approve").status_code == 200


def test_a_teacher_moved_to_the_troupe_as_an_npc_and_given_back_keeps_its_count(
    troupe: Troupe, other: Person, osric: str, tamsin: str
) -> None:
    now = datetime.now(UTC)
    teacher = spent_three(troupe, osric, tamsin, now - timedelta(days=100))
    # Games it missed as a PC count no more once it is an NPC, and the one it attended does.
    came_to(troupe, tamsin, now - timedelta(days=90))
    came_to(troupe, tamsin, now - timedelta(days=80))
    came_to(troupe, osric, now - timedelta(days=70))
    assert out_at(troupe, teacher, now) == 3

    moved(troupe, osric)

    assert teacher.kind == "npc"
    assert out_at(troupe, teacher, datetime.now(UTC)) == 3
    # The troupe's next game, held without a check-in for it, is its second.
    came_to(troupe, tamsin, now + timedelta(days=1))
    assert out_at(troupe, teacher, now + timedelta(days=2)) == 2
    # Its old player sees none of it; staff do, and can end it.
    assert other.client.get(f"/characters/{osric}/teaching").status_code == 404
    found = troupe.lead.client.get(f"/characters/{osric}/teaching").json()
    assert (found["out"][0]["out"], found["can_manage"]) == (3, True)

    given(troupe.lead, osric, other)
    assert teacher.kind == "pc"
    assert out_at(troupe, teacher, datetime.now(UTC)) == 3


def test_a_teacher_asked_and_then_moved_to_the_troupe_spends_it_on_approval(
    troupe: Troupe, other: Person, osric: str, tamsin: str
) -> None:
    learn(troupe, tamsin, 2, teacher_id=osric)

    moved(troupe, osric)

    bell = other.client.get("/notifications").json()["items"]
    assert not any(i["kind"] == "teaching" for i in bell)
    assert decide(troupe, "approve").status_code == 200
    found = troupe.lead.client.get(f"/characters/{osric}/teaching").json()
    assert (found["asked"], found["out"][0]["out"]) == ([], 2)


def test_a_student_moved_to_the_troupe_gives_the_teacher_its_willpower_back(
    troupe: Troupe, other: Person, osric: str, tamsin: str
) -> None:
    full = willpower(other, osric)["willpower"]["value"]
    learn(troupe, tamsin, 2, teacher_id=osric)
    assert confirm(other, osric).status_code == 200

    moved(troupe, tamsin)

    assert other.client.get(f"/characters/{osric}/teaching").json()["out"] == []
    assert willpower(other, osric)["willpower"]["value"] == full


def test_a_teacher_retired_with_willpower_out_keeps_its_wait(
    troupe: Troupe, other: Person, osric: str, tamsin: str
) -> None:
    now = datetime.now(UTC)
    teacher = spent_three(troupe, osric, tamsin, now - timedelta(days=40))
    retire(other, osric, reason="off_field", listed=False)

    assert other.client.get(f"/characters/{osric}/teaching").json()["out"][0]["out"] == 3
    assert by_hand(troupe.lead, osric, student_id=tamsin).status_code == 409

    # Moved to the troupe, it is active again, and what is out still is.
    moved(troupe, osric)
    assert teacher.status == "active"
    assert out_at(troupe, teacher, datetime.now(UTC)) == 3


# --- the troupe's setting and rules --------------------------------------------------------------


def test_a_troupe_changes_the_wait_or_switches_it_off(
    troupe: Troupe, osric: str, tamsin: str
) -> None:
    rules = f"/troupes/{troupe.id}/house-rules"
    assert troupe.player.client.get(rules).json()["teachers"] == []
    refused = troupe.narrator.client.put(
        f"/troupes/{troupe.id}/discipline-teachers", json={"on": False, "games": 2, "months": 1}
    )
    assert refused.status_code == 403
    # Nor switched off so: staff still record teaching by hand, with the same wait.
    for on in (True, False):
        assert setting(troupe, on=on, games=0, months=0).status_code == 422

    changed = setting(troupe, games=3, months=0)

    assert changed.status_code == 200, changed.text
    assert changed.json()["discipline_teacher_games"] == 3
    found = options(troupe.player, tamsin, "Potence", 1)
    assert (found["games"], found["months"]) == (3, 0)
    [text] = troupe.player.client.get(rules).json()["teachers"]
    assert "one at a time, each after 3 games" in text

    assert setting(troupe, on=False).status_code == 200
    assert options(troupe.player, tamsin, "Potence", 1) is None
    assert learn(troupe, tamsin, 1).status_code == 200


def test_a_troupes_own_rule_takes_the_place_of_the_books(
    troupe: Troupe, other: Person, osric: str, tamsin: str, session: Session
) -> None:
    added(troupe, {"category": "disciplines", "willpower": 1, "games": 1, "months": 2})

    found = options(troupe.player, tamsin, "Potence", 3)
    assert (found["willpower"], found["games"], found["months"]) == (1, 1, 2)
    # As it always did, it asks one for an in-clan dot too.
    assert options(troupe.player, tamsin, "Auspex", 1)["willpower"] == 1
    assert learn(troupe, tamsin, 3, teacher_id=osric).status_code == 200
    [asked] = session.scalars(select(Teaching))
    assert (asked.willpower, asked.one_by_one, asked.months) == (1, False, 2)


# --- by hand --------------------------------------------------------------------------------


def by_hand(person: Person, teacher: str, **more: Any) -> Any:
    body = {"category": "disciplines", "name": "Potence", "rating": 2, "willpower": 2, **more}
    return person.client.post(f"/characters/{teacher}/teaching", json=body)


def test_staff_record_teaching_and_end_it_early(
    troupe: Troupe, other: Person, osric: str, tamsin: str, session: Session
) -> None:
    full = willpower(other, osric)["willpower"]["value"]
    chosen = troupe.assistant.client.get(f"/characters/{osric}/teaching/choices").json()
    assert ("Potence", 4) in [(t["name"], t["rating"]) for t in chosen["traits"]]
    assert [s["name"] for s in chosen["students"]] == ["Tamsin"]

    recorded = by_hand(troupe.assistant, osric, student_id=tamsin)

    assert recorded.status_code == 200, recorded.text
    assert recorded.json()["can_manage"] is True
    [out] = recorded.json()["out"]
    assert (out["what"], out["out"]) == ("Potence 2 to Tamsin", 2)
    assert willpower(other, osric)["willpower"]["value"] == full - 2
    mine = other.client.get(f"/characters/{osric}/teaching").json()
    assert (len(mine["out"]), mine["can_manage"]) == (1, False)

    end = f"/characters/{osric}/teaching/{out['id']}/end"
    ended = troupe.assistant.client.post(end)

    assert ended.status_code == 200, ended.text
    assert ended.json()["out"] == []
    assert willpower(other, osric)["willpower"]["value"] == full
    assert troupe.assistant.client.post(end).status_code == 409
    logged = [
        e.action
        for e in session.scalars(
            select(AuditEvent).where(AuditEvent.character_id == uuid.UUID(osric))
        )
        if e.action.startswith("sheet.teaching")
    ]
    assert sorted(logged) == ["sheet.teaching_ended", "sheet.teaching_recorded"]
    assert troupe.lead.client.get(f"/characters/{osric}/log").status_code == 200


def test_ending_early_gives_back_what_an_earlier_game_spent(
    troupe: Troupe, osric: str, tamsin: str
) -> None:
    teacher = spent_three(troupe, osric, tamsin, datetime.now(UTC) - timedelta(days=3))
    full = play.limits(troupe.session, teacher).willpower
    [lent] = teaching.lending(troupe.session, teacher)

    ended = troupe.lead.client.post(f"/characters/{osric}/teaching/{lent.id}/end")

    assert ended.status_code == 200, ended.text
    assert play.limits(troupe.session, teacher).starting_willpower() == full


def test_by_hand_the_student_can_be_named(troupe: Troupe, osric: str) -> None:
    recorded = by_hand(troupe.storyteller, osric, student_name="Ilse of the River")
    assert recorded.json()["out"][0]["what"] == "Potence 2 to Ilse of the River"

    for wrong in ({}, {"student_id": str(uuid.uuid4())}, {"student_name": "Ilse", "rating": 5}):
        assert by_hand(troupe.storyteller, osric, **wrong).status_code == 422


def test_only_its_own_troupes_running_staff_record_it(
    troupe: Troupe, other: Person, osric: str, tamsin: str
) -> None:
    for person, refused in ((other, 403), (troupe.player, 404), (troupe.narrator, 404)):
        assert by_hand(person, osric, student_id=tamsin).status_code == refused
        assert person.client.get(f"/characters/{osric}/teaching/choices").status_code == refused


def test_teaching_shows_nothing_more_to_the_student(
    troupe: Troupe, osric: str, tamsin: str, session: Session
) -> None:
    learn(troupe, tamsin, 1, teacher_id=osric)

    assert troupe.player.client.get(f"/characters/{osric}/teaching").status_code == 404
    own = troupe.player.client.get(f"/characters/{tamsin}/teaching").json()
    assert (own["asked"], own["out"]) == ([], [])
    [approval] = session.scalars(select(Approval).where(Approval.kind == "discipline"))
    assert approval.status == "pending"
