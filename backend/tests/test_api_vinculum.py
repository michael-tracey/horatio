"""The Vinculum and the Vaulderie log (#666; MET: VTM pp. 433-435, and the Errata's p.
434): ratings from the nights shared, once a night, a false Sabbat's one-way rating,
the errata's lowering of blood bonds, background ties, players' reports, who sees what,
nothing at all where the troupe doesn't track bonds, and a staff-only log for NPCs where
it doesn't take the Sabbat (#1264)."""

import uuid
from collections.abc import Callable
from datetime import date, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio.models import Character, VinculumTie
from horatio.vinculum import rating_of, tie_nights
from tests.api_helpers import Person, Troupe
from tests.test_api_bonds import Scene, named
from tests.test_api_embrace import vivian


@pytest.fixture
def scene(client_for: Callable[[], TestClient], session: Session) -> Scene:
    return Scene(Troupe(client_for, session))


DAY = date(2026, 6, 1)


def every(days: int, count: int, last: date = DAY) -> list[date]:
    return [last - timedelta(days=days * i) for i in range(count)]


# --- ratings, from the nights shared --------------------------------------------------------


def test_the_first_vaulderie_gives_1_and_it_is_permanent() -> None:
    assert rating_of([], DAY) == 0
    assert rating_of([DAY], DAY) == 1
    assert rating_of([DAY], DAY + timedelta(days=3650)) == 1


def test_more_than_once_in_the_past_year_gives_2_which_returns_to_1_after_a_year() -> None:
    nights = [DAY - timedelta(days=1), DAY]
    assert rating_of(nights, DAY) == 2
    assert rating_of(nights, DAY + timedelta(days=360)) == 2
    assert rating_of(nights, DAY + timedelta(days=366)) == 1


def test_more_than_10_in_the_past_year_gives_3() -> None:
    assert rating_of(every(30, 10), DAY) == 2
    assert rating_of(every(30, 11), DAY) == 3


def test_about_weekly_for_three_months_gives_4_missing_at_most_two_weeks() -> None:
    assert rating_of(every(7, 14), DAY) == 4
    # Missing two weeks in a row still counts; missing three doesn't.
    assert rating_of(every(21, 5), DAY) == 4
    assert rating_of(every(22, 5), DAY) == 2
    # Weekly, but only for the last month: not three months of it.
    assert rating_of(every(7, 5), DAY) == 2


def test_every_few_days_for_three_months_gives_5() -> None:
    assert rating_of(every(3, 32), DAY) == 5
    assert rating_of(every(5, 20), DAY) == 4


def test_a_background_tie_thins_with_time_as_the_book_says() -> None:
    # p. 435: a 4 long ago, three months apart, has slipped to a 3.
    for rating in range(1, 6):
        assert rating_of(tie_nights(rating, DAY), DAY) == rating
    assert rating_of(tie_nights(4, DAY), DAY + timedelta(days=95)) == 3


# --- the Vaulderie log ---------------------------------------------------------------------


def vaulderie(scene: Scene, *people: Any, night: str = "2026-10-03", by: Person | None = None):
    return (by or scene.troupe.storyteller).client.post(
        f"/troupes/{scene.troupe.id}/vaulderies",
        json={
            "night": night,
            "participants": [p if isinstance(p, dict) else {"character_id": p} for p in people],
            "source": "game",
        },
    )


def vinculum(scene: Scene, by: Person | None = None) -> dict[str, Any]:
    found = (by or scene.troupe.storyteller).client.get(f"/troupes/{scene.troupe.id}/vinculum")
    assert found.status_code == 200, found.text
    return found.json()


def ratings(scene: Scene, character_id: str, by: Person) -> dict[str, int]:
    found = by.client.get(f"/characters/{character_id}/vinculum")
    assert found.status_code == 200, found.text
    return {r["name"]: r["rating"] for r in found.json()["ratings"]}


def test_staff_record_a_vaulderie_and_both_feel_the_same_rating(scene: Scene) -> None:
    made = vaulderie(scene, scene.agnes, scene.bram, named("Ezra"))
    assert made.status_code == 201, made.text
    assert made.json()["status"] == "recorded"
    assert ratings(scene, scene.agnes, scene.troupe.player) == {"Bram": 1, "Ezra": 1}
    assert ratings(scene, scene.bram, scene.other) == {"Agnes": 1, "Ezra": 1}
    shown = vinculum(scene)
    assert len(shown["vaulderies"]) == 1
    assert {(r["felt_by"], r["toward"], r["rating"]) for r in shown["ratings"]} >= {
        (scene.agnes, scene.bram, 1),
        (scene.bram, scene.agnes, 1),
    }
    assert any("recorded a Vaulderie" in m for m in scene.messages())


def test_two_vaulderies_on_one_night_raise_it_once(scene: Scene) -> None:
    assert vaulderie(scene, scene.agnes, scene.bram).status_code == 201
    assert vaulderie(scene, scene.agnes, scene.bram).status_code == 201
    assert ratings(scene, scene.agnes, scene.troupe.player) == {"Bram": 1}
    assert vaulderie(scene, scene.agnes, scene.bram, night="2026-10-10").status_code == 201
    assert ratings(scene, scene.agnes, scene.troupe.player) == {"Bram": 2}


def test_a_false_sabbat_gains_a_rating_the_others_dont_return(scene: Scene) -> None:
    made = vaulderie(scene, {"character_id": scene.agnes, "false_sabbat": True}, scene.bram)
    assert made.status_code == 201, made.text
    assert ratings(scene, scene.agnes, scene.troupe.player) == {"Bram": 1}
    assert ratings(scene, scene.bram, scene.other) == {}


def test_a_vaulderie_lowers_its_participants_bonds_a_step_once_a_night(scene: Scene) -> None:
    scene.drunk(scene.agnes, scene.vidal, "2026-09-01", "2026-09-08")
    assert vaulderie(scene, scene.agnes, scene.bram).status_code == 201
    bond = next(b for b in scene.bonds() if b["regnant"]["name"] == "Vidal")
    assert (bond["level"], bond["status"]) == (1, "active")
    assert bond["entries"][-1]["kind"] == "vaulderie"
    # A second Vaulderie that night lowers nothing more.
    assert vaulderie(scene, scene.agnes, scene.bram).status_code == 201
    bond = next(b for b in scene.bonds() if b["regnant"]["name"] == "Vidal")
    assert (bond["level"], bond["status"]) == (1, "active")
    # The next night's takes the last drink away: the bond ends.
    assert vaulderie(scene, scene.agnes, scene.bram, night="2026-10-04").status_code == 201
    bond = next(b for b in scene.bonds() if b["regnant"]["name"] == "Vidal")
    assert bond["status"] == "ended"
    # Its thrall took part, so their player sees it at once: no bond left on the card.
    assert scene.card(scene.agnes, scene.troupe.player).json()["bound_to"] == []
    assert any("lowered to one drink by the Vaulderie" in m for m in scene.messages())


def test_taking_a_vaulderie_out_stops_it_counting(scene: Scene) -> None:
    made = vaulderie(scene, scene.agnes, scene.bram).json()
    taken = scene.troupe.storyteller.client.post(
        f"/troupes/{scene.troupe.id}/vaulderies/{made['id']}/remove",
        json={"reason": "Entered twice"},
    )
    assert taken.status_code == 200, taken.text
    assert taken.json()["status"] == "removed"
    assert ratings(scene, scene.agnes, scene.troupe.player) == {}


def test_a_vaulderie_needs_two_who_gave_blood_and_vampires_only(scene: Scene) -> None:
    assert vaulderie(scene, scene.agnes).status_code == 422
    assert vaulderie(scene, scene.agnes, scene.agnes).status_code == 422
    assert vaulderie(scene, scene.agnes, scene.ghislaine).status_code == 422
    both_false = vaulderie(
        scene,
        {"character_id": scene.agnes, "false_sabbat": True},
        {"character_id": scene.bram, "false_sabbat": True},
    )
    assert both_false.status_code == 422


def test_staff_enter_a_background_tie(scene: Scene) -> None:
    today = date.today()
    tied = scene.troupe.storyteller.client.post(
        f"/troupes/{scene.troupe.id}/vinculum/ties",
        json={
            "one": {"character_id": scene.agnes},
            "other": {"character_id": scene.bram},
            "rating": 4,
            "night": today.isoformat(),
            "reason": "Old packmates",
        },
    )
    assert tied.status_code == 201, tied.text
    assert ratings(scene, scene.agnes, scene.troupe.player) == {"Bram": 4}
    assert ratings(scene, scene.bram, scene.other) == {"Agnes": 4}
    removed = scene.troupe.storyteller.client.post(
        f"/troupes/{scene.troupe.id}/vinculum/ties/{tied.json()['id']}/remove",
        json={"reason": "A mistake"},
    )
    assert removed.status_code == 200, removed.text
    assert ratings(scene, scene.agnes, scene.troupe.player) == {}


def test_a_night_before_the_year_1000_is_refused(scene: Scene) -> None:
    # #1293: a tie of 5 near the year 1 counted back past the first date there is.
    st = scene.troupe.storyteller.client
    tied = st.post(
        f"/troupes/{scene.troupe.id}/vinculum/ties",
        json={
            "one": {"name": "An old packmate"},
            "other": {"character_id": scene.vidal},
            "rating": 5,
            "night": "0001-01-05",
            "reason": "Older than old",
        },
    )
    assert tied.status_code == 422, tied.text
    assert tied.json()["detail"] == "A night is in the year 1000 or later."
    assert vaulderie(scene, scene.agnes, scene.bram, night="0999-12-31").status_code == 422
    assert scene.drink(scene.agnes, scene.vidal, night="0999-12-31").status_code == 422
    assert vaulderie(scene, scene.agnes, scene.bram, night="1000-01-01").status_code == 201
    assert vinculum(scene)["ratings"] != []


def test_a_tie_entered_on_an_ancient_night_doesnt_break_the_page(scene: Scene) -> None:
    # #1293: one entered before such nights were refused.
    scene.troupe.session.add(
        VinculumTie(
            troupe_id=uuid.UUID(scene.troupe.id),
            one_name="An old packmate",
            other_id=uuid.UUID(scene.vidal),
            rating=5,
            night=date(1, 1, 5),
            reason="Older than old",
        )
    )
    scene.troupe.session.commit()
    assert {r["rating"] for r in vinculum(scene)["ratings"]} == {1}
    card = scene.troupe.storyteller.client.get(f"/characters/{scene.vidal}/vinculum")
    assert card.status_code == 200, card.text


# --- who sees it ---------------------------------------------------------------------------


def test_only_the_two_and_staff_see_a_rating(scene: Scene) -> None:
    assert vaulderie(scene, scene.agnes, scene.bram).status_code == 201
    assert ratings(scene, scene.agnes, scene.troupe.storyteller) == {"Bram": 1}
    seen = scene.third.client.get(f"/characters/{scene.agnes}/vinculum")
    assert seen.status_code != 200 or seen.json()["ratings"] == []
    assert scene.troupe.player.client.get(f"/troupes/{scene.troupe.id}/vinculum").status_code == 403


def test_the_play_view_shows_what_a_rating_of_2_costs(scene: Scene) -> None:
    for night in ("2026-10-03", "2026-10-10"):
        assert vaulderie(scene, scene.agnes, scene.bram, night=night).status_code == 201
    reference = scene.troupe.player.client.get(f"/characters/{scene.agnes}/play/reference")
    assert reference.status_code == 200, reference.text
    lines = reference.json()["vinculum"]
    assert [(v["toward"], v["rating"]) for v in lines] == [("Bram", 2)]
    assert lines[0]["effects"] == ["Killing Bram costs 1 Willpower (p. 434)."]


def test_nothing_where_the_troupe_doesnt_track_bonds(scene: Scene) -> None:
    assert vaulderie(scene, scene.agnes, scene.bram).status_code == 201
    assert scene.set("off").status_code == 200
    assert (
        scene.troupe.storyteller.client.get(f"/troupes/{scene.troupe.id}/vinculum").status_code
        == 404
    )
    assert vaulderie(scene, scene.agnes, scene.bram).status_code == 404
    assert ratings(scene, scene.agnes, scene.troupe.player) == {}
    assert ratings(scene, scene.agnes, scene.troupe.storyteller) == {}
    reference = scene.troupe.player.client.get(f"/characters/{scene.agnes}/play/reference")
    assert reference.json()["vinculum"] == []


# --- a troupe that doesn't take the Sabbat (#1264) ------------------------------------------


def take_only(scene: Scene, sects: list[str]) -> None:
    limited = scene.troupe.lead.client.patch(
        f"/troupes/{scene.troupe.id}", json={"allowed_sects": sects}
    )
    assert limited.status_code == 200, limited.text


def sabbat_npc(scene: Scene, name: str, **body: Any) -> str:
    npc = scene.npc(name, **body)
    rated = scene.troupe.storyteller.client.put(
        f"/characters/{npc}/npc/ratings",
        json={"category": "sect", "name": "Sabbat", "rating": None},
    )
    assert rated.status_code == 200, rated.text
    return npc


def shows_vinculum(scene: Scene) -> bool:
    found = scene.troupe.storyteller.client.get(scene.path)
    assert found.status_code == 200, found.text
    return found.json()["vinculum"]


def test_a_camarilla_troupe_keeps_a_staff_only_vaulderie_log_for_its_npcs(scene: Scene) -> None:
    take_only(scene, ["Camarilla"])
    assert scene.set("players_report").status_code == 200
    # Its Bonds tab shows the Vinculum once it has a Sabbat NPC.
    assert not shows_vinculum(scene)
    marek = sabbat_npc(scene, "Marek")
    krol = sabbat_npc(scene, "Krol", npc_form="stock")
    assert shows_vinculum(scene)
    shown = vinculum(scene)
    assert shown["npcs_only"] is True
    # Its vampire NPCs, Stock ones too, but no player character and no mortal.
    assert {c["name"] for c in shown["characters"]} == {"Marek", "Krol", "Vidal"}

    for night in ("2026-10-03", "2026-10-10"):
        made = vaulderie(scene, marek, krol, scene.vidal, named("Old Petra"), night=night)
        assert made.status_code == 201, made.text
    refused = vaulderie(scene, marek, scene.agnes)
    assert refused.status_code == 422
    assert "Agnes is a player character" in refused.json()["detail"]
    tie = scene.troupe.storyteller.client.post(
        f"/troupes/{scene.troupe.id}/vinculum/ties",
        json={
            "one": {"character_id": marek},
            "other": {"character_id": scene.bram},
            "rating": 2,
            "night": "2026-10-03",
            "reason": "Before Horatio",
        },
    )
    assert tie.status_code == 422

    # Ratings follow as for the player log, and staff see them on the NPC's sheet and
    # Play View.
    assert ratings(scene, marek, scene.troupe.storyteller) == {
        "Krol": 2,
        "Old Petra": 2,
        "Vidal": 2,
    }
    reference = scene.troupe.storyteller.client.get(f"/characters/{marek}/play/reference")
    assert reference.status_code == 200, reference.text
    assert [(v["toward"], v["rating"]) for v in reference.json()["vinculum"]] == [
        ("Krol", 2),
        ("Old Petra", 2),
        ("Vidal", 2),
    ]

    # Players never see it, and can't report to it.
    assert scene.troupe.player.client.get(f"/troupes/{scene.troupe.id}/vinculum").status_code == 403
    assert report(scene).status_code == 409
    card = scene.troupe.player.client.get(f"/characters/{scene.agnes}/vinculum").json()
    assert card == {"ratings": [], "report_to": [], "reports": []}


def test_a_troupe_that_drops_the_sabbat_keeps_its_log_for_staff_alone(scene: Scene) -> None:
    assert scene.set("players_report").status_code == 200
    assert vaulderie(scene, scene.agnes, scene.bram).status_code == 201
    waiting = report(scene, others=[{"character_id": scene.cora}])
    assert waiting.status_code == 201, waiting.text
    take_only(scene, ["Camarilla"])
    # Staff still see what was recorded; the players no longer do.
    assert shows_vinculum(scene)
    assert ratings(scene, scene.agnes, scene.troupe.storyteller) == {"Bram": 1}
    assert ratings(scene, scene.agnes, scene.troupe.player) == {}
    reference = scene.troupe.player.client.get(f"/characters/{scene.agnes}/play/reference")
    assert reference.json()["vinculum"] == []
    # A report from before can only be declined: no player character joins the NPCs' log.
    decide = f"/troupes/{scene.troupe.id}/vaulderies/{waiting.json()['id']}/decide"
    approved = scene.troupe.storyteller.client.post(decide, json={"approve": True})
    assert approved.status_code == 409
    declined = scene.troupe.storyteller.client.post(
        decide, json={"approve": False, "reason": "No Sabbat here now"}
    )
    assert declined.status_code == 200, declined.text
    # Taking the Sabbat again gives the players their ratings back.
    take_only(scene, ["Camarilla", "Sabbat"])
    assert ratings(scene, scene.agnes, scene.troupe.player) == {"Bram": 1}


# --- players' reports ----------------------------------------------------------------------


def report(scene: Scene, **body: Any) -> Any:
    return scene.troupe.player.client.post(
        f"/characters/{scene.agnes}/vaulderies",
        json={
            "troupe_id": scene.troupe.id,
            "night": date.today().isoformat(),
            "others": [{"character_id": scene.bram}],
            "source": "game",
            **body,
        },
    )


@pytest.mark.parametrize("mode", ["players_report", "players_manage"])
def test_a_player_reports_a_vaulderie_and_it_waits_for_staff(scene: Scene, mode: str) -> None:
    assert scene.set(mode).status_code == 200
    made = report(scene)
    assert made.status_code == 201, made.text
    assert made.json()["status"] == "pending"
    assert ratings(scene, scene.agnes, scene.troupe.player) == {}
    shown = vinculum(scene)
    assert shown["vaulderies"][0]["status"] == "pending"
    decided = scene.troupe.storyteller.client.post(
        f"/troupes/{scene.troupe.id}/vaulderies/{made.json()['id']}/decide",
        json={"approve": True},
    )
    assert decided.status_code == 200, decided.text
    assert ratings(scene, scene.agnes, scene.troupe.player) == {"Bram": 1}


def test_a_declined_vaulderie_never_counts_and_the_player_sees_why(scene: Scene) -> None:
    assert scene.set("players_report").status_code == 200
    made = report(scene).json()
    declined = scene.troupe.storyteller.client.post(
        f"/troupes/{scene.troupe.id}/vaulderies/{made['id']}/decide",
        json={"approve": False, "reason": "Bram wasn't there"},
    )
    assert declined.status_code == 200, declined.text
    card = scene.troupe.player.client.get(f"/characters/{scene.agnes}/vinculum").json()
    assert card["ratings"] == []
    assert [(r["status"], r["reason"]) for r in card["reports"]] == [
        ("declined", "Bram wasn't there")
    ]


def test_players_name_only_player_characters_and_cant_report_under_staff_mode(
    scene: Scene,
) -> None:
    assert report(scene).status_code == 409
    assert scene.set("players_report").status_code == 200
    assert report(scene, others=[{"character_id": scene.vidal}]).status_code == 422
    assert report(scene, others=[{"name": "Vidal"}]).status_code == 201


@pytest.mark.usefixtures("ghoul_rules")
def test_a_ghoul_cant_be_reported_into_a_vaulderie(scene: Scene) -> None:
    # #1292: staff can't name a ghoul, and nor can its player by reporting one.
    assert scene.set("players_report").status_code == 200
    ghoul = vivian(scene.troupe)
    made = scene.troupe.player.client.post(
        f"/characters/{ghoul}/vaulderies",
        json={
            "troupe_id": scene.troupe.id,
            "night": date.today().isoformat(),
            "others": [{"character_id": scene.bram}],
            "source": "game",
        },
    )
    assert made.status_code == 422, made.text
    assert made.json()["detail"] == "Vivian isn't a vampire: only vampires take the Vaulderie."
    card = scene.troupe.player.client.get(f"/characters/{ghoul}/vinculum")
    assert card.status_code == 200, card.text
    assert card.json()["report_to"] == []
    assert vinculum(scene)["vaulderies"] == []


def test_staff_cant_approve_a_vaulderie_a_ghoul_took_part_in(scene: Scene) -> None:
    # #1292: one reported before the check, or by a character no longer a vampire.
    assert scene.set("players_report").status_code == 200
    made = report(scene)
    assert made.status_code == 201, made.text
    agnes = scene.troupe.session.get(Character, uuid.UUID(scene.agnes))
    assert agnes is not None
    agnes.splat = "ghoul"
    scene.troupe.session.commit()
    path = f"/troupes/{scene.troupe.id}/vaulderies/{made.json()['id']}/decide"
    approved = scene.troupe.storyteller.client.post(path, json={"approve": True})
    assert approved.status_code == 409, approved.text
    assert ratings(scene, scene.bram, scene.other) == {}
    declined = scene.troupe.storyteller.client.post(
        path, json={"approve": False, "reason": "Agnes is a ghoul"}
    )
    assert declined.status_code == 200, declined.text
