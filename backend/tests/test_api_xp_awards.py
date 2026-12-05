"""Awarding a game's XP to the troupe at once (issue #55), capped at the troupe's XP
ceiling (issue #1236)."""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from horatio import troupe_zones
from horatio.models import AuditEvent, XpEntry
from tests.api_helpers import Troupe, new_character, sign_up
from tests.test_api_downtimes import member_character
from tests.test_troupe_rule_zones import LATE_ON_THE_31ST, in_new_york


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def listed(troupe: Troupe) -> dict[str, Any]:
    response = troupe.assistant.client.get(f"/troupes/{troupe.id}/xp-awards")
    assert response.status_code == 200, response.text
    return response.json()


def award(
    troupe: Troupe,
    awards: list[tuple[str, int]],
    reason: str = "Game, 18 October",
    game_xp: int | None = None,
) -> Any:
    return troupe.assistant.client.post(
        f"/troupes/{troupe.id}/xp-awards",
        json={
            "reason": reason,
            "awards": [{"character_id": c, "amount": n} for c, n in awards],
            "game_xp": game_xp,
        },
    )


def awards_for(troupe: Troupe, character_id: str) -> list[tuple[str, int]]:
    history = troupe.assistant.client.get(f"/characters/{character_id}/xp").json()
    return [(e["reason"], e["amount"]) for e in history if e["reason"].startswith("Game")]


def test_everyone_whose_home_it_is_with_the_usual_amount(
    client_for: Callable[[], TestClient], troupe: Troupe, session: Session
) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    other = sign_up(client_for, "other")
    member_character(troupe, other, "Bram")
    new_character(troupe, troupe.player, "Unhomed")
    retired = member_character(troupe, troupe.player, "Cora")
    assert troupe.player.client.post(f"/characters/{retired}/retire").status_code in (200, 204)

    shown = listed(troupe)
    assert shown["session_xp"] == 8
    assert [(c["character_name"], c["player_name"]) for c in shown["characters"]] == [
        ("Agnes", "player"),
        ("Bram", "other"),
    ]
    assert shown["characters"][0]["character_id"] == agnes


def test_award_everyone_at_once(
    client_for: Callable[[], TestClient], troupe: Troupe, session: Session
) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    bram = member_character(troupe, sign_up(client_for, "other"), "Bram")
    cora = member_character(troupe, sign_up(client_for, "third"), "Cora")

    response = award(troupe, [(agnes, 8), (bram, 10), (cora, 0)])
    assert response.status_code == 201, response.text
    assert response.json() == {
        "characters": 2,
        "total": 18,
        "ceiling": None,
        "held_back": 0,
        "held": [],
        "caught_up": [],
        "catch_up": 0,
    }
    assert awards_for(troupe, agnes) == [("Game, 18 October", 8)]
    assert (
        session.scalar(
            select(func.count()).select_from(AuditEvent).where(AuditEvent.action == "xp.award")
        )
        == 2
    )
    # Cora, at 0, got nothing.
    assert (
        session.scalar(
            select(func.count()).select_from(XpEntry).where(XpEntry.reason == "Game, 18 October")
        )
        == 2
    )


def given(troupe: Troupe) -> dict[str, int]:
    return {c["character_name"]: c["given"] for c in listed(troupe)["characters"]}


def set_ceiling(troupe: Troupe, ceiling: int) -> None:
    response = troupe.storyteller.client.put(
        f"/troupes/{troupe.id}/xp-range", json={"ceiling": ceiling, "reason": "Began in 2019"}
    )
    assert response.status_code == 200, response.text


def test_no_ceiling_set_caps_nothing(client_for: Callable[[], TestClient], troupe: Troupe) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    shown = listed(troupe)
    # Nothing has added to the troupe's floor and ceiling or set them.
    assert shown["ceiling"] is None
    start = shown["characters"][0]["given"]
    response = award(troupe, [(agnes, 500)])
    assert response.status_code == 201, response.text
    assert response.json()["held_back"] == 0
    assert awards_for(troupe, agnes) == [("Game, 18 October", 500)]
    assert given(troupe) == {"Agnes": start + 500}


def test_capped_at_the_ceiling(client_for: Callable[[], TestClient], troupe: Troupe) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    bram = member_character(troupe, sign_up(client_for, "other"), "Bram")
    cora = member_character(troupe, sign_up(client_for, "third"), "Cora")
    # Before any ceiling: Bram is given 20 more, Cora 5.
    assert award(troupe, [(bram, 20), (cora, 5)], reason="Earlier").status_code == 201
    start = given(troupe)["Agnes"]
    assert given(troupe) == {"Agnes": start, "Bram": start + 20, "Cora": start + 5}
    set_ceiling(troupe, start + 10)
    assert listed(troupe)["ceiling"] == start + 10

    response = award(troupe, [(agnes, 8), (bram, 8), (cora, 8)])
    assert response.status_code == 201, response.text
    assert response.json() == {
        "characters": 2,
        "total": 13,
        "ceiling": start + 10,
        "held_back": 11,
        "held": [
            {"character_id": bram, "character_name": "Bram", "asked": 8, "held_back": 8},
            {"character_id": cora, "character_name": "Cora", "asked": 8, "held_back": 3},
        ],
        "caught_up": [],
        "catch_up": 0,
    }
    # Agnes, under the ceiling, gets it all; Cora only what takes her to it, and her
    # entry says what was held back; Bram, above it already, gets nothing.
    assert awards_for(troupe, agnes) == [("Game, 18 October", 8)]
    assert awards_for(troupe, cora) == [
        (f"Game, 18 October: 3 held back by the XP ceiling of {start + 10}", 5)
    ]
    assert awards_for(troupe, bram) == []
    assert given(troupe) == {"Agnes": start + 8, "Bram": start + 20, "Cora": start + 10}

    # With nobody under the ceiling and no game XP to raise it, there's nothing to award.
    refused = award(troupe, [(bram, 8), (cora, 8)])
    assert refused.status_code == 422
    assert refused.json()["detail"] == (
        f"Everyone is at the XP ceiling of {start + 10}, so nobody would get any XP."
    )


def test_game_xp_raises_the_ceiling_first(
    client_for: Callable[[], TestClient], troupe: Troupe
) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    bram = member_character(troupe, sign_up(client_for, "other"), "Bram")
    assert award(troupe, [(bram, 20)], reason="Earlier").status_code == 201
    start = given(troupe)["Agnes"]
    # Bram is at the ceiling: the game's 8 raises it, so he gets them; Agnes's 30 would
    # take her past the new ceiling.
    set_ceiling(troupe, start + 20)
    response = award(troupe, [(agnes, 30), (bram, 8)], game_xp=8)
    assert response.status_code == 201, response.text
    assert response.json()["ceiling"] == start + 28
    assert response.json()["held"] == [
        {"character_id": agnes, "character_name": "Agnes", "asked": 30, "held_back": 2}
    ]
    assert awards_for(troupe, bram) == [("Game, 18 October", 8)]
    assert given(troupe) == {"Agnes": start + 28, "Bram": start + 28}
    assert listed(troupe)["ceiling"] == start + 28


def test_a_lines_day_is_the_home_troupes(troupe: Troupe, monkeypatch: pytest.MonkeyPatch) -> None:
    """XP given at 11 pm on 31 October is dated the 31st in a New York troupe (#1226),
    and 1 November with no zone, in UTC, as before. So is the game's XP on the troupe's
    floor and ceiling, and a line one storyteller adds."""
    agnes = member_character(troupe, troupe.player, "Agnes")
    monkeypatch.setattr(troupe_zones, "now", lambda: LATE_ON_THE_31ST)

    def days() -> tuple[list[str], list[str]]:
        lines = troupe.assistant.client.get(f"/characters/{agnes}/xp").json()
        ranged = troupe.assistant.client.get(f"/troupes/{troupe.id}/xp-range").json()
        return (
            [e["entered_on"] for e in lines if e["reason"].startswith("Game")],
            [e["entered_on"] for e in ranged["entries"] if e["kind"] == "game"],
        )

    def by_hand() -> str:
        response = troupe.storyteller.client.post(
            f"/characters/{agnes}/xp", json={"amount": 1, "reason": "Game, by hand"}
        )
        assert response.status_code == 201, response.text
        return response.json()["entered_on"]

    assert award(troupe, [(agnes, 2)], game_xp=2).status_code == 201
    assert by_hand() == "2026-11-01"
    assert days() == (["2026-11-01", "2026-11-01"], ["2026-11-01"])

    in_new_york(troupe)
    assert award(troupe, [(agnes, 2)], game_xp=2).status_code == 201
    assert by_hand() == "2026-10-31"
    assert sorted(days()[0]) == ["2026-10-31", "2026-10-31", "2026-11-01", "2026-11-01"]
    assert sorted(days()[1]) == ["2026-10-31", "2026-11-01"]


def test_all_or_nothing(client_for: Callable[[], TestClient], troupe: Troupe) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    visitor = new_character(troupe, sign_up(client_for, "visitor"), "Visitor")
    refused = award(troupe, [(agnes, 8), (visitor, 8)])
    assert refused.status_code == 422
    assert awards_for(troupe, agnes) == []
    assert award(troupe, [(agnes, 8), (agnes, 2)]).status_code == 422
    nobody = award(troupe, [(agnes, 0)])
    assert nobody.status_code == 422
    assert nobody.json()["detail"] == "Nobody would get any XP."
    assert award(troupe, [(agnes, 8)], reason="  ").status_code == 422
    assert award(troupe, [(agnes, -1)]).status_code == 422


def test_only_those_who_award_xp(troupe: Troupe) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    body = {"reason": "Game", "awards": [{"character_id": agnes, "amount": 8}]}
    for person in (troupe.narrator, troupe.player, troupe.stranger):
        assert person.client.get(f"/troupes/{troupe.id}/xp-awards").status_code == 403
        assert person.client.post(f"/troupes/{troupe.id}/xp-awards", json=body).status_code == 403
    assert (
        troupe.custodian.client.post(f"/troupes/{troupe.id}/xp-awards", json=body).status_code
        == 201
    )
