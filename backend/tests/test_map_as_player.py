"""Staff see a map as a player sees it (#1625): the preview is the answer the player's
own request gets, through the same rule (horatio.maps.seen); for the troupe's running
staff alone, of its members alone; and it changes nothing about what anyone may do."""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from horatio.config import get_settings
from horatio.models import Character
from horatio.models import Troupe as TroupeRecord
from tests.api_helpers import Person, Troupe, new_character, sign_up
from tests.test_api_downtimes import member_character
from tests.test_api_feeding import set_feeding, vampire
from tests.test_api_location_pictures import WORDS, described, id_of
from tests.test_api_maps import (
    PUBLIC_AREAS,
    PUBLIC_PINS,
    Domain,
    area_named,
    drawn,
    feeds,
    grounds,
    made_map,
    names,
    pin_named,
    pin_picture,
    pinned,
    read,
    with_haven,
)
from tests.test_api_npc_assignments import assigned, npc, playing
from tests.test_domain_editors import Domains


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture
def kept(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    directory = tmp_path / "uploads"
    directory.mkdir()
    monkeypatch.setattr(get_settings(), "upload_dir", str(directory))
    return directory


@pytest.fixture
def domain(troupe: Troupe, session: Session, kept: Path) -> Domain:
    return Domain(troupe, session)


@pytest.fixture
def domains(troupe: Troupe, session: Session) -> Domains:
    return Domains(troupe, session)


def preview(staff: Person, map_id: str, of: Person) -> Any:
    return staff.client.get(f"/maps/{map_id}/as/{of.id}")


def same(troupe: Troupe, map_id: str, person: Person) -> dict[str, Any]:
    """The preview of the person's view, which is exactly what they are given."""
    got = preview(troupe.assistant, map_id, person)
    assert got.status_code == 200, got.text
    assert got.json() == read(person, map_id), person.email
    return got.json()


def test_the_preview_is_what_the_players_own_request_returns(
    domain: Domain, session: Session
) -> None:
    """Secret, ended and coming claims, others' Havens, staff-only pins, notes, and
    descriptions and pictures hidden and then shown."""
    troupe = domain.troupe
    locations = ["The Museum", "The Docks", "The Bank", "Agnes's Haven", "Bella's Haven"]
    pictures = {n: described(troupe, id_of(session, n)) for n in locations}
    lair = pin_named(read(troupe.assistant, domain.map), "The Secret Lair")
    url = f"/maps/{domain.map}/pins/{lair['id']}"
    troupe.assistant.client.patch(url, json={"description": "Under the bridge"})
    lair_picture = pin_named(pin_picture(troupe, domain.map, lair["id"]).json(), "The Secret Lair")[
        "picture"
    ]

    seen = same(troupe, domain.map, troupe.player)
    own = {"Agnes's Haven", "The Docks", "The Club"}
    assert names(seen) == (PUBLIC_AREAS, PUBLIC_PINS | own)
    assert all(x["notes"] == "" for x in (*seen["areas"], *seen["pins"]))
    # Hidden from her on the Museum and the Docks; her own Haven's are hers.
    for name in ("The Museum", "The Docks"):
        assert (pin_named(seen, name)["description"], pin_named(seen, name)["picture"]) == (
            "",
            None,
        )
    haven = pin_named(seen, "Agnes's Haven")
    assert (haven["description"], haven["picture"]) == (WORDS, pictures["Agnes's Haven"])
    text = preview(troupe.assistant, domain.map, troupe.player).text
    for hidden in ("Under the bridge", lair_picture, pictures["The Museum"], "Weak at the edges"):
        assert hidden not in text

    # Its flags are the player's, not staff's.
    assert (seen["can_edit"], seen["editing"], seen["placeable"]) == (False, [], [])
    assert {p["name"] for p in seen["pins"] if p["movable"]} == {"Agnes's Haven"}
    assert {p["name"] for p in seen["pins"] if p["mine"]} == own

    for location in (id_of(session, "The Museum"), id_of(session, "Bella's Haven")):
        troupe.assistant.client.patch(f"/locations/{location}", json={"details_shown": True})
    seen = same(troupe, domain.map, troupe.player)
    assert pin_named(seen, "The Museum")["description"] == WORDS
    assert names(same(troupe, domain.map, domain.other))[1] == PUBLIC_PINS | {"Bella's Haven"}
    assert names(same(troupe, domain.map, troupe.narrator)) == (PUBLIC_AREAS, PUBLIC_PINS)

    # Staff's own map is as it was.
    staff = read(troupe.assistant, domain.map)
    assert staff["can_edit"] is True
    assert {"Secret claim", "Old claim"} <= names(staff)[0]


def test_the_preview_follows_what_staff_hide(domain: Domain, session: Session) -> None:
    troupe = domain.troupe
    troupe.assistant.client.patch(f"/maps/{domain.map}", json={"claims_shown": False})
    assert "Prince's domain" not in names(same(troupe, domain.map, troupe.player))[0]
    session.get_one(TroupeRecord, uuid.UUID(troupe.id)).feeding_territories = False
    session.flush()
    assert names(same(troupe, domain.map, troupe.player))[0] == {"Old Town"}


def test_a_player_sees_the_map_with_all_their_characters(domain: Domain) -> None:
    troupe = domain.troupe
    clara = member_character(troupe, troupe.player, "Clara")
    pinned(troupe, domain.map, location_id=with_haven(troupe, clara))
    seen = same(troupe, domain.map, troupe.player)
    assert {"Agnes's Haven", "Clara's Haven"} <= names(seen)[1]


def test_a_haven_not_on_the_map_yet_is_the_players_to_place(domain: Domain) -> None:
    troupe = domain.troupe
    clara = member_character(troupe, troupe.player, "Clara")
    with_haven(troupe, clara)
    seen = same(troupe, domain.map, troupe.player)
    assert [p["name"] for p in seen["placeable"]] == ["Clara's Haven"]


def test_a_domain_editors_view_has_their_own_domain_and_no_other(domains: Domains) -> None:
    troupe = domains.troupe
    domains.granted(domains.barony, domains.baron, "borders")
    seen = same(troupe, domains.map, domains.baron_player)
    assert seen["editing"] == [{"domain_id": domains.barony, "level": "borders"}]
    assert "The Barony of the Docks" in names(seen)[0]
    assert "Sabbat ground" not in names(seen)[0]
    assert all(a["editors"] == [] for a in seen["areas"])
    assert "The Barony of the Docks" not in names(same(troupe, domains.map, troupe.player))[0]
    # An NPC's is whoever's it is assigned to.
    prince = npc(troupe, "Prince Vasquez")
    domains.granted(domains.domain, prince, "feeding")
    assigned(troupe, prince, troupe.narrator)
    assert same(troupe, domains.map, troupe.narrator)["editing"] == [
        {"domain_id": domains.domain, "level": "feeding"}
    ]


def test_a_territorys_card_speaks_of_the_players_characters_not_staffs(troupe: Troupe) -> None:
    """Whether they may feed there (#1621), to staff who play a character here too."""
    set_feeding(troupe, feeding="book", territories=True)
    agnes = vampire(troupe, troupe.player, "Agnes", "Toreador")
    vampire(troupe, troupe.assistant, "Sable", "Brujah")
    city = grounds(troupe, agnes)

    theirs = feeds(same(troupe, city, troupe.player))
    assert {n: f["Agnes"] for n, f in theirs.items()} == {
        "Rose Quarter": True,
        "Agnes's Alley": True,
        "Docks": True,
        "Gold Coast": False,
        "Union Square": True,
        "Old Mill": False,
    }
    assert {tuple(f) for f in theirs.values()} == {("Agnes",)}
    # A member with none has no line; and staff's own map is still about Sable.
    assert all(f == {} for f in feeds(same(troupe, city, troupe.narrator)).values())
    own = feeds(read(troupe.assistant, city))
    assert {tuple(f) for f in own.values()} == {("Sable",)}
    assert own["Rose Quarter"] == {"Sable": False}
    # Staff's own view as a player is about Sable too.
    assert feeds(preview(troupe.storyteller, city, troupe.assistant).json()) == own


def test_a_claim_has_the_sect_and_colour_the_player_sees(domains: Domains) -> None:
    """As staff said it, in the troupe's own colour for it (#1628)."""
    troupe = domains.troupe
    drawn(
        troupe,
        domains.map,
        kind="claim",
        claimant="character",
        claimant_id=domains.prince,
        claimant_sect="Anarch",
        name="Lucretia's ground",
    )
    changed = troupe.storyteller.client.put(
        f"/troupes/{troupe.id}/sect-colours", json={"sect": "Anarch", "colour": "#123456"}
    )
    assert changed.status_code == 200, changed.text
    seen = same(troupe, domains.map, domains.other)
    claimant = area_named(seen, "Lucretia's ground")["claimant"]
    assert (claimant["sect"], claimant["colour"]) == ("Anarch", "#123456")


def test_running_staff_are_shown_as_a_player_with_their_characters(domain: Domain) -> None:
    troupe = domain.troupe
    member_character(troupe, troupe.storyteller, "Sable")
    for of in (troupe.storyteller, troupe.assistant, troupe.lead):
        got = preview(troupe.assistant, domain.map, of).json()
        assert names(got) == (PUBLIC_AREAS, PUBLIC_PINS), of.email
        assert got["can_edit"] is False


def test_only_the_troupes_running_staff_see_a_preview(domain: Domain) -> None:
    troupe = domain.troupe
    listing = f"/troupes/{troupe.id}/maps/members"
    for person in (troupe.lead, troupe.storyteller, troupe.assistant, troupe.custodian):
        assert preview(person, domain.map, troupe.player).status_code == 200, person.email
        assert person.client.get(listing).status_code == 200, person.email
    # Members who don't run it, of themselves too.
    for person in (troupe.narrator, troupe.player):
        for of in (troupe.player, domain.other, troupe.narrator):
            assert preview(person, domain.map, of).status_code == 403, person.email
        assert person.client.get(listing).status_code == 403, person.email
    # To anyone else, another troupe's staff among them, it isn't there.
    rival = sign_up(troupe.client_for, "rivalteller")
    elsewhere = troupe.custodian.client.post(
        "/troupes", json={"name": "The Other Court", "lead_handle": rival.handle}
    )
    assert elsewhere.status_code == 201, elsewhere.text
    dormant = sign_up(
        troupe.client_for, "dormant", custodian=True, session=troupe.session, switched_on=False
    )
    for person in (troupe.stranger, rival, dormant):
        assert preview(person, domain.map, troupe.player).status_code == 404, person.email
        assert person.client.get(listing).status_code == 404, person.email
    nobody = troupe.client_for()
    assert nobody.get(f"/maps/{domain.map}/as/{troupe.player.id}").status_code == 401


def test_only_a_member_of_the_troupe_is_previewed(domain: Domain, session: Session) -> None:
    troupe = domain.troupe
    new_character(troupe, troupe.stranger, "Stray")
    # The custodian is no member, whatever they may see.
    for of in (troupe.stranger, troupe.custodian):
        assert preview(troupe.assistant, domain.map, of).status_code == 404, of.email
        assert preview(troupe.custodian, domain.map, of).status_code == 404, of.email
    missing = troupe.assistant.client.get(f"/maps/{domain.map}/as/{uuid.uuid4()}")
    assert missing.status_code == 404
    # A visiting character's player is one.
    playing(troupe, troupe.stranger, "Wanderer")
    assert names(same(troupe, domain.map, troupe.stranger)) == (PUBLIC_AREAS, PUBLIC_PINS)
    # And no longer once their only character has left play.
    session.get_one(Character, uuid.UUID(domain.bella)).status = "retired"
    session.flush()
    assert preview(troupe.assistant, domain.map, domain.other).status_code == 404
    listing = f"/troupes/{troupe.id}/maps/members"
    listed = {m["user_id"] for m in troupe.assistant.client.get(listing).json()}
    assert troupe.stranger.id in listed
    assert domain.other.id not in listed and troupe.custodian.id not in listed


def test_an_archived_troupe_has_no_preview(domain: Domain, session: Session) -> None:
    troupe = domain.troupe
    session.get_one(TroupeRecord, uuid.UUID(troupe.id)).archived_at = datetime.now(UTC)
    session.flush()
    for person in (troupe.lead, troupe.custodian):
        assert preview(person, domain.map, troupe.player).status_code == 404, person.email


def test_the_members_say_who_each_is_and_plays(domain: Domain) -> None:
    troupe = domain.troupe
    member_character(troupe, troupe.player, "Clara")
    playing(troupe, domain.other, "Wanderer")
    listed = troupe.assistant.client.get(f"/troupes/{troupe.id}/maps/members").json()
    by_id = {m["user_id"]: m for m in listed}
    assert by_id.keys() == {
        p.id
        for p in (
            troupe.lead,
            troupe.storyteller,
            troupe.assistant,
            troupe.narrator,
            troupe.player,
            domain.other,
        )
    }

    def characters(person: Person) -> list[tuple[str, bool]]:
        return [(c["name"], c["home"]) for c in by_id[person.id]["characters"]]

    assert characters(troupe.player) == [("Agnes", True), ("Clara", True)]
    assert characters(domain.other) == [("Bella", True), ("Wanderer", False)]
    assert characters(troupe.narrator) == []
    assert (by_id[troupe.lead.id]["role"], by_id[troupe.lead.id]["keeps_maps"]) == (
        "lead_storyteller",
        True,
    )
    assert (by_id[troupe.narrator.id]["role"], by_id[troupe.narrator.id]["keeps_maps"]) == (
        "narrator",
        False,
    )
    assert (by_id[troupe.player.id]["role"], by_id[troupe.player.id]["keeps_maps"]) == (None, False)


def test_nothing_is_changed_through_a_preview(domain: Domain) -> None:
    """It answers only to being read, and gives nobody a say they didn't have."""
    troupe = domain.troupe
    haven = pin_named(read(troupe.player, domain.map), "Agnes's Haven")
    for person in (troupe.assistant, troupe.player):
        for method in ("POST", "PUT", "PATCH", "DELETE"):
            tried = person.client.request(
                method, f"/maps/{domain.map}/as/{troupe.player.id}", json={"x": 0.9, "y": 0.9}
            )
            assert tried.status_code == 405, method
    # Someone else's Haven is no more another player's to move, previewed or not.
    assert preview(troupe.assistant, domain.map, troupe.player).status_code == 200
    moved = domain.other.client.patch(
        f"/maps/{domain.map}/pins/{haven['id']}", json={"x": 0.9, "y": 0.9}
    )
    assert moved.status_code == 404
    assert pin_named(read(troupe.player, domain.map), "Agnes's Haven") == haven


def test_a_picture_in_the_preview_opens_for_staff(troupe: Troupe, kept: Path) -> None:
    member_character(troupe, troupe.player, "Agnes")
    city = made_map(troupe)["id"]
    station = pin_named(
        pinned(troupe, city, label="Central Station", public=True), "Central Station"
    )
    pin_picture(troupe, city, station["id"])
    picture = pin_named(same(troupe, city, troupe.player), "Central Station")["picture"]
    address = f"{picture.removeprefix('/api')}/600.webp"
    assert troupe.assistant.client.get(address).status_code == 200
