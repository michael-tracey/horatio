"""Domain editors (#1542; horatio.domain_editors): characters staff let edit a domain
on the map, its feeding grounds or its border too; what each level allows and refuses;
that an editor sees no more than a player; and that grants end as characters leave
play."""

import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio.config import get_settings
from horatio.models import AuditEvent, Character, DomainEditor, Notification
from horatio.models import Troupe as TroupeRecord
from tests.api_helpers import Person, Troupe, sign_up
from tests.test_api_downtimes import member_character
from tests.test_api_maps import (
    drawn,
    location,
    made_map,
    names,
    pinned,
    read,
    with_haven,
)
from tests.test_api_npc_assignments import assigned, npc
from tests.test_api_pictures import photo
from tests.test_api_sects import choose

# The Prince's domain, and the Baron's barony to the north of it, on a picture map.
PRINCE = [[0.1, 0.4], [0.9, 0.4], [0.9, 0.9], [0.1, 0.9]]
BARONY = [[0.1, 0.05], [0.9, 0.05], [0.9, 0.35], [0.1, 0.35]]
SABBAT = [[0.0, 0.0], [0.05, 0.0], [0.05, 0.05]]


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture
def kept(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    directory = tmp_path / "uploads"
    directory.mkdir()
    monkeypatch.setattr(get_settings(), "upload_dir", str(directory))
    return directory


class Domains:
    """A map with a Prince's domain, a Baron's barony, a secret Sabbat claim and a
    district, and three players: the Prince's, the Baron's, and another with a Haven."""

    def __init__(self, troupe: Troupe, session: Session) -> None:
        record = session.get_one(TroupeRecord, uuid.UUID(troupe.id))
        record.feeding, record.feeding_territories = "book", True
        session.flush()
        self.troupe = troupe
        self.session = session
        self.baron_player = sign_up(troupe.client_for, "baronplayer")
        self.other = sign_up(troupe.client_for, "havenplayer")
        self.prince = member_character(troupe, troupe.player, "Lucretia")
        self.baron = member_character(troupe, self.baron_player, "Jacques")
        self.neighbour = member_character(troupe, self.other, "Hester")
        self.map = made_map(troupe)["id"]
        sect = {"kind": "claim", "claimant": "sect"}
        self.domain = self.area(
            drawn(troupe, self.map, **sect, claimant_name="Camarilla", points=PRINCE),
            "claim",
        )
        self.barony = self.area(
            drawn(
                troupe,
                self.map,
                kind="claim",
                claimant="character",
                claimant_id=self.baron,
                claimant_title="Baron",
                name="The Barony of the Docks",
                public=False,
                points=BARONY,
            ),
            "The Barony of the Docks",
        )
        self.sabbat = self.area(
            drawn(
                troupe,
                self.map,
                **sect,
                claimant_name="Sabbat",
                name="Sabbat ground",
                public=False,
                points=SABBAT,
            ),
            "Sabbat ground",
        )
        self.district = self.area(drawn(troupe, self.map, kind="district", name="Old Town"))
        pinned(troupe, self.map, label="The Secret Lair")
        pinned(troupe, self.map, location_id=with_haven(troupe, self.neighbour))
        pinned(troupe, self.map, location_id=location(troupe, "The Bank"))

    def area(self, seen: dict[str, Any], name: str = "Old Town") -> str:
        if name == "claim":
            return str(next(a["id"] for a in seen["areas"] if a["kind"] == "claim"))
        return str(next(a["id"] for a in seen["areas"] if a["name"] == name))

    def grant(self, domain: str, character: str, level: str, by: Person | None = None) -> Any:
        return (by or self.troupe.storyteller).client.put(
            f"/maps/{self.map}/areas/{domain}/editors/{character}", json={"level": level}
        )

    def granted(self, domain: str, character: str, level: str) -> dict[str, Any]:
        response = self.grant(domain, character, level)
        assert response.status_code == 200, response.text
        return response.json()

    def border(self, person: Person, domain: str, points: list[list[float]]) -> Any:
        return person.client.patch(f"/maps/{self.map}/areas/{domain}", json={"points": points})


@pytest.fixture
def domains(troupe: Troupe, session: Session) -> Domains:
    return Domains(troupe, session)


def editors(seen: dict[str, Any], domain: str) -> list[dict[str, Any]]:
    return next(a for a in seen["areas"] if a["id"] == domain)["editors"]


# --- staff choose them --------------------------------------------------------------------


def test_staff_choose_each_domains_editors_and_their_level(domains: Domains) -> None:
    troupe = domains.troupe
    seen = domains.granted(domains.domain, domains.prince, "feeding")
    assert [(e["name"], e["level"], e["ended_at"]) for e in editors(seen, domains.domain)] == [
        ("Lucretia", "feeding", None)
    ]
    seen = domains.granted(domains.domain, domains.prince, "borders")
    assert [e["level"] for e in editors(seen, domains.domain)] == ["borders"]
    # Per character, not per title: the Baron edits the barony alone.
    seen = domains.granted(domains.barony, domains.baron, "feeding")
    assert [e["name"] for e in editors(seen, domains.barony)] == ["Jacques"]
    assert [e["name"] for e in editors(seen, domains.domain)] == ["Lucretia"]

    # Only for a domain someone holds; not a district.
    assert domains.grant(domains.district, domains.prince, "feeding").status_code == 404
    assert domains.grant(domains.domain, str(uuid.uuid4()), "feeding").status_code == 422
    assert domains.grant(domains.domain, domains.prince, "everything").status_code == 422

    # Only running staff choose.
    for person in (troupe.player, troupe.narrator, domains.baron_player):
        assert domains.grant(domains.domain, domains.baron, "feeding", by=person).status_code == 403

    removed = troupe.storyteller.client.delete(
        f"/maps/{domains.map}/areas/{domains.domain}/editors/{domains.prince}"
    )
    assert removed.status_code == 200, removed.text
    assert editors(removed.json(), domains.domain) == []
    actions = [
        e.action
        for e in domains.session.scalars(
            select(AuditEvent)
            .where(AuditEvent.action.startswith("map.editor"))
            .order_by(AuditEvent.created_at, AuditEvent.id)
        )
    ]
    assert actions == [
        "map.editor_granted",
        "map.editor_changed",
        "map.editor_granted",
        "map.editor_removed",
    ]


def test_players_never_see_who_edits_a_domain(domains: Domains) -> None:
    domains.granted(domains.domain, domains.prince, "feeding")
    for person in (domains.troupe.player, domains.other):
        seen = read(person, domains.map)
        assert all(a["editors"] == [] for a in seen["areas"])
    assert read(domains.other, domains.map)["editing"] == []
    assert read(domains.troupe.player, domains.map)["editing"] == [
        {"domain_id": domains.domain, "level": "feeding"}
    ]


def test_the_sect_on_a_characters_sheet_never_reaches_the_map(domains: Domains) -> None:
    """#1628: the Baron is secretly of another sect. No answer a player or the domain's
    editor reads says so, or that staff have one to say: the claim is grey, as any with
    no sect is, until staff say its sect, and then it is what they said."""
    troupe, baron = domains.troupe, domains.baron_player
    assert choose(baron, domains.baron, "sect", "Nictuku").status_code == 200
    url = f"/maps/{domains.map}/areas/{domains.barony}"
    assert troupe.assistant.client.patch(url, json={"public": True}).status_code == 200
    drawn(troupe, domains.map, kind="claim", claimant="named", claimant_name="Rats", name="Pier")
    domains.granted(domains.barony, domains.baron, "borders")

    def answers(person: Person) -> list[Any]:
        """Everything of the maps the person can read."""
        reads = [
            f"/maps/{domains.map}",
            f"/maps/{domains.map}/characters",
            f"/troupes/{troupe.id}/maps",
            f"/troupes/{troupe.id}/sect-colours",
            f"/troupes/{troupe.id}/characters",
            f"/troupes/{troupe.id}/log",
        ]
        return [person.client.get(path) for path in reads]

    def claimant(person: Person, name: str) -> dict[str, Any]:
        return next(a for a in read(person, domains.map)["areas"] if a["name"] == name)["claimant"]

    for person in (baron, troupe.player, domains.other, troupe.narrator):
        found = answers(person)
        # The palette names every sect, for everyone; the staff's lists aren't theirs.
        texts = [r.text for r in found if not r.request.url.path.endswith("/sect-colours")]
        if person is not troupe.narrator:
            assert [r.status_code for r in found[-2:]] == [403, 403]
            assert not any("Nictuku" in t for t in texts)
        assert "Nictuku" not in found[0].text
        hers, rats = claimant(person, "The Barony of the Docks"), claimant(person, "Pier")
        assert set(hers) == {"kind", "character_id", "name", "title", "sect", "colour"}
        assert (hers["sect"], hers["colour"]) == (rats["sect"], rats["colour"]) == (None, "#7f7f7f")
    # Nor does the answer to an editor's own change, or staff's map: only their form asks
    # the roster, which is staff's.
    assert "Nictuku" not in domains.border(baron, domains.barony, BARONY[::-1]).text
    assert "Nictuku" not in troupe.assistant.client.get(f"/maps/{domains.map}").text

    # An editor doesn't say the sect; staff do, and players see what they said.
    assert baron.client.patch(url, json={"claimant_sect": "Anarch"}).status_code == 403
    assert (
        troupe.assistant.client.patch(url, json={"claimant_sect": "Camarilla"}).status_code == 200
    )
    for person in (baron, troupe.player):
        said = claimant(person, "The Barony of the Docks")
        assert (said["sect"], said["colour"]) == ("Camarilla", "#0578ff")
        assert "Nictuku" not in read_text(person, domains.map)


def read_text(person: Person, map_id: str) -> str:
    return person.client.get(f"/maps/{map_id}").text


# --- what each level allows ---------------------------------------------------------------


MOVED = [[0.05, 0.4], [0.9, 0.4], [0.9, 0.95], [0.05, 0.95]]


def test_only_the_borders_level_moves_the_border(domains: Domains) -> None:
    player = domains.troupe.player
    # No grant: staff keep the domain.
    assert domains.border(player, domains.domain, MOVED).status_code == 403
    domains.granted(domains.domain, domains.prince, "feeding")
    assert domains.border(player, domains.domain, MOVED).status_code == 403
    domains.granted(domains.domain, domains.prince, "borders")
    moved = domains.border(player, domains.domain, MOVED)
    assert moved.status_code == 200, moved.text
    border = next(a for a in moved.json()["areas"] if a["id"] == domains.domain)
    assert border["points"] == MOVED
    # The answer is the map as a player sees it.
    assert moved.json()["can_edit"] is False
    # The border's points only: the claim itself is staff's.
    for change in (
        {"claimant_name": "Anarchs"},
        {"public": False},
        {"ends_on": "2026-12-01"},
        {"notes": "mine now"},
        {"name": "Lucretia's own"},
    ):
        refused = player.client.patch(f"/maps/{domains.map}/areas/{domains.domain}", json=change)
        assert refused.status_code == 403, change


def test_an_editor_touches_no_other_domain_claim_district_or_pin(domains: Domains) -> None:
    troupe = domains.troupe
    domains.granted(domains.domain, domains.prince, "borders")
    domains.granted(domains.barony, domains.baron, "borders")
    for person, other in (
        (troupe.player, domains.barony),
        (domains.baron_player, domains.domain),
        (troupe.player, domains.sabbat),
        (troupe.player, domains.district),
    ):
        assert domains.border(person, other, MOVED).status_code == 403
        assert person.client.delete(f"/maps/{domains.map}/areas/{other}").status_code == 403
    # Nor rubs out their own, or draws a claim or a district.
    assert (
        troupe.player.client.delete(f"/maps/{domains.map}/areas/{domains.domain}").status_code
        == 403
    )
    for kind in ({"kind": "district", "name": "Mine"}, {"kind": "claim", "claimant": "unclaimed"}):
        refused = troupe.player.client.post(
            f"/maps/{domains.map}/areas", json={"points": PRINCE, **kind}
        )
        assert refused.status_code == 403
    staff = read(troupe.assistant, domains.map)
    lair = next(p for p in staff["pins"] if p["name"] == "The Secret Lair")
    moved = troupe.player.client.patch(
        f"/maps/{domains.map}/pins/{lair['id']}", json={"x": 0.2, "y": 0.2}
    )
    assert moved.status_code == 404
    # The Baron moves the barony's border, as the Prince does the domain's.
    assert domains.border(domains.baron_player, domains.barony, BARONY[::-1]).status_code == 200


def test_an_ended_claim_gives_no_tools(domains: Domains) -> None:
    domains.granted(domains.domain, domains.prince, "borders")
    ended = domains.troupe.assistant.client.patch(
        f"/maps/{domains.map}/areas/{domains.domain}", json={"ends_on": "2020-01-01"}
    )
    assert ended.status_code == 200, ended.text
    assert read(domains.troupe.player, domains.map)["editing"] == []
    assert domains.border(domains.troupe.player, domains.domain, MOVED).status_code == 403


# --- what an editor sees ------------------------------------------------------------------


def test_an_editor_sees_no_more_than_a_player_but_their_own_domain(domains: Domains) -> None:
    troupe = domains.troupe
    before = names(read(troupe.player, domains.map))
    domains.granted(domains.domain, domains.prince, "borders")
    domains.granted(domains.barony, domains.baron, "borders")
    prince = read(troupe.player, domains.map)
    assert names(prince) == before
    # The Baron's barony is secret: its editor sees it, and the Prince doesn't; nobody
    # but staff sees the Sabbat's.
    baron = read(domains.baron_player, domains.map)
    assert names(baron)[0] == before[0] | {"The Barony of the Docks"}
    assert "The Barony of the Docks" not in names(prince)[0]
    for seen in (prince, baron):
        areas, pins = names(seen)
        assert "Sabbat ground" not in areas
        assert pins.isdisjoint({"The Secret Lair", "Hester's Haven", "The Bank"})
        assert all(a["notes"] == "" and a["editors"] == [] for a in seen["areas"])
    # Every answer an editor's change gets is the same map.
    moved = domains.border(domains.baron_player, domains.barony, BARONY[::-1]).json()
    assert names(moved) == names(baron)
    # Staff hiding claims leaves the editor their own domain.
    troupe.storyteller.client.patch(f"/maps/{domains.map}", json={"claims_shown": False})
    assert names(read(troupe.player, domains.map))[0] == before[0]


def test_an_editor_sees_a_pins_description_and_picture_as_a_player_does(
    domains: Domains, kept: Path
) -> None:
    """#1549: a private labelled pin's description and picture never reach an editor,
    by the map or by its picture's address; a public one's do, as a player's."""
    troupe = domains.troupe
    domains.granted(domains.domain, domains.prince, "borders")
    staff = read(troupe.assistant, domains.map)
    lair = next(p for p in staff["pins"] if p["name"] == "The Secret Lair")
    url = f"/maps/{domains.map}/pins/{lair['id']}"
    described = troupe.assistant.client.patch(url, json={"description": "Under the bridge"})
    assert described.status_code == 200, described.text
    up = troupe.assistant.client.post(
        f"{url}/picture", files={"file": ("lair.jpg", photo(), "image/jpeg")}
    )
    assert up.status_code == 200, up.text
    picture = next(p for p in up.json()["pins"] if p["id"] == lair["id"])["picture"]
    address = f"{picture.removeprefix('/api')}/600.webp"

    seen = troupe.player.client.get(f"/maps/{domains.map}")
    assert "Under the bridge" not in seen.text and picture not in seen.text
    assert troupe.player.client.get(address).status_code == 404
    # Nor may they give it one.
    assert troupe.player.client.delete(f"{url}/picture").status_code == 403

    troupe.assistant.client.patch(url, json={"public": True})
    theirs = next(p for p in read(troupe.player, domains.map)["pins"] if p["id"] == lair["id"])
    assert (theirs["description"], theirs["picture"]) == ("Under the bridge", picture)
    assert troupe.player.client.get(address).status_code == 200


def test_the_character_list_is_names_only_and_for_editors(
    domains: Domains, session: Session
) -> None:
    troupe = domains.troupe
    url = f"/maps/{domains.map}/characters"
    assert troupe.player.client.get(url).status_code == 403
    domains.granted(domains.domain, domains.prince, "feeding")
    got = troupe.player.client.get(url)
    assert got.status_code == 200, got.text
    assert {c["name"] for c in got.json()} == {"Lucretia", "Jacques", "Hester"}
    assert all(set(c) == {"id", "name", "kind"} for c in got.json())
    assert troupe.storyteller.client.get(url).status_code == 200
    assert domains.other.client.get(url).status_code == 403
    assert troupe.stranger.client.get(url).status_code == 404


# --- an NPC's editor ----------------------------------------------------------------------


def test_an_npcs_editor_is_who_it_is_assigned_to(domains: Domains) -> None:
    troupe = domains.troupe
    prince = npc(troupe, "Prince Vasquez")
    domains.granted(domains.domain, prince, "borders")
    assert read(troupe.narrator, domains.map)["editing"] == []
    assigned(troupe, prince, troupe.narrator)
    assert read(troupe.narrator, domains.map)["editing"] == [
        {"domain_id": domains.domain, "level": "borders"}
    ]
    assert domains.border(troupe.narrator, domains.domain, MOVED).status_code == 200


# --- staff are told -----------------------------------------------------------------------


def test_staff_are_told_of_an_editors_changes_gathered(domains: Domains, session: Session) -> None:
    troupe = domains.troupe
    domains.granted(domains.domain, domains.prince, "borders")
    for points in (MOVED, PRINCE, MOVED):
        assert domains.border(troupe.player, domains.domain, points).status_code == 200
    notices = list(
        session.scalars(
            select(Notification).where(
                Notification.kind == "map.domain_edited",
                Notification.user_id == uuid.UUID(troupe.storyteller.id),
            )
        )
    )
    assert [n.summary for n in notices] == [
        "Lucretia changed Camarilla on the map The city: moved its border."
    ]
    assert notices[0].link == f"/troupes/{troupe.id}/map?map={domains.map}"
    logged = session.scalars(
        select(AuditEvent).where(AuditEvent.action == "map.domain_edited")
    ).all()
    assert len(logged) == 3
    # The player isn't told of their own change.
    assert not session.scalars(
        select(Notification)
        .where(Notification.user_id == uuid.UUID(troupe.player.id))
        .where(Notification.kind == "map.domain_edited")
    ).all()


# --- leaving play -------------------------------------------------------------------------


def test_a_character_who_leaves_play_loses_its_grants(domains: Domains, session: Session) -> None:
    troupe = domains.troupe
    domains.granted(domains.domain, domains.prince, "borders")
    domains.granted(domains.barony, domains.baron, "feeding")
    retired = troupe.player.client.post(f"/characters/{domains.prince}/retire")
    assert retired.status_code == 200, retired.text
    left = domains.baron_player.client.delete(f"/characters/{domains.baron}/troupes/{troupe.id}")
    assert left.status_code == 204, left.text

    seen = read(troupe.assistant, domains.map)
    ended = {
        e["name"]: e["ended_why"]
        for d in (domains.domain, domains.barony)
        for e in editors(seen, d)
        if e["ended_at"]
    }
    assert ended == {"Lucretia": "retired", "Jacques": "left the troupe"}
    told = session.scalars(
        select(Notification.summary).where(
            Notification.kind == "map.editor_ended",
            Notification.user_id == uuid.UUID(troupe.storyteller.id),
        )
    ).all()
    assert sorted(told) == [
        "Jacques no longer edits The Barony of the Docks on the map The city: left the troupe.",
        "Lucretia no longer edits Camarilla on the map The city: retired.",
    ]
    # Given again, it holds again.
    rows = session.scalars(select(DomainEditor)).all()
    assert all(r.ended_at is not None for r in rows)


def test_a_grant_is_asked_again_on_every_request(domains: Domains, session: Session) -> None:
    """A backstop: a character no longer in play gives no tools, whatever its grant."""
    domains.granted(domains.domain, domains.prince, "borders")
    session.get_one(Character, uuid.UUID(domains.prince)).status = "retired"
    session.flush()
    assert domains.border(domains.troupe.player, domains.domain, MOVED).status_code in (403, 404)


def test_edit_my_domain_is_offered_on_the_map_that_holds_it(domains: Domains) -> None:
    troupe = domains.troupe
    other = made_map(troupe, "The suburbs")["id"]
    claim = drawn(troupe, other, kind="claim", claimant="sect", claimant_name="Anarchs")
    suburb = next(a["id"] for a in claim["areas"] if a["kind"] == "claim")
    response = troupe.storyteller.client.put(
        f"/maps/{other}/areas/{suburb}/editors/{domains.prince}", json={"level": "feeding"}
    )
    assert response.status_code == 200, response.text
    assert read(troupe.player, domains.map)["editing"] == []
    assert read(troupe.player, other)["editing"] == [{"domain_id": suburb, "level": "feeding"}]


# --- the feeding grounds level ------------------------------------------------------------

INSIDE = [[0.2, 0.5], [0.4, 0.5], [0.4, 0.7], [0.2, 0.7]]
OUTSIDE = [[0.2, 0.3], [0.4, 0.3], [0.4, 0.7], [0.2, 0.7]]


def proclaim(domains: Domains, person: Person, domain: str | None, **body: Any) -> Any:
    return person.client.post(
        f"/maps/{domains.map}/areas",
        json={
            "kind": "territory",
            "points": INSIDE,
            "domain_id": domain,
            "new_territory": {"name": "Rose Quarter"},
            **body,
        },
    )


def territory(seen: dict[str, Any], name: str) -> dict[str, Any]:
    return next(a for a in seen["areas"] if a["kind"] == "territory" and a["name"] == name)


def test_a_feeding_grounds_editor_proclaims_territories_inside_their_border(
    domains: Domains,
) -> None:
    player = domains.troupe.player
    # No grant: staff's.
    assert proclaim(domains, player, domains.domain).status_code == 403
    domains.granted(domains.domain, domains.prince, "feeding")
    made = proclaim(domains, player, domains.domain, holder={"kind": "clan", "clan": "Toreador"})
    assert made.status_code == 201, made.text
    rose = territory(made.json(), "Rose Quarter")
    assert rose["domain_id"] == domains.domain
    assert rose["holder"]["kind"] == "clan" and rose["holder"]["clan"] == "Toreador"

    # A personal domain, and the Rack.
    url = f"/maps/{domains.map}/areas/{rose['id']}"
    mine = player.client.patch(
        url, json={"holder": {"kind": "character", "character_id": domains.prince}}
    )
    assert mine.status_code == 200, mine.text
    assert territory(mine.json(), "Rose Quarter")["holder"]["character_id"] == domains.prince
    rack = proclaim(
        domains,
        player,
        domains.domain,
        new_territory={"name": "Union Market"},
        points=[[0.5, 0.5], [0.7, 0.5], [0.7, 0.7]],
        holder={"kind": "rack"},
    )
    assert rack.status_code == 201, rack.text

    # Moved inside the border, yes; reaching outside it, refused with the reason.
    moved = player.client.patch(url, json={"points": [[0.2, 0.6], [0.4, 0.6], [0.4, 0.8]]})
    assert moved.status_code == 200, moved.text
    outside = player.client.patch(url, json={"points": OUTSIDE})
    assert outside.status_code == 422
    assert "outside the border" in outside.json()["detail"]
    reaching = proclaim(
        domains, player, domains.domain, new_territory={"name": "Far Wharf"}, points=OUTSIDE
    )
    assert reaching.status_code == 422, reaching.text

    # Revoked, and put back: Undo.
    assert player.client.patch(url, json={"revoked": True}).status_code == 200
    assert player.client.patch(url, json={"revoked": False}).status_code == 200


def test_a_feeding_grounds_editor_keeps_to_their_own_domain(domains: Domains) -> None:
    troupe = domains.troupe
    player = troupe.player
    domains.granted(domains.domain, domains.prince, "feeding")
    domains.granted(domains.barony, domains.baron, "feeding")
    # Not in another's domain, nor in none, nor a territory staff drew there.
    assert proclaim(domains, player, domains.barony, points=BARONY).status_code == 403
    assert proclaim(domains, player, None).status_code == 403
    theirs = proclaim(
        domains,
        domains.baron_player,
        domains.barony,
        new_territory={"name": "Dockside"},
        points=[[0.2, 0.1], [0.4, 0.1], [0.4, 0.3]],
    )
    assert theirs.status_code == 201, theirs.text
    docks = territory(theirs.json(), "Dockside")
    url = f"/maps/{domains.map}/areas/{docks['id']}"
    for change in (
        {"points": INSIDE},
        {"holder": {"kind": "rack"}},
        {"revoked": True},
        {"domain_id": domains.domain},
    ):
        assert player.client.patch(url, json=change).status_code == 403, change
    assert player.client.delete(url).status_code == 403
    # The barony is secret: the Prince never learns the territory is in it.
    assert territory(read(player, domains.map), "Dockside")["domain_id"] is None
    # Their own: not moved out of their domain, nor given notes, a size or words.
    made = proclaim(domains, player, domains.domain)
    rose = territory(made.json(), "Rose Quarter")
    mine = f"/maps/{domains.map}/areas/{rose['id']}"
    for change in (
        {"domain_id": None},
        {"domain_id": domains.barony},
        {"notes": "mine"},
        {"holder": {"kind": "named", "held_by": "My pack"}},
        {"territory": {"name": "Rose Quarter", "size": "large", "area": ""}},
        {"territory": {"name": "Prince's Row", "size": "small", "area": ""}},
        {
            "holder": {"kind": "rack"},
            "territory": {"name": "Rose Quarter", "size": "small", "area": "By the wall"},
        },
    ):
        assert player.client.patch(mine, json=change).status_code == 403, change
    kept = territory(read(player, domains.map), "Rose Quarter")
    assert (kept["territory"]["size"], kept["territory"]["area"]) == ("small", "")
    assert kept["holder"] == rose["holder"]
    assert player.client.delete(mine).status_code == 403
    assert (
        proclaim(domains, player, domains.domain, new_territory={"name": "Big", "size": "large"})
    ).status_code == 403
    # Nor a territory already on the list.
    assert (
        proclaim(
            domains, player, domains.domain, new_territory=None, territory_id=rose["territory_id"]
        )
    ).status_code == 403


def test_a_border_move_that_would_strand_a_territory_is_refused(domains: Domains) -> None:
    player = domains.troupe.player
    domains.granted(domains.domain, domains.prince, "borders")
    assert proclaim(domains, player, domains.domain).status_code == 201
    shrunk = [[0.5, 0.4], [0.9, 0.4], [0.9, 0.9], [0.5, 0.9]]
    refused = domains.border(player, domains.domain, shrunk)
    assert refused.status_code == 422
    assert "Rose Quarter" in refused.json()["detail"]


def test_staff_are_told_what_an_editor_proclaims(domains: Domains, session: Session) -> None:
    troupe = domains.troupe
    domains.granted(domains.domain, domains.prince, "feeding")
    proclaim(domains, troupe.player, domains.domain, holder={"kind": "clan", "clan": "Toreador"})
    told = session.scalars(
        select(Notification.summary).where(
            Notification.kind == "map.domain_edited",
            Notification.user_id == uuid.UUID(troupe.storyteller.id),
        )
    ).all()
    assert told == [
        "Lucretia changed Camarilla on the map The city: drew Rose Quarter, held by the Toreador."
    ]
