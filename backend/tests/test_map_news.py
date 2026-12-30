"""News stories on the map, where they happened (#1639): who sees which, and when; the
place a story is given, changed and loses; the troupe's switch and how long stories
fade; and an address found on a real-world map, or not."""

import uuid
from collections.abc import Callable
from datetime import UTC, date, datetime, time, timedelta
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio import address_lookups, map_news
from horatio.map_dates import Dates
from horatio.models import Delivery, MapTileArea, NewsPlace, Post
from horatio.models import Troupe as TroupeRecord
from tests import test_discord_connector, test_map_placement
from tests.api_helpers import Person, Troupe, without_ids
from tests.test_address_lookups import Nominatim
from tests.test_api_maps import made_map, read, today
from tests.test_api_posts import News, on_discord, send_all
from tests.test_discord_connector import FakeDiscord
from tests.test_map_as_player import preview, same
from tests.test_map_placement import FALLS, NOWHERE, TOWER

fake_discord = test_discord_connector.fake_discord
nominatim = test_map_placement.nominatim


@pytest.fixture
def news(client_for: Callable[[], TestClient], session: Session) -> News:
    return News(Troupe(client_for, session))


@pytest.fixture
def city(news: News) -> str:
    """A picture map, in a troupe whose stories are on its maps."""
    switch(news, map_news=True)
    return made_map(news.troupe)["id"]


@pytest.fixture
def toronto(news: News, nominatim: Nominatim, session: Session) -> str:
    """A real-world map of Toronto, in a troupe whose stories are on its maps."""
    switch(news, map_news=True)
    area = MapTileArea(west=-79.6, south=43.5, east=-79.1, north=43.9, max_zoom=15, state="ready")
    session.add(area)
    session.flush()
    view = {"lat": 43.65, "lon": -79.38, "zoom": 13}
    return made_map(news.troupe, "Toronto", kind="world", view=view, tile_area_id=str(area.id))[
        "id"
    ]


def switch(news: News, **body: Any) -> dict[str, Any]:
    changed = news.troupe.storyteller.client.patch(f"/troupes/{news.troupe.id}", json=body)
    assert changed.status_code == 200, changed.text
    return changed.json()


def at(map_id: str, **more: Any) -> dict[str, Any]:
    return {"map_id": map_id, "point": [0.25, 0.75], **more}


def change(news: News, post: str, by: Person | None = None, **more: Any) -> Any:
    body = {"agency_id": news.agency, "title": "Fire at the docks", "body": "Smoke.", **more}
    return (by or news.troupe.storyteller).client.put(f"/posts/{post}", json=body)


def titles(person: Person, map_id: str) -> list[str]:
    return [s["title"] for s in read(person, map_id)["stories"]]


def dated(session: Session, post: str, days_ago: int) -> date:
    """The story as published so many days ago: the day it was."""
    record = session.get_one(Post, uuid.UUID(post))
    when = datetime.now(UTC) - timedelta(days=days_ago)
    record.published_at = when
    session.flush()
    return when.date()


# --- who sees what ----------------------------------------------------------------------


def test_a_published_story_is_on_everyones_map_where_it_happened(news: News, city: str) -> None:
    troupe = news.troupe
    post = news.published(place=at(city))
    day = today(troupe)
    for person in (troupe.player, troupe.narrator, troupe.assistant):
        [story] = read(person, city)["stories"]
        assert (story["id"], story["title"]) == (post, "Fire at the docks")
        assert (story["agency"], story["colour"]) == ("The Boston Herald", "#8b1e1e")
        assert (story["x"], story["y"], story["faded"]) == (0.25, 0.75, 0)
        assert (story["starts_on"], story["when"]) == (day.isoformat(), "now")
    # Staff know when it goes; a player, only once it has begun to.
    assert read(troupe.assistant, city)["stories"][0]["fade_days"] == 90
    assert read(troupe.assistant, city)["stories"][0]["ends_on"] == str(day + timedelta(days=90))
    seen = read(troupe.player, city)["stories"][0]
    assert (seen["fade_days"], seen["ends_on"]) == (None, None)
    # Another map has none of it.
    assert titles(troupe.player, made_map(troupe, "The docks")["id"]) == []


def test_what_isnt_published_is_on_nobodys_map(news: News, city: str, session: Session) -> None:
    troupe = news.troupe
    everyone = (troupe.player, troupe.narrator, troupe.storyteller, troupe.custodian)
    post = news.draft(title="A draft", place=at(city))
    proposed = news.write(troupe.narrator, title="A proposal", place=at(city))
    assert proposed.status_code == 201, proposed.text
    later = (datetime.now(UTC) + timedelta(days=9)).isoformat()
    scheduled = news.draft(title="Scheduled", place=at(city))
    assert troupe.storyteller.client.post(
        f"/posts/{scheduled}/schedule", json={"publish_at": later}
    ).is_success
    declined = news.write(troupe.narrator, title="Declined", place=at(city)).json()["id"]
    assert troupe.storyteller.client.post(f"/posts/{declined}/decline", json={}).is_success

    for person in everyone:
        assert titles(person, city) == [], person.email
        for word in ("draft", "proposal", "Scheduled", "Declined", "Herald"):
            assert word not in person.client.get(f"/maps/{city}").text
    same(troupe, city, troupe.player)

    # Published, everyone has it; taken down, nobody, and it keeps its place as a draft.
    assert troupe.storyteller.client.post(f"/posts/{post}/publish", json={}).is_success
    for person in everyone:
        assert titles(person, city) == ["A draft"], person.email
    down = troupe.storyteller.client.post(f"/posts/{post}/unpublish")
    assert down.json()["place"]["map_id"] == city
    for person in everyone:
        assert titles(person, city) == [], person.email


def test_an_announcement_never_has_a_place(news: News, city: str, session: Session) -> None:
    client = news.troupe.storyteller.client
    told = {"kind": "announcement", "title": "No game on Friday", "body": "Sorry."}
    refused = client.post(f"/troupes/{news.troupe.id}/posts", json={**told, "place": at(city)})
    assert refused.status_code == 422
    made = client.post(f"/troupes/{news.troupe.id}/posts", json=told).json()["id"]
    assert client.put(f"/posts/{made}", json={**told, "place": at(city)}).status_code == 422
    assert client.put(f"/posts/{made}", json={**told, "place": None}).status_code == 200
    assert client.post(f"/posts/{made}/publish", json={}).is_success
    # Even one with a place in the database is on nobody's map.
    session.add(NewsPlace(post_id=uuid.UUID(made), map_id=uuid.UUID(city), x=0.5, y=0.5))
    session.flush()
    for person in (news.troupe.player, news.troupe.storyteller):
        assert titles(person, city) == []


def test_the_troupes_switch_is_off_until_staff_turn_it_on(news: News) -> None:
    troupe = news.troupe
    city = made_map(troupe)["id"]
    news.published(place=at(city))
    assert troupe.player.client.get(f"/troupes/{troupe.id}").json()["map_news"] is False
    for person in (troupe.player, troupe.narrator, troupe.storyteller):
        assert titles(person, city) == []
    assert same(troupe, city, troupe.player)["stories"] == []

    for person in (troupe.assistant, troupe.narrator, troupe.player):
        refused = person.client.patch(f"/troupes/{troupe.id}", json={"map_news": True})
        assert refused.status_code == 403, person.email
    on = switch(news, map_news=True)
    assert (on["map_news"], on["map_news_days"]) == (True, 90)
    assert titles(troupe.player, city) == ["Fire at the docks"]
    assert switch(news, map_news=False)["map_news"] is False
    assert titles(troupe.player, city) == []
    assert [m for m in news.log() if "on its maps" in m] == [
        "storyteller set the troupe's news stories on its maps: off, fading over 90 days.",
        "storyteller set the troupe's news stories on its maps: on, fading over 90 days.",
    ]


# --- when -------------------------------------------------------------------------------


def test_a_story_fades_over_the_troupes_days_then_leaves(
    news: News, city: str, session: Session
) -> None:
    troupe = news.troupe
    post = news.published(place=at(city))
    day = dated(session, post, 45)
    seen = read(troupe.player, city)["stories"][0]
    assert (seen["faded"], seen["ends_on"]) == (0.5, str(day + timedelta(days=90)))
    dated(session, post, 89)
    assert read(troupe.player, city)["stories"][0]["faded"] == pytest.approx(0.989, abs=0.001)
    dated(session, post, 90)
    assert titles(troupe.player, city) == []
    assert preview(troupe.assistant, city, troupe.player).json()["stories"] == []
    [kept] = read(troupe.assistant, city)["stories"]
    assert kept["when"] == "ended"
    # It is still in the News, and a troupe that keeps them longer has it back.
    assert news.read(troupe.player) == ["Fire at the docks"]
    switch(news, map_news_days=100)
    assert read(troupe.player, city)["stories"][0]["faded"] == 0.9
    for days in (0, 3651):
        refused = troupe.storyteller.client.patch(
            f"/troupes/{troupe.id}", json={"map_news_days": days}
        )
        assert refused.status_code == 422


def test_a_storys_own_fade_and_one_that_stays(news: News, city: str, session: Session) -> None:
    troupe = news.troupe
    post = news.published(place=at(city, fade_days=10))
    dated(session, post, 5)
    assert read(troupe.player, city)["stories"][0]["faded"] == 0.5
    assert change(news, post, place=at(city, fades=False, fade_days=10)).status_code == 200
    dated(session, post, 4000)
    for person in (troupe.player, troupe.assistant):
        [story] = read(person, city)["stories"]
        assert (story["when"], story["faded"]) == ("now", 0)
        assert (story["ends_on"], story["fade_days"]) == (None, None)
    for days in (0, 3651):
        assert change(news, post, place=at(city, fade_days=days)).status_code == 422


def test_a_story_counts_from_the_day_staff_give(news: News, city: str) -> None:
    troupe = news.troupe
    post = news.published(place=at(city, counts_from="1994-06-01"))
    # Long since faded: staff alone have it, as something ended.
    assert titles(troupe.player, city) == []
    assert read(troupe.assistant, city)["stories"][0]["when"] == "ended"
    assert change(news, post, place=at(city, counts_from="1994-06-01", fades=False)).is_success
    [story] = read(troupe.player, city)["stories"]
    assert (story["starts_on"], story["when"]) == ("1994-06-01", "now")
    # One whose day is to come isn't there yet for a player.
    tomorrow = today(troupe) + timedelta(days=1)
    assert change(news, post, place=at(city, counts_from=str(tomorrow))).is_success
    assert titles(troupe.player, city) == []
    assert "Fire at the docks" not in troupe.player.client.get(f"/maps/{city}").text
    assert read(troupe.assistant, city)["stories"][0]["when"] == "to_come"


def test_dates_are_the_troupes_own_and_never_past_the_calendar() -> None:
    troupe = TroupeRecord(time_zone="America/Toronto", map_news_days=90)
    late = datetime.combine(date(2026, 3, 2), time(3), UTC)
    post = Post(kind="news", status="published", published_at=late)
    place = NewsPlace(fades=True)
    first = date(2026, 3, 1)
    assert map_news.dates(troupe, post, place) == Dates(first, date(2026, 5, 30), 90)
    place.counts_from = date.max - timedelta(days=5)
    assert map_news.dates(troupe, post, place) == Dates(place.counts_from, date.max, 5)
    place.counts_from = date.max
    assert map_news.dates(troupe, post, place) == Dates(date.max, date.max, None)


# --- the story's place ------------------------------------------------------------------


def test_a_place_is_for_whoever_writes_the_story_to_know(news: News, city: str) -> None:
    troupe = news.troupe
    post = news.published(place=at(city, fade_days=30))
    mine = troupe.assistant.client.get(f"/posts/{post}").json()["place"]
    assert mine == {
        "map_id": city,
        "map": "The city",
        "point": [0.25, 0.75],
        "address": "",
        "counts_from": None,
        "fades": True,
        "fade_days": 30,
    }
    for person in (troupe.player, troupe.narrator):
        assert person.client.get(f"/posts/{post}").json()["place"] is None
        page = person.client.get(f"/troupes/{troupe.id}/posts").json()["posts"]
        assert [p["place"] for p in page] == [None]


def test_a_narrators_proposal_has_a_place_the_storytellers_publish(news: News, city: str) -> None:
    troupe = news.troupe
    post = news.write(troupe.narrator, place=at(city)).json()
    assert post["status"] == "proposed" and post["place"]["map_id"] == city
    moved = change(news, post["id"], by=troupe.narrator, place=at(city, point=[0.5, 0.5]))
    assert moved.json()["place"]["point"] == [0.5, 0.5]
    assert titles(troupe.player, city) == []
    assert troupe.storyteller.client.post(f"/posts/{post['id']}/publish", json={}).is_success
    assert titles(troupe.player, city) == ["Fire at the docks"]
    # Published, it is the storytellers' to change.
    assert change(news, post["id"], by=troupe.narrator, place=None).status_code == 403
    assert troupe.narrator.client.get(f"/posts/{post['id']}").json()["place"] is None


def test_a_place_left_out_stays_and_one_taken_away_leaves_the_story(news: News, city: str) -> None:
    troupe = news.troupe
    post = news.published(place=at(city))
    assert change(news, post, title="Fire at the pier").json()["place"]["map_id"] == city
    assert titles(troupe.player, city) == ["Fire at the pier"]
    assert change(news, post, place=at(city, point=[0.1, 0.1])).is_success
    # The same again changes nothing, and isn't logged.
    assert change(news, post, place=at(city, point=[0.1, 0.1])).is_success
    assert change(news, post, place=None).json()["place"] is None
    assert change(news, post, place=None).is_success
    assert titles(troupe.player, city) == []
    assert news.read(troupe.player) == ["Fire at the docks"]
    assert change(news, post, place=at(city)).is_success
    assert [m for m in reversed(news.log()) if "map." in m and "“" in m] == [
        "storyteller changed how the story “Fire at the docks” is on the map.",
        "storyteller took the story “Fire at the docks” off the map.",
        "storyteller put the story “Fire at the docks” on the map.",
    ]


def test_a_story_without_a_place_is_as_it_was(news: News, city: str) -> None:
    post = news.published()
    assert news.troupe.storyteller.client.get(f"/posts/{post}").json()["place"] is None
    assert change(news, post, title="Fire out").json()["place"] is None
    assert titles(news.troupe.storyteller, city) == []


def test_a_place_is_on_one_of_the_troupes_own_maps(
    news: News, city: str, client_for: Callable[[], TestClient], session: Session
) -> None:
    for point in ([1.2, 0.5], [0.5, -0.1]):
        assert news.write(place=at(city, point=point)).status_code == 422
    assert news.write(place=at(str(uuid.uuid4()))).status_code == 422
    other = TroupeRecord(name="Elsewhere", lead_user_id=uuid.UUID(news.troupe.lead.id))
    session.add(other)
    session.flush()
    theirs = news.troupe.custodian.client.post(
        f"/troupes/{other.id}/maps", json={"name": "Theirs", "kind": "image"}
    )
    assert theirs.status_code == 201, theirs.text
    assert news.write(place=at(theirs.json()["id"])).status_code == 422
    # A picture has no streets to find an address on.
    assert news.write(place=at(city, address=TOWER)).status_code == 422


def test_a_map_deleted_leaves_its_stories_in_the_news(news: News, city: str) -> None:
    post = news.published(place=at(city))
    assert news.troupe.storyteller.client.delete(f"/maps/{city}").status_code == 204
    assert news.read(news.troupe.player) == ["Fire at the docks"]
    assert news.troupe.storyteller.client.get(f"/posts/{post}").json()["place"] is None


def test_a_story_deleted_takes_its_place_with_it(news: News, city: str, session: Session) -> None:
    post = news.draft(place=at(city))
    assert news.troupe.storyteller.client.delete(f"/posts/{post}").status_code == 204
    assert session.query(NewsPlace).count() == 0


def test_a_duplicate_happened_in_the_same_place_from_its_own_day(news: News, city: str) -> None:
    post = news.published(place=at(city, counts_from="1994-06-01", fades=False))
    copy = news.troupe.storyteller.client.post(f"/posts/{post}/duplicate").json()
    assert copy["place"] == {
        "map_id": city,
        "map": "The city",
        "point": [0.25, 0.75],
        "address": "",
        "counts_from": None,
        "fades": False,
        "fade_days": None,
    }


def test_several_stories_at_one_spot_are_each_there_newest_first(
    news: News, city: str, session: Session
) -> None:
    for title, days_ago in (("First", 3), ("Second", 2), ("Third", 1)):
        dated(session, news.published(title=title, place=at(city)), days_ago)
    assert titles(news.troupe.player, city) == ["Third", "Second", "First"]


def test_discord_is_told_nothing_of_a_place(
    news: News, city: str, fake_discord: FakeDiscord, session: Session
) -> None:
    on_discord(news)
    post = news.published(place=at(city, counts_from="1994-06-01"))
    assert send_all(session) == 1
    [sent] = fake_discord.messages.values()
    [embed] = sent.payload["embeds"]
    assert "The city" not in str(embed) and "1994" not in without_ids(str(embed))
    # Its place changed or taken away sends nothing.
    assert change(news, post, place=at(city)).is_success
    assert change(news, post, place=None).is_success
    assert send_all(session) == 0
    assert session.query(Delivery).count() == 1


# --- from an address --------------------------------------------------------------------


def find(person: Person, map_id: str, address: str) -> Any:
    return person.client.post(f"/maps/{map_id}/story-address", json={"address": address})


def test_an_address_is_found_on_a_real_world_map(
    news: News, toronto: str, nominatim: Nominatim
) -> None:
    troupe = news.troupe
    found = find(troupe.narrator, toronto, TOWER)
    assert found.status_code == 200, found.text
    assert found.json() == {
        "result": "found",
        "point": [-79.3871, 43.6426],
        "place": TOWER,
        "message": None,
        "credit": address_lookups.CREDIT,
    }
    # Kept, as every address is: not asked again.
    assert find(troupe.storyteller, toronto, TOWER).json()["result"] == "found"
    assert len(nominatim.asked) == 1

    post = news.published(place=at(toronto, point=[-79.3871, 43.6426], address=f" {TOWER} "))
    assert troupe.storyteller.client.get(f"/posts/{post}").json()["place"]["address"] == TOWER
    [story] = read(troupe.player, toronto)["stories"]
    assert (story["x"], story["y"]) == (-79.3871, 43.6426)
    assert "Bremner" not in troupe.player.client.get(f"/maps/{toronto}").text


def test_an_address_not_found_or_outside_the_map_says_to_tap(
    news: News, toronto: str, nominatim: Nominatim
) -> None:
    person = news.troupe.storyteller
    unknown = find(person, toronto, NOWHERE).json()
    assert (unknown["result"], unknown["point"]) == ("not_found", None)
    assert unknown["message"] == map_news.NOT_FOUND
    outside = find(person, toronto, FALLS).json()
    assert (outside["result"], outside["point"]) == ("outside", None)
    assert outside["message"] == map_news.OUTSIDE
    down = httpx.Response(500)
    nominatim.answers["1 Broken Street"] = down
    assert find(person, toronto, "1 Broken Street").json()["result"] == "failed"
    nominatim.answers["2 Busy Street"] = httpx.Response(429)
    assert find(person, toronto, "2 Busy Street").json()["result"] == "busy"
    for message in (map_news.NOT_FOUND, map_news.OUTSIDE, map_news.FAILED, map_news.BUSY):
        assert map_news.TAP in message
    # Nor can one be given that way, though a tap there can.
    niagara = at(toronto, point=[-79.0849, 43.0896])
    assert news.write(place={**niagara, "address": FALLS}).status_code == 422
    assert news.write(place=niagara).status_code == 201


def test_an_address_on_a_map_no_longer_covering_it_can_stay(
    news: News, toronto: str, session: Session
) -> None:
    placed = at(toronto, point=[-79.3871, 43.6426], address=TOWER)
    post = news.published(place=placed)
    bounds = {"bounds": [-79.3, 43.6, -79.2, 43.7]}
    assert news.troupe.storyteller.client.patch(f"/maps/{toronto}", json=bounds).is_success
    assert find(news.troupe.storyteller, toronto, TOWER).json()["result"] == "outside"
    assert change(news, post, place={**placed, "fades": False}).status_code == 200


def test_only_who_writes_news_finds_an_address_for_it(
    news: News, toronto: str, nominatim: Nominatim, city: str
) -> None:
    assert find(news.troupe.player, toronto, TOWER).status_code == 403
    assert find(news.troupe.stranger, toronto, TOWER).status_code == 404
    assert find(news.troupe.storyteller, city, TOWER).status_code == 422
    assert nominatim.asked == []


def test_with_world_maps_off_an_address_cant_be_looked_up(
    news: News, toronto: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(address_lookups.get_settings(), "world_maps", False)
    assert find(news.troupe.storyteller, toronto, TOWER).json()["result"] == "unavailable"
