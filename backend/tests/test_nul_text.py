"""A NUL character in a request's text is refused with a 422, wherever it would go
(#1294): PostgreSQL text can't hold one, so it used to fail on saving with a 500."""

from collections.abc import Callable

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy.orm import Session

from tests.api_helpers import Troupe
from tests.test_api_bonds import Scene


@pytest.fixture
def scene(client_for: Callable[[], TestClient], session: Session) -> Scene:
    return Scene(Troupe(client_for, session))


def refused(response: Response) -> None:
    assert response.status_code == 422, response.text
    assert response.json() == {"detail": "Text can't contain the NUL character (U+0000)."}


def title(scene: Scene, name: str) -> Response:
    return scene.troupe.assistant.client.post(
        f"/troupes/{scene.troupe.id}/titles", json={"name": name, "sect": None, "status": []}
    )


def test_a_nul_in_a_json_body_is_refused(scene: Scene) -> None:
    refused(title(scene, "Keeper\u0000of Elysium"))
    vaulderie = scene.troupe.storyteller.client.post(
        f"/troupes/{scene.troupe.id}/vaulderies",
        json={
            "night": "2026-10-03",
            "participants": [{"name": "A\u0000B"}, {"character_id": scene.vidal}],
            "source": "game",
        },
    )
    refused(vaulderie)
    # Deep in the body, and in a key.
    refused(
        scene.troupe.storyteller.client.post(
            f"/troupes/{scene.troupe.id}/vaulderies",
            json={"night": "2026-10-03", "participants": [{"name\u0000": "A"}]},
        )
    )


def test_a_nul_in_a_path_or_query_is_refused(client_for: Callable[[], TestClient]) -> None:
    anyone = client_for()
    refused(anyone.get("/blog/public/articles/a%00b"))
    refused(anyone.get("/public/troupes", params={"name": "Lords\u0000"}))


def test_text_that_only_spells_out_the_escape_is_kept(scene: Scene) -> None:
    made = title(scene, "Keeper of C:\\u0000")
    assert made.status_code == 201, made.text
    assert "Keeper of C:\\u0000" in {t["name"] for t in made.json()["titles"]}
    assert (
        scene.troupe.client_for().get("/public/troupes", params={"name": "Lords"}).status_code
        == 200
    )
