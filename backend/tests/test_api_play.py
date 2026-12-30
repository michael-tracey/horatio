"""The Play View: blood, Willpower, health and limited uses spent tap by tap at a
game, in the order the taps happened, and reset for the next game (issue #71)."""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import play
from horatio.rules.files import DATA_DIR, load_rule_set
from tests.api_helpers import Person, Troupe, new_character
from tests.test_api_sect_status import choose
from tests.test_api_sheets import buy, make_home_troupe_member

T0 = datetime(2026, 10, 17, 20, 0, tzinfo=UTC)


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture
def agnes(troupe: Troupe, session: Session) -> str:
    """A character at home in the troupe, with Herd 2."""
    character_id = new_character(troupe, troupe.player)
    assert buy(troupe.player, character_id, "backgrounds", "Herd", 2).status_code == 200
    make_home_troupe_member(session, troupe, character_id)
    return character_id


def view(person: Person, character_id: str) -> dict[str, Any]:
    response = person.client.get(f"/characters/{character_id}/play")
    assert response.status_code == 200, response.text
    return response.json()


def tap(tracker: str = "blood", amount: int = -1, *, at: int = 0, **extra: Any) -> dict[str, Any]:
    """A change made `at` minutes into the game."""
    return {
        "id": str(uuid.uuid4()),
        "happened_at": (T0 + timedelta(minutes=at)).isoformat(),
        "kind": "change",
        "tracker": tracker,
        "amount": amount,
        **extra,
    }


def send(person: Person, character_id: str, *taps: dict[str, Any]) -> dict[str, Any]:
    response = person.client.post(f"/characters/{character_id}/play/taps", json={"taps": taps})
    assert response.status_code == 200, response.text
    return response.json()


def texts(state: dict[str, Any]) -> list[str]:
    return [e["text"] for e in state["log"]]


def test_a_new_game_starts_where_the_sheet_does(troupe: Troupe, agnes: str) -> None:
    state = view(troupe.player, agnes)

    # No Generation dots count as Generation 1: 10 blood, 1 a turn.
    assert state["blood"] == {"value": 10, "most": 10, "start": 10}
    assert state["blood_per_turn"] == 1
    assert (state["generation"], state["generation_number"]) == (0, None)
    # Herd 2: feeding at a game takes 5 minutes for 2 blood.
    assert state["herd"] == 2
    assert state["willpower"] == {"value": 6, "most": 6, "start": 6}
    assert [(h["name"], h["boxes"]) for h in state["health"]["levels"]] == [
        ("Healthy", 3),
        ("Injured", 3),
        ("Incapacitated", 3),
    ]
    assert state["health"]["marks"] == []
    assert state["morality"] == {"name": "Humanity", "value": 5, "rating": 5}
    assert state["beast"] == {"value": 0, "most": 5, "start": 0}
    # No derangement on the sheet, so the Play View leaves them out.
    assert state["derangements"] == {
        "value": 0,
        "most": 3,
        "start": 0,
        "least": 0,
        "flaws": [],
        "weakness": [],
        "temporary": [],
    }
    assert [(e["name"], e["uses"], e["left"]) for e in state["expendables"]] == [("Herd", 2, 2)]
    assert state["game"] is None
    assert state["log"] == []
    # The sheet and pools come from /play/reference, loaded once.
    assert "pools" not in state


def test_each_tap_is_logged_with_its_time_and_who_made_it(troupe: Troupe, agnes: str) -> None:
    send(troupe.player, agnes, tap("blood", -1, at=1))
    state = send(troupe.storyteller, agnes, tap("willpower", -1, at=2, note="resisted Dominate"))

    assert state["blood"]["value"] == 9
    assert state["willpower"]["value"] == 5
    assert state["game"]["number"] == 1
    newest, oldest = state["log"]
    assert oldest["text"] == "Blood 10 → 9"
    assert oldest["actor_name"] == "player"
    assert not oldest["by_staff"]
    assert oldest["happened_at"] == (T0 + timedelta(minutes=1)).isoformat().replace("+00:00", "Z")
    assert newest["text"] == "Willpower 6 → 5"
    assert newest["note"] == "resisted Dominate"
    assert newest["by_staff"]


def test_taps_sent_late_take_their_place_by_when_they_happened(troupe: Troupe, agnes: str) -> None:
    # The storyteller's screen restores a point of Willpower at minute 5, while the
    # player's phone, offline, spent one at minute 3; its tap arrives afterwards.
    first = send(troupe.storyteller, agnes, tap("willpower", 1, at=5))
    assert first["willpower"]["value"] == 6  # already full, so nothing to restore yet

    state = send(troupe.player, agnes, tap("willpower", -1, at=3))

    assert texts(state) == ["Willpower 5 → 6", "Willpower 6 → 5"]
    assert state["willpower"]["value"] == 6


def test_a_tap_sent_twice_is_recorded_once(troupe: Troupe, agnes: str, session: Session) -> None:
    spent = tap("blood", -2)
    send(troupe.player, agnes, spent)
    state = send(troupe.player, agnes, spent, tap("blood", -1, at=1))

    assert texts(state) == ["Blood 8 → 7", "Blood 10 → 8"]

    other = new_character(troupe, troupe.player, "Mara")
    response = troupe.player.client.post(f"/characters/{other}/play/taps", json={"taps": [spent]})
    assert response.status_code == 409


def test_undo_the_latest_tap(troupe: Troupe, agnes: str) -> None:
    spent = tap("blood", -1, at=1)
    send(troupe.player, agnes, tap("blood", -1), spent)
    undo = {
        "id": str(uuid.uuid4()),
        "happened_at": (T0 + timedelta(minutes=2)).isoformat(),
        "kind": "undo",
        "undoes": spent["id"],
    }
    state = send(troupe.player, agnes, undo)

    assert state["blood"]["value"] == 9
    assert texts(state) == ["Undid: Blood 9 → 8", "Blood 9 → 8", "Blood 10 → 9"]
    assert [e["undone"] for e in state["log"]] == [False, True, False]
    assert state["log"][0]["undoes"] == spent["id"]

    # Undoing it again changes nothing.
    again = send(troupe.player, agnes, {**undo, "id": str(uuid.uuid4())})
    assert len(again["log"]) == 3
    assert again["blood"]["value"] == 9


def test_a_tap_undone_before_it_was_sent_says_what_it_changed(troupe: Troupe, agnes: str) -> None:
    # Spent and undone on the phone before either reached the server: they arrive
    # together, and the log still reads as it did on the phone (issue #808).
    send(troupe.player, agnes, tap("blood", -2))
    spent = tap("blood", -1, at=1)
    undo = {
        "id": str(uuid.uuid4()),
        "happened_at": (T0 + timedelta(minutes=2)).isoformat(),
        "kind": "undo",
        "undoes": spent["id"],
    }
    state = send(troupe.player, agnes, spent, undo)

    assert state["blood"]["value"] == 8
    assert texts(state) == ["Undid: Blood 8 → 7", "Blood 8 → 7", "Blood 10 → 8"]
    assert [e["undone"] for e in state["log"]] == [False, True, False]

    # A tap sent late that happened before it doesn't change what the undone one said it did.
    state = send(troupe.player, agnes, tap("blood", -1, at=0))
    assert texts(state)[:2] == ["Undid: Blood 8 → 7", "Blood 8 → 7"]


def test_health_marks_normal_and_aggravated_damage(troupe: Troupe, agnes: str) -> None:
    state = send(
        troupe.player,
        agnes,
        tap("health", 2, damage="normal"),
        tap("health", 1, at=1, damage="aggravated"),
        tap("health", -1, at=2, damage="normal"),
    )
    assert state["health"]["marks"] == ["normal", "aggravated"]
    assert state["log"][0]["text"] == "Health: healed 1 normal (3 → 2 marked)"

    # No more boxes than the sheet has.
    state = send(troupe.player, agnes, tap("health", 20, at=3, damage="aggravated"))
    assert len(state["health"]["marks"]) == 9

    response = troupe.player.client.post(
        f"/characters/{agnes}/play/taps", json={"taps": [tap("health", 1)]}
    )
    assert response.status_code == 422  # normal or aggravated?


def test_limited_uses_with_quick_notes(troupe: Troupe, agnes: str) -> None:
    herd = play.trait_key("backgrounds", "Herd", "")
    state = send(
        troupe.player,
        agnes,
        tap(herd, -1, note="fed at the club"),
        {
            "id": str(uuid.uuid4()),
            "happened_at": (T0 + timedelta(minutes=1)).isoformat(),
            "kind": "note",
            "note": "the Prince's itinerary is in the safe",
        },
    )

    assert state["expendables"][0]["left"] == 1
    assert [(e["text"], e["note"]) for e in state["log"]] == [
        ("Note", "the Prince's itinerary is in the safe"),
        ("Herd 2 → 1", "fed at the club"),
    ]
    assert state["game"]["notes"] == 2


def test_custom_counters_reset_with_the_rest(troupe: Troupe, agnes: str) -> None:
    response = troupe.player.client.post(
        f"/characters/{agnes}/play/counters", json={"name": "Fetish charges", "uses": 3}
    )
    assert response.status_code == 200, response.text
    counter = next(e for e in response.json()["expendables"] if e["name"] == "Fetish charges")
    assert (counter["group"], counter["uses"], counter["left"]) == ("Counters", 3, 3)

    state = send(troupe.player, agnes, tap(counter["key"], -2))
    assert texts(state) == ["Fetish charges 3 → 1"]
    reset = troupe.player.client.post(f"/characters/{agnes}/play/reset", json={})
    fresh = next(e for e in reset.json()["expendables"] if e["name"] == "Fetish charges")
    assert fresh["left"] == 3

    # Staff can remove it; the old game's log still names it.
    removed = troupe.storyteller.client.delete(
        f"/characters/{agnes}/play/counters/{counter['counter_id']}"
    )
    assert removed.status_code == 200, removed.text
    assert [e["name"] for e in removed.json()["expendables"]] == ["Herd"]
    past = troupe.player.client.get(f"/characters/{agnes}/play/games").json()
    log = troupe.player.client.get(f"/characters/{agnes}/play/games/{past[0]['id']}").json()
    assert texts(log) == ["Fetish charges 3 → 1"]


def test_reset_keeps_the_game_and_starts_the_next(troupe: Troupe, agnes: str) -> None:
    played = send(
        troupe.player,
        agnes,
        tap("blood", -4),
        tap("willpower", -2, at=1),
        tap("health", 3, at=2, damage="normal"),
        tap("beast", 2, at=3),
        tap("morality", -1, at=4),
    )
    game_one = played["game"]["id"]

    state = troupe.player.client.post(
        f"/characters/{agnes}/play/reset", json={"game_id": game_one}
    ).json()

    assert state["game"]["number"] == 2
    assert state["log"] == []
    assert state["blood"]["value"] == 10
    assert state["willpower"]["value"] == 6
    assert state["health"]["marks"] == []
    assert state["beast"]["value"] == 0
    assert state["morality"]["value"] == 5
    past = troupe.player.client.get(f"/characters/{agnes}/play/games").json()
    assert [(g["number"], g["taps"], g["ended_by"]) for g in past] == [(1, 5, "player")]
    assert past[0]["ended_at"] is not None

    # A second device resetting the same game does not end the new one.
    send(troupe.player, agnes, tap("blood", -1, at=10))
    again = troupe.storyteller.client.post(
        f"/characters/{agnes}/play/reset", json={"game_id": game_one}
    ).json()
    assert again["game"]["number"] == 2
    assert again["blood"]["value"] == 9


def test_a_tap_made_before_the_reset_lands_in_its_own_game(troupe: Troupe, agnes: str) -> None:
    game_one = send(troupe.player, agnes, tap("blood", -1))["game"]["id"]
    troupe.storyteller.client.post(f"/characters/{agnes}/play/reset", json={})

    # The phone was offline at the end of the game; its last tap arrives now.
    state = send(troupe.player, agnes, tap("blood", -1, at=50, game_id=game_one))

    assert state["blood"]["value"] == 10
    log = troupe.player.client.get(f"/characters/{agnes}/play/games/{game_one}").json()
    assert texts(log) == ["Blood 9 → 8", "Blood 10 → 9"]


def test_resetting_a_game_with_no_taps_changes_nothing(troupe: Troupe, agnes: str) -> None:
    state = troupe.player.client.post(f"/characters/{agnes}/play/reset", json={}).json()

    assert state["game"] is None
    assert troupe.player.client.get(f"/characters/{agnes}/play/games").json() == []


def test_a_troupe_house_rule_sets_the_starting_blood(troupe: Troupe, agnes: str) -> None:
    assert (
        troupe.assistant.client.put(
            f"/troupes/{troupe.id}/starting-blood", json={"blood": 5}
        ).status_code
        == 403
    )
    response = troupe.storyteller.client.put(
        f"/troupes/{troupe.id}/starting-blood", json={"blood": 5}
    )
    assert response.status_code == 200, response.text
    assert response.json()["starting_blood"] == 5

    state = view(troupe.player, agnes)
    assert state["blood"] == {"value": 5, "most": 10, "start": 5}
    send(troupe.player, agnes, tap("blood", 3))  # fed
    state = troupe.player.client.post(f"/characters/{agnes}/play/reset", json={}).json()
    assert state["blood"]["value"] == 5

    # Never more than the generation's most; and back to full.
    troupe.storyteller.client.put(f"/troupes/{troupe.id}/starting-blood", json={"blood": 20})
    assert view(troupe.player, agnes)["blood"]["value"] == 10
    troupe.storyteller.client.put(f"/troupes/{troupe.id}/starting-blood", json={"blood": None})
    assert troupe.lead.client.get(f"/troupes/{troupe.id}").json()["starting_blood"] is None


def test_who_can_use_the_play_view(troupe: Troupe, agnes: str) -> None:
    for person in (troupe.storyteller, troupe.assistant, troupe.lead, troupe.custodian):
        assert person.client.get(f"/characters/{agnes}/play").status_code == 200
    for person in (troupe.narrator, troupe.stranger):
        assert person.client.get(f"/characters/{agnes}/play").status_code == 404
        response = person.client.post(f"/characters/{agnes}/play/taps", json={"taps": [tap()]})
        assert response.status_code == 404
        assert person.client.post(f"/characters/{agnes}/play/reset", json={}).status_code == 404


def test_staff_reset_the_whole_troupe_and_read_each_log(
    troupe: Troupe, agnes: str, session: Session
) -> None:
    mara = new_character(troupe, troupe.player, "Mara")
    make_home_troupe_member(session, troupe, mara)
    idle = new_character(troupe, troupe.player, "Idle")
    make_home_troupe_member(session, troupe, idle)
    send(troupe.player, agnes, tap("blood", -3))
    send(troupe.player, mara, tap("willpower", -1))

    overview = troupe.assistant.client.get(f"/troupes/{troupe.id}/play").json()
    by_name = {e["character_name"]: e for e in overview}
    assert by_name["Agnes"]["blood"]["value"] == 7
    assert by_name["Agnes"]["taps"] == 1
    assert by_name["Idle"]["game_number"] is None

    for person in (troupe.player, troupe.narrator):
        assert person.client.post(f"/troupes/{troupe.id}/play/reset").status_code == 403
    response = troupe.assistant.client.post(f"/troupes/{troupe.id}/play/reset")
    assert response.status_code == 200, response.text
    assert response.json() == {"reset": 2}

    assert view(troupe.player, agnes)["blood"]["value"] == 10
    past = troupe.storyteller.client.get(f"/characters/{mara}/play/games").json()
    log = troupe.storyteller.client.get(f"/characters/{mara}/play/games/{past[0]['id']}").json()
    assert texts(log) == ["Willpower 6 → 5"]
    events = troupe.lead.client.get(f"/troupes/{troupe.id}/log").json()
    assert any("reset 2 characters for the next game" in e["message"] for e in events)


def test_uses_a_game_come_from_the_rules() -> None:
    rules = load_rule_set(DATA_DIR / "bns_met_vampire.toml")

    def uses(category: str, name: str) -> Any:
        return rules.trait_properties(category, name).get("uses_per_game")

    for background in ("Herd", "Influences: The Elite", "Influences: The Underworld", "Allies"):
        assert uses("backgrounds", background) == "rating"
    assert uses("merits", "Regal Bearing") == 1
    assert uses("backgrounds", "Haven") is None
    spec = uses("merits", "Whispers from Beyond")
    assert play.uses_per_game(spec, 1, {("skills", "Occult"): 3}) == 3
    assert play.uses_per_game("rating", 4, {}) == 4
    assert play.uses_per_game(2, None, {}) == 2


def test_npcs_are_at_game_and_reset_with_everyone(troupe: Troupe, agnes: str) -> None:
    """People → At game lists the troupe's NPCs, and Reset everyone resets them (#91)."""
    made = troupe.storyteller.client.post(f"/troupes/{troupe.id}/npcs", json={"name": "Lucien"})
    lucien = made.json()["id"]
    send(troupe.storyteller, lucien, tap("willpower", -1))
    send(troupe.player, agnes, tap("blood", -1))

    overview = troupe.lead.client.get(f"/troupes/{troupe.id}/play").json()
    by_name = {e["character_name"]: e for e in overview}
    assert (by_name["Lucien"]["kind"], by_name["Lucien"]["player_name"]) == ("npc", "NPC")
    assert by_name["Lucien"]["taps"] == 1

    reset = troupe.lead.client.post(f"/troupes/{troupe.id}/play/reset")
    assert reset.json() == {"reset": 2}
    assert view(troupe.storyteller, lucien)["game"]["number"] == 2


def test_feeding_at_a_game_is_a_blood_tap_with_a_note(troupe: Troupe, agnes: str) -> None:
    """Feed on the Play View (#153) records its blood as an ordinary tap, capped at
    the most; a character without Herd has a Herd of 0."""
    send(troupe.player, agnes, tap("blood", -3, at=1))
    state = send(troupe.storyteller, agnes, tap("blood", 2, at=20, note="Fed (Herd 2)"))
    assert state["blood"]["value"] == 9
    assert state["log"][0]["text"] == "Blood 7 → 9"
    assert state["log"][0]["note"] == "Fed (Herd 2)"
    state = send(troupe.player, agnes, tap("blood", 2, at=30, note="Fed (Herd 2)"))
    assert state["log"][0]["text"] == "Blood 9 → 10"

    no_herd = new_character(troupe, troupe.player, "Mara")
    assert view(troupe.player, no_herd)["herd"] == 0


def reset(person: Person, character_id: str) -> dict[str, Any]:
    response = person.client.post(f"/characters/{character_id}/play/reset", json={})
    assert response.status_code == 200, response.text
    return response.json()


def test_derangement_traits_stay_through_a_reset(troupe: Troupe, agnes: str) -> None:
    """Derangement traits (MET: VtM core, p. 267) carry from game to game (#161):
    marked for a resisted trigger, at most 3, and cleared by a severe response."""
    flaw = buy(troupe.player, agnes, "flaws", "Derangement", 2, detail="Phobia: water")
    assert flaw.status_code == 200, flaw.text
    # Asked of staff once accepted (horatio.merit_requests), and approved.
    for request in troupe.lead.client.get(f"/troupes/{troupe.id}/approvals").json():
        troupe.lead.client.post(f"/approvals/{request['id']}/approve", json={})
    assert view(troupe.player, agnes)["derangements"]["flaws"] == ["Phobia: water"]

    send(troupe.player, agnes, tap("derangements", 1, at=1), tap("blood", -2, at=2))
    state = send(troupe.storyteller, agnes, tap("derangements", 1, at=3, note="resisted"))
    assert state["derangements"]["value"] == 2
    assert texts(state)[0] == "Derangement traits 1 → 2"

    state = reset(troupe.player, agnes)
    assert state["game"]["number"] == 2
    assert state["blood"]["value"] == 10
    found = state["derangements"]
    assert (found["value"], found["start"], found["flaws"]) == (2, 2, ["Phobia: water"])

    # Never more than 3; Undo takes a tap back across the carry as well.
    first, second = tap("derangements", 1, at=10), tap("derangements", 1, at=11)
    state = send(troupe.player, agnes, first, second)
    assert texts(state)[:2] == ["Derangement traits 3 → 3", "Derangement traits 2 → 3"]
    for undone, left in ((second, 3), (first, 2)):
        undo = tap(at=12, kind="undo", tracker="", amount=0, undoes=undone["id"])
        assert send(troupe.player, agnes, undo)["derangements"]["value"] == left

    # A severe response clears them all, and the next game starts there too.
    state = send(troupe.player, agnes, tap("derangements", -3, at=20, note="Severe response"))
    assert state["derangements"]["value"] == 0
    assert reset(troupe.player, agnes)["derangements"]["value"] == 0


def test_a_malkavian_always_has_one_derangement_trait(troupe: Troupe, session: Session) -> None:
    """A Malkavian's clan weakness is a derangement, and resetting her Derangement
    traits leaves 1 (MET: VtM core, pp. 57, 267). Reset for the next game too."""
    lucie = new_character(troupe, troupe.player, "Lucie", clan="Malkavian")
    make_home_troupe_member(session, troupe, lucie)
    found = view(troupe.player, lucie)["derangements"]
    assert (found["value"], found["start"], found["least"]) == (1, 1, 1)

    state = send(troupe.player, lucie, tap("derangements", -1), tap("derangements", 2, at=1))
    assert state["derangements"]["value"] == 3
    state = reset(troupe.storyteller, lucie)
    assert state["derangements"]["value"] == 3
    state = send(troupe.player, lucie, tap("derangements", -3, at=5, note="Severe response"))
    assert state["derangements"]["value"] == 1
    assert texts(state)[0] == "Derangement traits 3 → 1"


def test_the_atra_sacramentum_lifts_the_malkavian_derangement_trait(
    troupe: Troupe, session: Session
) -> None:
    """With no clan weakness until sunset (core pp. 438-439; #1218), a Sabbat
    Malkavian can go below her lasting Derangement trait. It comes back when the
    switch goes off, and with the next game."""
    mira = new_character(troupe, troupe.player, "Mira", clan="Malkavian")
    choose(troupe.player, mira, "sect", "Sabbat")
    make_home_troupe_member(session, troupe, mira)
    atra = "power:Atra Sacramentum"
    assert send(troupe.player, mira, tap("derangements", -1))["derangements"]["value"] == 1
    state = send(troupe.player, mira, tap(atra, 1, at=1), tap("derangements", -1, at=2))
    assert state["derangements"]["value"] == 0
    assert state["derangements"]["least"] == 1
    assert send(troupe.player, mira, tap(atra, -1, at=3))["derangements"]["value"] == 1
    # Lifted again and left at none: the next game starts with it back.
    send(troupe.player, mira, tap(atra, 1, at=4), tap("derangements", -1, at=5))
    assert reset(troupe.player, mira)["derangements"]["value"] == 1
    # Marked from none while lifted, the game left 1, and so starts the next.
    send(troupe.player, mira, tap(atra, 1, at=10), tap("derangements", -1, at=11))
    state = send(troupe.player, mira, tap("derangements", 1, at=12))
    assert state["derangements"]["value"] == 1
    assert reset(troupe.player, mira)["derangements"]["value"] == 1


def test_only_the_derangement_flaw_shows_of_itself(troupe: Troupe, session: Session) -> None:
    """The tracker shows for the Derangement flaw alone (#171): a clan weakness or
    Dementation's derangement is added as a temporary one, so the Play View has
    neither flaws nor temporary derangements for them. A Malkavian keeps 1."""
    for clan, least in (("Malkavian", 1), ("Ravnos", 0), ("Assamite: Vizier", 0), ("Brujah", 0)):
        character_id = new_character(troupe, troupe.player, clan, clan=clan)
        found = view(troupe.player, character_id)["derangements"]
        assert (found["flaws"], found["temporary"], found["least"]) == ([], [], least), clan
        if clan == "Brujah":
            make_home_troupe_member(session, troupe, character_id)
            bought = buy(
                troupe.player, character_id, "disciplines", "Dementation", 1, teacher="Marcus"
            )
            assert bought.status_code == 200, bought.text
            assert view(troupe.player, character_id)["derangements"]["flaws"] == []


def add_derangement(name: str, source: str = "", *, at: int = 0) -> dict[str, Any]:
    """A tap adding a new temporary derangement, with an id chosen on the device."""
    key = f"derangement:{uuid.uuid4()}"
    return tap(key, 1, at=at, derangement={"name": name, "source": source})


def held(state: dict[str, Any]) -> dict[str, bool]:
    return {t["name"]: t["held"] for t in state["derangements"]["temporary"]}


def test_temporary_derangements_stay_until_removed(troupe: Troupe, agnes: str) -> None:
    """A player adds a temporary derangement on the Play View, naming it and where
    it came from; it stays through Reset until they remove it, with Undo (#171)."""
    added = add_derangement("Phobia: the Brujah", "Voice of Madness", at=1)
    state = send(troupe.player, agnes, added)
    key = added["tracker"]
    assert state["derangements"]["temporary"] == [
        {"key": key, "name": "Phobia: the Brujah", "source": "Voice of Madness", "held": True}
    ]
    assert texts(state) == [
        "Temporary derangement added: Phobia: the Brujah, from Voice of Madness"
    ]

    # Staff add one for a character they run, with no source given.
    staff = add_derangement("Obsession: rubies", at=2)
    state = send(troupe.storyteller, agnes, staff, tap("derangements", 1, at=3))
    assert held(state) == {"Phobia: the Brujah": True, "Obsession: rubies": True}
    assert state["log"][1]["text"] == "Temporary derangement added: Obsession: rubies"
    assert state["log"][1]["by_staff"]

    # Reset leaves both, and the trait.
    state = reset(troupe.player, agnes)
    assert held(state) == {"Phobia: the Brujah": True, "Obsession: rubies": True}
    assert state["derangements"]["value"] == 1

    # Removed by the player: kept, not held, for the old logs. Undo brings it back.
    removed = tap(key, -1, at=10)
    state = send(troupe.player, agnes, removed)
    assert held(state) == {"Phobia: the Brujah": False, "Obsession: rubies": True}
    assert texts(state) == [
        "Temporary derangement removed: Phobia: the Brujah, from Voice of Madness"
    ]
    undo = tap(at=11, kind="undo", tracker="", amount=0, undoes=removed["id"])
    state = send(troupe.player, agnes, undo)
    assert held(state) == {"Phobia: the Brujah": True, "Obsession: rubies": True}
    state = send(troupe.player, agnes, tap(key, -1, at=12))
    assert held(reset(troupe.player, agnes))["Phobia: the Brujah"] is False


def test_who_may_add_and_remove_temporary_derangements(
    troupe: Troupe, agnes: str, session: Session
) -> None:
    added = add_derangement("Paranoia", "a quest gone wrong")
    for person in (troupe.narrator, troupe.stranger):
        response = person.client.post(f"/characters/{agnes}/play/taps", json={"taps": [added]})
        assert response.status_code == 404
    send(troupe.player, agnes, added)

    # Not on another character, and not one never added.
    mara = new_character(troupe, troupe.player, "Mara")
    make_home_troupe_member(session, troupe, mara)
    elsewhere = {**tap(added["tracker"], -1, at=1)}
    response = troupe.player.client.post(
        f"/characters/{mara}/play/taps", json={"taps": [elsewhere]}
    )
    assert response.status_code == 409
    for unknown in (
        tap(f"derangement:{uuid.uuid4()}", -1),
        tap(f"derangement:{uuid.uuid4()}", 1),  # adding needs a name
    ):
        response = troupe.player.client.post(
            f"/characters/{agnes}/play/taps", json={"taps": [unknown]}
        )
        assert response.status_code == 404
    response = troupe.player.client.post(
        f"/characters/{agnes}/play/taps", json={"taps": [tap("derangement:nonsense", 1)]}
    )
    assert response.status_code == 422


def test_a_late_derangement_tap_moves_the_next_game(troupe: Troupe, agnes: str) -> None:
    """A phone offline at the end of a game sends its Derangement trait after the
    reset: it lands in its own game, and the game after starts from it."""
    game_one = send(troupe.player, agnes, tap("derangements", 1))["game"]["id"]
    reset(troupe.storyteller, agnes)
    send(troupe.player, agnes, tap("derangements", 1, at=60))
    assert view(troupe.player, agnes)["log"][0]["text"] == "Derangement traits 1 → 2"

    state = send(troupe.player, agnes, tap("derangements", 1, at=50, game_id=game_one))

    found = state["derangements"]
    assert (found["value"], found["start"]) == (3, 2)
    assert state["log"][0]["text"] == "Derangement traits 2 → 3"
    log = troupe.player.client.get(f"/characters/{agnes}/play/games/{game_one}").json()
    assert texts(log) == ["Derangement traits 1 → 2", "Derangement traits 0 → 1"]


def test_pool_modifiers_are_kept_and_switched_at_the_table(troupe: Troupe, agnes: str) -> None:
    base = f"/characters/{agnes}/play/modifiers"
    added = troupe.player.client.post(
        base, json={"label": "Fame", "amount": 2, "pools": "Social", "when": "against mortals"}
    )
    assert added.status_code == 200, added.text
    [fame] = added.json()
    assert (fame["label"], fame["amount"], fame["pools"], fame["when"], fame["on"]) == (
        "Fame",
        2,
        "Social",
        "against mortals",
        True,
    )

    # Staff who can tap can switch it off and edit it.
    off = troupe.storyteller.client.patch(f"{base}/{fame['id']}", json={"on": False})
    assert [(m["on"], m["amount"]) for m in off.json()] == [(False, 2)]
    edited = troupe.player.client.patch(f"{base}/{fame['id']}", json={"amount": 3, "on": True})
    assert [(m["on"], m["amount"], m["label"]) for m in edited.json()] == [(True, 3, "Fame")]

    # Kept through a Reset.
    assert troupe.player.client.post(f"/characters/{agnes}/play/reset", json={}).status_code == 200
    assert [m["label"] for m in troupe.player.client.get(base).json()] == ["Fame"]

    gone = troupe.player.client.delete(f"{base}/{fame['id']}")
    assert gone.json() == []


def test_pool_modifiers_need_something_sensible(troupe: Troupe, agnes: str) -> None:
    base = f"/characters/{agnes}/play/modifiers"
    for bad in (
        {"label": "Fame", "amount": 0, "pools": "all"},
        {"label": "Fame", "amount": 2, "pools": "everything"},
        {"label": "", "amount": 2, "pools": "all"},
    ):
        assert troupe.player.client.post(base, json=bad).status_code == 422
    ok = troupe.player.client.post(
        base, json={"label": "Lame", "amount": -2, "pools": "pool:dodge"}
    )
    assert ok.status_code == 200
    assert (
        troupe.player.client.patch(f"{base}/{ok.json()[0]['id']}", json={"amount": 0}).status_code
        == 422
    )


def test_who_can_change_pool_modifiers(troupe: Troupe, agnes: str) -> None:
    base = f"/characters/{agnes}/play/modifiers"
    body = {"label": "Fame", "amount": 2, "pools": "all"}
    added = troupe.assistant.client.post(base, json=body)
    assert added.status_code == 200, added.text
    modifier = added.json()[0]["id"]
    for person in (troupe.narrator, troupe.stranger):
        assert person.client.get(base).status_code == 404
        assert person.client.post(base, json=body).status_code == 404
        assert person.client.patch(f"{base}/{modifier}", json={"on": False}).status_code == 404
        assert person.client.delete(f"{base}/{modifier}").status_code == 404
    assert [m["on"] for m in troupe.player.client.get(base).json()] == [True]
