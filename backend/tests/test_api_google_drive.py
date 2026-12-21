"""A troupe's Google Drive, and a downtime cycle's archive saved there as a Google Doc
(#1430). Google is a fake here: nothing reaches the real one."""

import json
import re
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx
import httpx2
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import drive_export
from horatio import google_drive as google
from horatio.config import get_settings
from horatio.models import AuditEvent, TroupeDrive
from tests.api_helpers import Person
from tests.test_api_cycle_archive import written_scene
from tests.test_api_responses import Scene

ACCOUNT = "storyteller@example.org"


@dataclass
class FakeGoogle:
    """Google's token, Drive and upload endpoints, as far as Horatio uses them."""

    files: dict[str, dict[str, Any]] = field(default_factory=dict)
    revoked: list[str] = field(default_factory=list)
    calls: list[str] = field(default_factory=list)
    scope: str = google.SCOPE
    issued: int = 0
    made: int = 0

    def __call__(self, request: httpx.Request) -> httpx.Response:
        url = request.url
        self.calls.append(f"{request.method} {url.host}{url.path}")
        if url.host == "oauth2.googleapis.com":
            form = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
            if url.path == "/revoke":
                self.revoked.append(form["token"])
                return httpx.Response(200)
            assert form["client_id"] == "client-id" and form["client_secret"] == "client-secret"
            if form["grant_type"] == "authorization_code":
                assert form["redirect_uri"] == "http://localhost:5173/api/google/callback"
                if form["code"] != "good":
                    return httpx.Response(400, json={"error": "invalid_grant"})
                self.issued += 1
                return httpx.Response(
                    200,
                    json={
                        "access_token": "access",
                        "refresh_token": f"refresh-{self.issued}",
                        "scope": self.scope,
                    },
                )
            if form["refresh_token"] in self.revoked:
                return httpx.Response(400, json={"error": "invalid_grant"})
            return httpx.Response(200, json={"access_token": "access"})
        assert request.headers["authorization"] == "Bearer access"
        if url.path == "/drive/v3/about":
            return httpx.Response(200, json={"user": {"emailAddress": ACCOUNT}})
        if request.method == "POST" and url.path == "/drive/v3/files":
            body = json.loads(request.content)
            assert body["mimeType"] == google.FOLDER_TYPE
            return httpx.Response(200, json=self.add(body["name"], body["mimeType"], []))
        found = re.fullmatch(r"/(?:upload/)?drive/v3/files/([\w-]+)", url.path)
        if found and request.method == "GET":
            file = self.files.get(found.group(1))
            if file is None:
                return httpx.Response(404, json={"error": {"code": 404, "message": "Not found"}})
            return httpx.Response(200, json=self.out(file))
        if url.path == "/upload/drive/v3/files" and request.method == "POST":
            metadata, page = self.parts(request)
            assert metadata["mimeType"] == google.DOC_TYPE
            assert metadata["parents"][0] in self.files
            file = self.add(metadata["name"], metadata["mimeType"], metadata["parents"])
            self.files[file["id"]]["html"] = page
            return httpx.Response(200, json=file)
        if found and request.method == "PATCH":
            file = self.files.get(found.group(1))
            if file is None:
                return httpx.Response(404, json={"error": {"code": 404, "message": "Not found"}})
            metadata, page = self.parts(request)
            file["name"] = metadata["name"]
            file["versions"].append(file["html"])
            file["html"] = page
            return httpx.Response(200, json=self.out(file))
        return httpx.Response(500, json={"error": {"message": f"unexpected {url}"}})

    def add(self, name: str, mime: str, parents: list[str]) -> dict[str, Any]:
        self.made += 1
        file_id = f"file-{self.made}"
        self.files[file_id] = {
            "id": file_id,
            "name": name,
            "mimeType": mime,
            "parents": parents,
            "trashed": False,
            "html": "",
            "versions": [],
        }
        return self.out(self.files[file_id])

    @staticmethod
    def out(file: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": file["id"],
            "name": file["name"],
            "webViewLink": f"https://drive.example/{file['id']}",
            "trashed": file["trashed"],
        }

    @staticmethod
    def parts(request: httpx.Request) -> tuple[dict[str, Any], str]:
        boundary = request.headers["content-type"].split("boundary=")[1]
        pieces = request.content.decode().split(f"--{boundary}")
        metadata = json.loads(pieces[1].split("\r\n\r\n", 1)[1])
        page = pieces[2].split("\r\n\r\n", 1)[1].removesuffix("\r\n")
        assert "text/html" in pieces[2].split("\r\n\r\n", 1)[0]
        return metadata, page

    def docs(self) -> list[dict[str, Any]]:
        return [f for f in self.files.values() if f["mimeType"] == google.DOC_TYPE]

    def folders(self) -> list[dict[str, Any]]:
        return [f for f in self.files.values() if f["mimeType"] == google.FOLDER_TYPE]


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> Iterator[FakeGoogle]:
    settings = get_settings()
    monkeypatch.setattr(settings, "google_client_id", "client-id")
    monkeypatch.setattr(settings, "google_client_secret", "client-secret")
    monkeypatch.setattr(settings, "google_token_key", google.new_key())
    found = FakeGoogle()
    monkeypatch.setattr(google, "transport", httpx.MockTransport(found))
    yield found


@pytest.fixture
def scene(client_for: Callable[[], TestClient], session: Session) -> Scene:
    return written_scene(client_for, session)


def connect(person: Person, troupe_id: str, code: str = "good") -> httpx2.Response:
    started = person.client.post(f"/troupes/{troupe_id}/google-drive/connect")
    assert started.status_code == 200, started.text
    state = parse_qs(urlsplit(started.json()["url"]).query)["state"][0]
    return person.client.get(
        "/google/callback", params={"state": state, "code": code}, follow_redirects=False
    )


def connected(scene: Scene) -> None:
    back = connect(scene.troupe.storyteller, scene.troupe.id)
    assert back.status_code == 303, back.text
    connectors = f"/troupes/{scene.troupe.id}/setup/troupe/connectors"
    assert back.headers["location"] == f"{connectors}?google=connected"


def export(person: Person, scene: Scene, **body: Any) -> httpx2.Response:
    return person.client.post(f"/cycles/{scene.cycle['id']}/google-doc", json=body)


def test_not_set_up_until_the_server_has_all_three_settings(scene: Scene) -> None:
    troupe = scene.troupe
    found = troupe.assistant.client.get(f"/troupes/{troupe.id}/google-drive").json()
    assert found["unavailable"] == "Google Drive isn't set up on this server."
    assert found["needs"] == [] and found["connected"] is False
    assert (
        troupe.storyteller.client.post(f"/troupes/{troupe.id}/google-drive/connect").status_code
        == 409
    )
    custodian = troupe.custodian.client.get(f"/troupes/{troupe.id}/google-drive").json()
    assert custodian["needs"] == list(google.NEEDS)


def test_a_storyteller_connects_the_troupes_google_account(
    scene: Scene, fake: FakeGoogle, session: Session
) -> None:
    troupe = scene.troupe
    started = troupe.storyteller.client.post(f"/troupes/{troupe.id}/google-drive/connect").json()
    query = parse_qs(urlsplit(started["url"]).query)
    # Only the files Horatio makes, and a refresh token every time.
    assert query["scope"] == [google.SCOPE]
    assert query["access_type"] == ["offline"] and query["prompt"] == ["consent"]
    assert query["redirect_uri"] == ["http://localhost:5173/api/google/callback"]

    connected(scene)

    found = troupe.assistant.client.get(f"/troupes/{troupe.id}/google-drive")
    assert found.json() | {"connected_at": None} == {
        "unavailable": None,
        "needs": [],
        "connected": True,
        "account_email": ACCOUNT,
        "folder_name": "Horatio – Lords of the Night",
        "folder_url": "https://drive.example/file-1",
        "connected_by": "storyteller",
        "connected_at": None,
        "can_manage": False,
    }
    assert "refresh" not in found.text
    assert troupe.storyteller.client.get(f"/troupes/{troupe.id}/google-drive").json()["can_manage"]
    # The refresh token is sealed, never stored as Google gave it.
    drive = session.scalars(select(TroupeDrive)).one()
    assert drive.refresh_token is not None and b"refresh-1" not in drive.refresh_token
    assert google.unseal(drive.troupe_id, drive.refresh_token) == "refresh-1"
    assert [f["name"] for f in fake.folders()] == ["Horatio – Lords of the Night"]


def test_only_storytellers_connect_change_or_disconnect_it(scene: Scene, fake: FakeGoogle) -> None:
    troupe = scene.troupe
    assistant = troupe.assistant.client
    assert assistant.post(f"/troupes/{troupe.id}/google-drive/connect").status_code == 403
    connected(scene)
    assert (
        assistant.put(f"/troupes/{troupe.id}/google-drive/folder", json={"name": "X"}).status_code
        == 403
    )
    assert assistant.delete(f"/troupes/{troupe.id}/google-drive").status_code == 403
    for person in (troupe.narrator, troupe.player, troupe.stranger):
        assert person.client.get(f"/troupes/{troupe.id}/google-drive").status_code == 403
        assert export(person, scene).status_code in (403, 404)
        assert person.client.get(f"/cycles/{scene.cycle['id']}/google-doc").status_code in (
            403,
            404,
        )
    # Someone else's link to Google's page is no good to them.
    started = troupe.storyteller.client.post(f"/troupes/{troupe.id}/google-drive/connect").json()
    state = parse_qs(urlsplit(started["url"]).query)["state"][0]
    stolen = troupe.lead.client.get(
        "/google/callback", params={"state": state, "code": "good"}, follow_redirects=False
    )
    assert stolen.status_code == 400


def test_declining_or_unticking_drive_connects_nothing(scene: Scene, fake: FakeGoogle) -> None:
    troupe = scene.troupe
    started = troupe.storyteller.client.post(f"/troupes/{troupe.id}/google-drive/connect").json()
    state = parse_qs(urlsplit(started["url"]).query)["state"][0]
    declined = troupe.storyteller.client.get(
        "/google/callback",
        params={"state": state, "error": "access_denied"},
        follow_redirects=False,
    )
    assert declined.headers["location"].endswith("?google=cancelled")
    fake.scope = "openid"
    unticked = connect(troupe.storyteller, troupe.id)
    assert "wasn%27t+allowed" in unticked.headers["location"]
    assert (
        troupe.storyteller.client.get(f"/troupes/{troupe.id}/google-drive").json()["connected"]
        is False
    )


def test_an_assistant_exports_and_again_updates_the_same_doc(
    scene: Scene, fake: FakeGoogle
) -> None:
    troupe = scene.troupe
    assert export(troupe.assistant, scene).status_code == 409
    connected(scene)

    first = export(troupe.assistant, scene)
    assert first.status_code == 200, first.text
    assert first.json() | {"exported_at": None} == {
        "url": "https://drive.example/file-2",
        "created": True,
        "notes": [],
        "exported_at": None,
    }
    (doc,) = fake.docs()
    assert doc["name"] == "Lords of the Night – October 2026 downtime"
    assert doc["parents"] == ["file-1"]
    assert doc["html"].count("WAITING") == 3
    assert "Æthelflæd’s “gift” — 🦇 *not bold* and # not a heading<br>A second line." in doc["html"]
    assert "2 participants · 4 actions · 1 written · 3 waiting" in doc["html"]

    again = export(troupe.storyteller, scene, include_unanswered=False)
    assert again.json()["created"] is False
    assert again.json()["url"] == "https://drive.example/file-2"
    (doc,) = fake.docs()
    assert len(doc["versions"]) == 1
    assert "3 unanswered actions are left out of this export." in doc["html"]
    assert "WAITING" not in doc["html"]
    last = troupe.assistant.client.get(f"/cycles/{scene.cycle['id']}/google-doc").json()
    assert last["url"] == "https://drive.example/file-2"
    assert last["exported_by"] == "storyteller"


def test_a_deleted_doc_or_folder_is_made_again_and_said(scene: Scene, fake: FakeGoogle) -> None:
    troupe = scene.troupe
    assert troupe.assistant.client.get(f"/cycles/{scene.cycle['id']}/google-doc").json() is None
    connected(scene)
    export(troupe.assistant, scene)
    del fake.files["file-2"]

    remade = export(troupe.assistant, scene).json()
    assert remade["created"] is True and remade["notes"] == [drive_export.NEW_DOC]
    assert remade["url"] == "https://drive.example/file-3"

    fake.files["file-1"]["trashed"] = True
    moved = export(troupe.assistant, scene).json()
    assert moved["created"] is True and moved["notes"] == [drive_export.NEW_FOLDER]
    assert fake.files["file-5"]["parents"] == ["file-4"]
    assert fake.files["file-4"]["name"] == "Horatio – Lords of the Night"

    # A folder a storyteller starts takes the next exports, as new docs.
    folder = troupe.storyteller.client.put(
        f"/troupes/{troupe.id}/google-drive/folder", json={"name": "Archive 2026"}
    )
    assert folder.json()["folder_name"] == "Archive 2026"
    changed = export(troupe.assistant, scene).json()
    assert changed["notes"] == [drive_export.MOVED]
    assert fake.files["file-7"]["parents"] == ["file-6"]


def test_a_connection_taken_back_in_google_says_so(scene: Scene, fake: FakeGoogle) -> None:
    connected(scene)
    fake.revoked.append("refresh-1")
    refused = export(scene.troupe.assistant, scene)
    assert refused.status_code == 409
    assert refused.json()["detail"] == (
        "The Google connection no longer works: a storyteller needs to connect it again."
    )


def test_exporting_changes_nothing_about_the_cycle(scene: Scene, fake: FakeGoogle) -> None:
    troupe = scene.troupe
    cycle_id = scene.cycle["id"]
    connected(scene)

    def state() -> list[Any]:
        return [
            troupe.assistant.client.get(f"/cycles/{cycle_id}").json(),
            troupe.assistant.client.get(f"/cycles/{cycle_id}/responses").json(),
            troupe.assistant.client.get(f"/cycles/{cycle_id}/progress").json(),
            troupe.assistant.client.get(f"/cycles/{cycle_id}/deliveries").json(),
        ]

    before = state()
    assert export(troupe.assistant, scene).status_code == 200
    assert export(troupe.assistant, scene, include_unanswered=False).status_code == 200
    assert state() == before


def test_disconnecting_takes_back_horatios_access(
    scene: Scene, fake: FakeGoogle, session: Session
) -> None:
    troupe = scene.troupe
    connected(scene)
    # Connecting another account takes back the first one's access.
    connect(troupe.lead, troupe.id)
    assert fake.revoked == ["refresh-1"]
    export(troupe.assistant, scene)

    assert troupe.storyteller.client.delete(f"/troupes/{troupe.id}/google-drive").status_code == 204
    assert fake.revoked == ["refresh-1", "refresh-2"]
    assert (
        troupe.assistant.client.get(f"/troupes/{troupe.id}/google-drive").json()["connected"]
        is False
    )
    assert export(troupe.assistant, scene).status_code == 409
    # The docs stay in Drive.
    assert len(fake.docs()) == 1
    logged = [
        e.action
        for e in session.scalars(
            select(AuditEvent)
            .where(
                AuditEvent.action.in_(
                    [
                        "connector.google_connected",
                        "connector.google_disconnected",
                        "downtime.exported",
                    ]
                )
            )
            .order_by(AuditEvent.created_at, AuditEvent.id)
        )
    ]
    assert logged == [
        "connector.google_connected",
        "connector.google_connected",
        "downtime.exported",
        "connector.google_disconnected",
    ]
