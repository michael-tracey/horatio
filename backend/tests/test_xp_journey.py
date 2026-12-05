"""A troupe's XP through a stretch of play (issue #1237), on a fixed clock: two games and
a downtime cycle in one month, a bulk award, a new character with the New Character
Incentive, a character moving its home here, catch-up XP, a game's award held to the XP
ceiling, then a game in the next month.

Each step checks every character's XP given (the sheet's Earned), its XP earned in play
(what the chart's bands and the monthly cap count), the troupe's floor and ceiling, and
the reasons of the new entries. The e2e scenario (frontend/e2e/xp-journey.spec.ts)
follows the same troupe on screen; this one checks the sums exactly, and crosses the
month boundary, which the e2e can't.
"""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import checkin, downtimes
from tests.api_helpers import Person, Troupe, finish, sign_up
from tests.test_api_checkin import check_in, game, night, path
from tests.test_api_leaving_home import other_troupe

NOW = datetime.now(UTC)
TROUPE = "Lords of the Night"
CHART = [
    {"up_to": 20, "attended": 8, "absentee": 4},
    {"up_to": None, "attended": 5, "absentee": 2},
]


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture(autouse=True)
def fixed_clock(monkeypatch: pytest.MonkeyPatch) -> None:
    """The month's clock: games, awards and the monthly cap all read it. Fixed as the
    test starts, not on import: its games start minutes before the real time, and the
    whole suite takes longer than that."""
    global NOW
    NOW = datetime.now(UTC)
    monkeypatch.setattr(checkin, "now", lambda: NOW)


def ok(response: Any, code: int = 200) -> Any:
    assert response.status_code == code, response.text
    return response.json()


class Journey:
    """The troupe, its people, and what each check reads."""

    def __init__(self, troupe: Troupe, client_for: Callable[[], TestClient]) -> None:
        self.troupe = troupe
        self.staff = troupe.storyteller
        self.players: dict[str, Person] = {"Ada": troupe.player}
        for name in ("Bram", "Cora", "Nell", "Dora"):
            self.players[name] = sign_up(client_for, f"{name.lower()}-player")
        self.ids: dict[str, str] = {}

    def built_for(self, name: str, troupe_id: str) -> str:
        made = self.players[name].client.post(
            "/characters", json={"splat": "vampire", "name": name, "building_troupe_id": troupe_id}
        )
        character_id: str = ok(made, 201)["id"]
        finish(self.troupe, character_id)
        self.ids[name] = character_id
        return character_id

    def ask_home(self, name: str, troupe_id: str, *, top_up: bool = True) -> dict[str, Any]:
        asked = self.players[name].client.post(
            f"/characters/{self.ids[name]}/home-troupe",
            json={"troupe_id": troupe_id, "top_up": top_up},
        )
        approval_id = ok(asked, 201)["id"]
        waiting = ok(self.staff.client.get(f"/troupes/{troupe_id}/approvals"))
        return next(a for a in waiting if a["id"] == approval_id)

    def approve(self, approval: dict[str, Any]) -> None:
        ok(self.staff.client.post(f"/approvals/{approval['id']}/approve", json={}))

    def range(self) -> tuple[int, int]:
        found = ok(self.staff.client.get(f"/troupes/{self.troupe.id}/xp-range"))
        return found["floor"], found["ceiling"]

    def given(self) -> dict[str, int]:
        """Each character's XP given: the sheet's Earned, as its player sees it."""
        return {
            name: ok(self.players[name].client.get(f"/characters/{i}/sheet"))["xp"]["earned"]
            for name, i in self.ids.items()
        }

    def earned(self) -> dict[str, int]:
        """XP earned in play, as the chart's bands count it."""
        found = checkin.earned(self.troupe.session, [uuid.UUID(i) for i in self.ids.values()])
        return {name: found[uuid.UUID(i)] for name, i in self.ids.items()}

    def entries(self, name: str) -> list[tuple[str, str, int]]:
        found = ok(self.players[name].client.get(f"/characters/{self.ids[name]}/xp"))
        return [(e["kind"], e["reason"], e["amount"]) for e in found]

    def catching_up(self, name: str) -> dict[str, Any] | None:
        sheet = ok(self.players[name].client.get(f"/characters/{self.ids[name]}/sheet"))
        return sheet["xp"]["catching_up"]

    def award_game(self, game_id: str, reason: str, **body: Any) -> dict[str, Any]:
        return ok(
            self.staff.client.post(
                path(self.troupe, game_id, "/xp"), json={"amount": 8, "reason": reason, **body}
            )
        )

    def award_all(self, reason: str, amounts: dict[str, int], game_xp: int | None) -> Any:
        return ok(
            self.staff.client.post(
                f"/troupes/{self.troupe.id}/xp-awards",
                json={
                    "reason": reason,
                    "awards": [
                        {"character_id": self.ids[n], "amount": a} for n, a in amounts.items()
                    ],
                    "game_xp": game_xp,
                },
            ),
            201,
        )

    def submit(self, name: str) -> dict[str, Any]:
        return ok(self.players[name].client.post(f"/characters/{self.ids[name]}/downtime/submit"))

    def lines(self, game_id: str) -> dict[str, tuple[int, int, str | None, int | None]]:
        return {
            x["character_name"]: (x["earned_xp"], x["month_xp"], x["band"], x["figure"])
            for x in night(self.troupe, game_id)["xp_lines"]
        }


def test_a_troupes_xp_through_two_games_a_downtime_and_the_next_month(
    troupe: Troupe,
    client_for: Callable[[], TestClient],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    j = Journey(troupe, client_for)
    staff = j.staff.client
    ok(staff.patch(f"/troupes/{troupe.id}", json={"starting_xp": 40}))
    saved = ok(
        staff.put(
            f"/troupes/{troupe.id}/game-xp",
            json={
                "bands": CHART,
                "adjustments": [{"name": "Helped", "amount": 2, "per_month": 1}],
                "cap": "cap",
                "monthly_xp": 20,
                "absentee": True,
            },
        )
    )
    helped = saved["adjustments"][0]["key"]

    # 1. Built for the troupe, each starts at its floor: its starting XP, as nothing has
    # added to it yet. On acceptance, unspent creation XP past the 5 kept is lost.
    assert j.range() == (40, 40)
    for name in ("Ada", "Bram", "Cora"):
        j.built_for(name, troupe.id)
        j.approve(j.ask_home(name, troupe.id))
        assert j.entries(name) == [
            ("award", f"Starting experience: {TROUPE}'s XP floor", 40),
            (
                "lost",
                f"Creation XP over the 5 that can be kept, lost when {TROUPE} accepted {name}",
                -35,
            ),
        ]
    assert j.given() == {"Ada": 40, "Bram": 40, "Cora": 40}
    assert j.earned() == {"Ada": 0, "Bram": 0, "Cora": 0}
    awards = ok(staff.get(f"/troupes/{troupe.id}/xp-awards"))
    # Nothing has ever added to the floor and ceiling, so nothing is capped yet.
    assert awards["ceiling"] is None

    # 2. The first game: Ada and Bram come, Ada helped; Cora is absentee.
    first = game(troupe, timedelta(hours=-3))
    for name in ("Ada", "Bram"):
        ok(check_in(troupe.assistant, troupe, first, j.ids[name]))
    ok(staff.put(path(troupe, first, f"/absentee/{j.ids['Cora']}")))
    assert j.lines(first) == {
        "Ada": (0, 0, "0–20", 8),
        "Bram": (0, 0, "0–20", 8),
        "Cora": (0, 0, "0–20", 4),
    }
    done = j.award_game(
        first, "Game, first night", characters=[{"character_id": j.ids["Ada"], "ticks": [helped]}]
    )
    assert (done["characters"], done["total"], done["capped"]) == (3, 22, [])
    assert j.entries("Ada")[-1] == (
        "award",
        "Game, first night: attended, 0–20 band, Helped +2",
        10,
    )
    assert j.entries("Bram")[-1] == ("award", "Game, first night: attended, 0–20 band", 8)
    assert j.entries("Cora")[-1] == ("award", "Game, first night: absentee, 0–20 band", 4)
    # The floor and ceiling rise by the chart's figure for a character at the floor.
    assert j.range() == (48, 48)
    assert j.given() == {"Ada": 50, "Bram": 48, "Cora": 44}
    assert j.earned() == {"Ada": 10, "Bram": 8, "Cora": 4}

    # 3. A downtime cycle giving 5 XP for completing it: Ada submits on time, Bram late,
    # Cora not at all. Closing it raises the ceiling, not the floor.
    cycle = ok(
        staff.post(
            f"/troupes/{troupe.id}/cycles",
            json={
                "name": "Winter nights",
                "closes_at": (NOW + timedelta(days=7)).isoformat(),
                "grace_ends_at": (NOW + timedelta(days=14)).isoformat(),
                "completion_xp": 5,
            },
        ),
        201,
    )
    ok(staff.post(f"/cycles/{cycle['id']}/open"))
    assert j.submit("Ada")["late"] is False
    monkeypatch.setattr(downtimes, "now", lambda: NOW + timedelta(days=8))
    assert j.submit("Bram")["late"] is True
    for name in ("Ada", "Bram"):
        assert j.entries(name)[-1] == ("award", "Completed downtime: Winter nights", 5)
    assert j.entries("Cora")[-1] == ("award", "Game, first night: absentee, 0–20 band", 4)
    assert j.range() == (48, 48)
    ok(staff.post(f"/cycles/{cycle['id']}/close", json={"add_to_ceiling": True}))
    monkeypatch.setattr(downtimes, "now", lambda: NOW)
    assert j.range() == (48, 53)
    assert j.given() == {"Ada": 55, "Bram": 53, "Cora": 44}
    assert j.earned() == {"Ada": 15, "Bram": 13, "Cora": 4}

    # 4. A second game the same month, capped at 20 a month: Ada has 15 this month and
    # Bram 13 (the downtime's XP counts), so the cap holds back the rest of their 8.
    second = game(troupe, timedelta(hours=-1))
    for name in ("Ada", "Bram", "Cora"):
        ok(check_in(troupe.assistant, troupe, second, j.ids[name]))
    assert j.lines(second) == {
        "Ada": (15, 15, "0–20", 8),
        "Bram": (13, 13, "0–20", 8),
        "Cora": (4, 4, "0–20", 8),
    }
    # Helped is once a month, and Ada has had it.
    again = staff.post(
        path(troupe, second, "/xp"),
        json={
            "amount": 8,
            "reason": "Game, second night",
            "characters": [{"character_id": j.ids["Ada"], "ticks": [helped]}],
        },
    )
    assert again.status_code == 422
    assert again.json()["detail"] == "Ada has had Helped this month, its limit."
    done = j.award_game(second, "Game, second night")
    assert (done["total"], done["capped"]) == (20, ["Ada", "Bram"])
    assert j.entries("Ada")[-1] == (
        "award",
        "Game, second night: attended, 0–20 band, 3 held back by the monthly cap of 20",
        5,
    )
    assert j.entries("Bram")[-1] == (
        "award",
        "Game, second night: attended, 0–20 band, 1 held back by the monthly cap of 20",
        7,
    )
    assert j.entries("Cora")[-1] == ("award", "Game, second night: attended, 0–20 band", 8)
    # The floor's month had 8 from the first game: the cap leaves all of this one's 8.
    assert j.range() == (56, 61)
    assert j.given() == {"Ada": 60, "Bram": 60, "Cora": 52}
    assert j.earned() == {"Ada": 20, "Bram": 20, "Cora": 12}

    # 5. Award XP for the whole troupe: 10 each, Ada raised to 13. The 10 raise the ceiling
    # to 71 first, which holds Ada to 11.
    awards = ok(staff.get(f"/troupes/{troupe.id}/xp-awards"))
    assert awards["ceiling"] == 61
    assert {c["character_name"]: c["given"] for c in awards["characters"]} == j.given()
    done = j.award_all("Prelude weekend", {"Ada": 13, "Bram": 10, "Cora": 10}, game_xp=10)
    assert (done["total"], done["ceiling"], done["held_back"]) == (31, 71, 2)
    assert done["held"] == [
        {"character_id": j.ids["Ada"], "character_name": "Ada", "asked": 13, "held_back": 2}
    ]
    assert j.entries("Ada")[-1] == (
        "award",
        "Prelude weekend: 2 held back by the XP ceiling of 71",
        11,
    )
    assert j.entries("Bram")[-1] == ("award", "Prelude weekend", 10)
    assert j.range() == (66, 71)
    assert j.given() == {"Ada": 71, "Bram": 70, "Cora": 62}
    assert j.earned() == {"Ada": 31, "Bram": 30, "Cora": 22}

    # 6. With the New Character Incentive, a new character starts at the starting XP and
    # a quarter of the 31 a character could have earned here: 47. Her player leaves the
    # top-up to the floor unticked (see the next test).
    shown = ok(staff.patch(f"/troupes/{troupe.id}", json={"new_character_incentive": True}))
    assert shown["new_character_xp"] == 47
    j.built_for("Nell", troupe.id)
    assert j.entries("Nell") == [
        ("award", f"Starting experience: {TROUPE}'s New Character Incentive", 47)
    ]
    approval = j.ask_home("Nell", troupe.id, top_up=False)
    assert (approval["xp"]["given"], approval["xp"]["floor"]) == (47, 66)
    j.approve(approval)
    assert j.given()["Nell"] == 47
    assert j.earned()["Nell"] == 0

    # 7. Dora's home was another troupe, whose floor is its starting 30. Moving here, she
    # is 36 below the floor and topped up to it.
    elsewhere = other_troupe(troupe, "Court of Ashes")
    j.built_for("Dora", elsewhere)
    j.approve(j.ask_home("Dora", elsewhere))
    approval = j.ask_home("Dora", troupe.id)
    assert (approval["xp"]["given"], approval["xp"]["floor"]) == (30, 66)
    j.approve(approval)
    assert j.entries("Dora")[-1] == ("award", f"Top-up to {TROUPE}'s XP floor of 66", 36)
    assert j.given()["Dora"] == 66
    # The top-up isn't earned in play.
    assert j.earned()["Dora"] == 0
    assert j.range() == (66, 71)

    # 8. Catch-up XP: 3 more for a character more than 5 below the ceiling.
    ok(staff.patch(f"/troupes/{troupe.id}", json={"catch_up": {"on": True, "gap": 5, "plus": 3}}))
    assert j.catching_up("Nell") == {
        "given": 47,
        "ceiling": 71,
        "setting": {"on": True, "gap": 5, "extra": "plus", "plus": 3},
    }
    assert j.catching_up("Ada") is None

    # 8a. Award XP for the whole troupe, 4 each and to the ceiling (75): Nell, at 51 after
    # it, gets 3 more; so does Cora, at 66; Dora, at 70, is within 5; Ada is at it.
    done = j.award_all(
        "Midwinter feast", {n: 4 for n in ("Ada", "Bram", "Cora", "Dora", "Nell")}, game_xp=4
    )
    assert (done["total"], done["held_back"], done["catch_up"]) == (20, 0, 6)
    assert [(c["character_name"], c["amount"]) for c in done["caught_up"]] == [
        ("Cora", 3),
        ("Nell", 3),
    ]
    assert j.entries("Nell")[-2:] == [
        ("award", "Midwinter feast", 4),
        ("award", "Catch-up XP: Midwinter feast", 3),
    ]
    assert j.entries("Ada")[-1] == ("award", "Midwinter feast", 4)
    assert j.range() == (70, 75)
    assert j.given() == {"Ada": 75, "Bram": 74, "Cora": 69, "Nell": 54, "Dora": 70}
    # Catch-up XP isn't earned in play.
    assert j.earned() == {"Ada": 35, "Bram": 34, "Cora": 26, "Nell": 4, "Dora": 4}

    # 8b. A third game this month: Nell gets her band's 8 and 3 catch-up; Ada is at the
    # monthly cap, so gets nothing, and no catch-up. The floor's month is full too, so
    # the game adds nothing to the floor and ceiling.
    third = game(troupe, timedelta(minutes=-30))
    for name in ("Ada", "Nell"):
        ok(check_in(troupe.assistant, troupe, third, j.ids[name]))
    seen = night(troupe, third)
    assert (seen["ceiling"], seen["range_xp"]) == (75, 0)
    assert j.lines(third) == {"Ada": (35, 35, "21+", 5), "Nell": (4, 4, "0–20", 8)}
    done = j.award_game(third, "Game, third night")
    assert [(c["character_name"], c["amount"]) for c in done["caught_up"]] == [("Nell", 3)]
    assert j.entries("Nell")[-2:] == [
        ("award", "Game, third night: attended, 0–20 band", 8),
        ("award", "Catch-up XP: Game, third night", 3),
    ]
    assert j.entries("Ada")[-1] == ("award", "Midwinter feast", 4)
    assert j.range() == (70, 75)
    assert j.given()["Nell"] == 65

    # 8c. A second cycle: submitting counts its 5 in the ceiling (80), so Nell, at 70 after
    # it, gets 3 more; Ada, at 80, none.
    cycle = ok(
        staff.post(
            f"/troupes/{troupe.id}/cycles",
            json={
                "name": "Long nights",
                "closes_at": (NOW + timedelta(days=7)).isoformat(),
                "grace_ends_at": (NOW + timedelta(days=14)).isoformat(),
                "completion_xp": 5,
            },
        ),
        201,
    )
    ok(staff.post(f"/cycles/{cycle['id']}/open"))
    j.submit("Nell")
    j.submit("Ada")
    assert j.entries("Nell")[-2:] == [
        ("award", "Completed downtime: Long nights", 5),
        ("award", "Catch-up XP: Completed downtime: Long nights", 3),
    ]
    assert j.entries("Ada")[-1] == ("award", "Completed downtime: Long nights", 5)
    ok(staff.post(f"/cycles/{cycle['id']}/close", json={"add_to_ceiling": True}))
    assert j.range() == (70, 80)
    assert j.given() == {"Ada": 80, "Bram": 74, "Cora": 69, "Nell": 73, "Dora": 70}
    assert j.earned() == {"Ada": 40, "Bram": 34, "Cora": 26, "Nell": 17, "Dora": 4}
    # 7 below the ceiling now it has the cycle's XP: catching up again.
    assert (j.catching_up("Nell") or {}).get("ceiling") == 80

    # 8d. A fourth game this month: Dora's figure is set by hand to 12, which the monthly
    # cap doesn't hold back, but the ceiling of 80 (the floor's month is full, so the
    # game adds nothing to it) holds her to 10 (#1258). At the ceiling, no catch-up.
    fourth = game(troupe, timedelta(minutes=-20))
    ok(check_in(troupe.assistant, troupe, fourth, j.ids["Dora"]))
    seen = night(troupe, fourth)
    assert (seen["ceiling"], seen["range_xp"]) == (80, 0)
    assert j.lines(fourth) == {"Dora": (4, 4, "0–20", 8)}
    done = j.award_game(
        fourth,
        "Game, fourth night",
        characters=[
            {"character_id": j.ids["Dora"], "override": 12, "override_reason": "Ran the masquerade"}
        ],
    )
    assert (done["total"], done["ceiling"], done["held_back"], done["caught_up"]) == (10, 80, 2, [])
    assert done["held"] == [
        {"character_id": j.ids["Dora"], "character_name": "Dora", "asked": 12, "held_back": 2}
    ]
    assert j.entries("Dora")[-1] == (
        "award",
        "Game, fourth night: attended, 0–20 band; set by hand to 12: Ran the masquerade;"
        " 2 held back by the XP ceiling of 80",
        10,
    )
    assert [(g["amount"], g["ceiling_held"]) for g in night(troupe, fourth)["given"]] == [(10, 2)]
    assert j.range() == (70, 80)
    assert j.given() == {"Ada": 80, "Bram": 74, "Cora": 69, "Nell": 73, "Dora": 80}

    # 9. The next month: the cap, the adjustment's limit and the floor's month start again.
    # Both helped: the game raises the ceiling to 85 first, and Ada's Helped would take her
    # past it, so the ceiling holds back its 2 (#1258).
    monkeypatch.setattr(checkin, "now", lambda: NOW + timedelta(days=35))
    fifth = game(troupe, timedelta(days=35, hours=-1))
    for name in ("Ada", "Bram"):
        ok(check_in(troupe.assistant, troupe, fifth, j.ids[name]))
    assert j.lines(fifth) == {"Ada": (40, 0, "21+", 5), "Bram": (34, 0, "21+", 5)}
    assert [x["used"] for x in night(troupe, fifth)["xp_lines"]] == [{}, {}]
    done = j.award_game(
        fifth,
        "Game, next month",
        characters=[{"character_id": j.ids[n], "ticks": [helped]} for n in ("Ada", "Bram")],
    )
    assert done["capped"] == []
    assert (done["ceiling"], done["held_back"]) == (85, 2)
    assert j.entries("Ada")[-1] == (
        "award",
        "Game, next month: attended, 21+ band, Helped +2, 2 held back by the XP ceiling of 85",
        5,
    )
    assert j.entries("Bram")[-1] == (
        "award",
        "Game, next month: attended, 21+ band, Helped +2",
        7,
    )
    # The floor's band is 21+ (30 earned), and its month is empty again: 5.
    assert j.range() == (75, 85)


# --- bugs found on the way, each to its own issue ------------------------------------------


@pytest.mark.xfail(
    strict=True,
    reason="Bug: with the New Character Incentive on, joining tops a new character up to the"
    " floor, undoing the Incentive",
)
def test_with_the_incentive_a_new_character_isnt_topped_up_to_the_floor(
    troupe: Troupe, client_for: Callable[[], TestClient]
) -> None:
    j = Journey(troupe, client_for)
    staff = j.staff.client
    ok(
        staff.put(
            f"/troupes/{troupe.id}/xp-range", json={"floor": 100, "ceiling": 130, "reason": "x"}
        )
    )
    ok(staff.patch(f"/troupes/{troupe.id}", json={"new_character_incentive": True}))
    j.built_for("Nell", troupe.id)
    # 30 starting and a quarter of 100.
    assert j.given()["Nell"] == 55
    j.approve(j.ask_home("Nell", troupe.id))
    assert j.given()["Nell"] == 55


@pytest.mark.xfail(
    strict=True,
    reason="Bug: changing the troupe a character is built for leaves the starting XP it was"
    " made with",
)
def test_changing_the_troupe_its_built_for_changes_the_starting_xp(
    troupe: Troupe, client_for: Callable[[], TestClient]
) -> None:
    j = Journey(troupe, client_for)
    ok(
        j.staff.client.put(
            f"/troupes/{troupe.id}/xp-range", json={"floor": 100, "ceiling": 130, "reason": "x"}
        )
    )
    player = j.players["Ada"].client
    made = ok(player.post("/characters", json={"splat": "vampire", "name": "Ada"}), 201)
    j.ids["Ada"] = made["id"]
    ok(player.put(f"/characters/{made['id']}/building-troupe", json={"troupe_id": troupe.id}))
    assert j.given()["Ada"] == 100
    ok(player.put(f"/characters/{made['id']}/building-troupe", json={"troupe_id": None}))
    assert j.given()["Ada"] == 30
