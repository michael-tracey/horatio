"""A downtime cycle's archive (#1430): its print view's data and its Markdown download,
for running staff only, with unanswered actions marked or counted, and nothing about
the cycle changed by exporting it."""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import cycle_archive
from horatio.models import AuditEvent
from tests.api_helpers import Person, Troupe
from tests.test_api_downtimes import member_character
from tests.test_api_responses import Scene

UNICODE = "Æthelflæd’s “gift” — 🦇 *not bold* and # not a heading"
WRITTEN = f"{UNICODE}\nA second line.\n\n1. Still not a list."


@pytest.fixture
def scene(client_for: Callable[[], TestClient], session: Session) -> Scene:
    return written_scene(client_for, session)


def written_scene(client_for: Callable[[], TestClient], session: Session) -> Scene:
    """Agnes's downtime submitted, one response written in awkward Unicode, three
    waiting; and Zoë, added to the cycle, who submitted nothing."""
    found = Scene(Troupe(client_for, session))
    troupe = found.troupe
    zoe = member_character(troupe, troupe.player, "Zoë")
    added = troupe.storyteller.client.post(
        f"/cycles/{found.cycle['id']}/participants", json={"character_id": zoe}
    )
    assert added.status_code == 201, added.text
    written = troupe.assistant.client.put(
        f"/responses/{found.response_for('Patrol the park')['id']}",
        json={"body": WRITTEN},
    )
    assert written.status_code == 200, written.text
    return found


def archive(person: Person, scene: Scene, **params: Any) -> Any:
    return person.client.get(f"/cycles/{scene.cycle['id']}/archive", params=params)


def markdown(person: Person, scene: Scene, **params: Any) -> Any:
    return person.client.get(f"/cycles/{scene.cycle['id']}/archive/markdown", params=params)


def test_running_staff_export_and_no_one_else(scene: Scene) -> None:
    troupe = scene.troupe
    for person in (troupe.lead, troupe.storyteller, troupe.assistant):
        assert archive(person, scene).status_code == 200
        assert markdown(person, scene).status_code == 200
    # Narrators answer only what is theirs, and players and strangers see no staff archive.
    for person in (troupe.narrator, troupe.player, troupe.stranger):
        assert archive(person, scene).status_code in (403, 404)
        assert markdown(person, scene).status_code in (403, 404)


def test_unanswered_actions_are_in_it_marked_waiting(scene: Scene) -> None:
    found = archive(scene.troupe.assistant, scene).json()

    assert found["troupe"] == "Lords of the Night"
    assert found["cycle"] == "October 2026"
    assert found["status"] == "open"
    assert found["include_unanswered"] is True
    assert (found["participants"], found["actions"], found["written"], found["waiting"]) == (
        2,
        4,
        1,
        3,
    )
    assert found["left_out"] == 0
    agnes, zoe = found["characters"]
    assert agnes["name"] == "Agnes" and agnes["submitted"] and agnes["left_out"] == 0
    assert [(a["question"], a["answer"], a["response"]) for a in agnes["actions"]] == [
        ("Downtime action", "Feed at the docks", None),
        ("Downtime action", "Patrol the park", WRITTEN),
        ("Elite influence action", "Lean on the mayor", None),
        ("Nominations?", "Vera, for courtesy", None),
    ]
    assert agnes["actions"][3]["label"] == "Question"
    assert zoe == {
        "name": "Zoë",
        "npc": False,
        "submitted": False,
        "late": False,
        "actions": [],
        "left_out": 0,
    }

    text = markdown(scene.troupe.assistant, scene).text
    assert text.count("**Response: Waiting**") == 3
    assert "2 participants · 4 actions · 1 written · 3 waiting" in text
    assert "left out" not in text
    assert "*No downtime submitted.*" in text


def test_leaving_unanswered_actions_out_says_how_many(scene: Scene) -> None:
    found = archive(scene.troupe.storyteller, scene, include_unanswered=False).json()

    assert found["include_unanswered"] is False
    # The summary still counts every action; the header says what was left out.
    assert (found["actions"], found["written"], found["waiting"], found["left_out"]) == (4, 1, 3, 3)
    agnes = found["characters"][0]
    assert [a["answer"] for a in agnes["actions"]] == ["Patrol the park"]
    assert agnes["left_out"] == 3

    text = markdown(scene.troupe.storyteller, scene, include_unanswered="false").text
    assert "> **3 unanswered actions are left out of this export.**" in text
    assert "*3 unanswered actions left out.*" in text
    assert "Waiting" not in text.replace("3 waiting", "")


def test_markdown_escapes_and_keeps_unicode(scene: Scene) -> None:
    response = markdown(scene.troupe.assistant, scene)

    assert response.headers["content-type"] == "text/markdown; charset=utf-8"
    assert response.headers["content-disposition"] == (
        'attachment; filename="lords-of-the-night-october-2026-downtime.md"'
    )
    text = response.content.decode("utf-8")
    assert text.startswith("# Lords of the Night: October 2026\n")
    assert "## Zoë" in text
    # Each line break kept, a blank line still a new paragraph, and nothing in the
    # player's or storyteller's words read as Markdown.
    assert (
        "Æthelflæd’s “gift” — 🦇 \\*not bold\\* and # not a heading\\\nA second line.\n\n"
        "1\\. Still not a list."
    ) in text


def test_exporting_changes_nothing_about_the_cycle(scene: Scene, session: Session) -> None:
    troupe = scene.troupe
    cycle_id = scene.cycle["id"]

    def state() -> list[Any]:
        return [
            troupe.assistant.client.get(f"/cycles/{cycle_id}").json(),
            troupe.assistant.client.get(f"/cycles/{cycle_id}/responses").json(),
            troupe.assistant.client.get(f"/cycles/{cycle_id}/progress").json(),
            troupe.assistant.client.get(f"/cycles/{cycle_id}/deliveries").json(),
        ]

    before = state()
    assert archive(troupe.assistant, scene).status_code == 200
    assert markdown(troupe.assistant, scene).status_code == 200
    assert markdown(troupe.assistant, scene, include_unanswered=False).status_code == 200
    assert state() == before

    # The downloads go in the troupe's log; reading the print view doesn't.
    logged = session.scalars(
        select(AuditEvent)
        .where(AuditEvent.action == "downtime.exported")
        .order_by(AuditEvent.created_at, AuditEvent.id)
    ).all()
    assert [(e.data["format"], e.data["left_out"]) for e in logged] == [
        ("Markdown", 0),
        ("Markdown", 3),
    ]


@pytest.mark.parametrize(
    ("line", "escaped"),
    [
        ("plain words", "plain words"),
        ("# not a heading", "\\# not a heading"),
        ("> not a quote", "\\> not a quote"),
        ("- not a list", "\\- not a list"),
        ("+ nor this", "\\+ nor this"),
        ("12. nor this", "12\\. nor this"),
        ("3) nor this", "3\\) nor this"),
        ("=====", "\\====="),
        ("a_b *c* `d` [e](f)", "a\\_b \\*c\\* \\`d\\` \\[e\\](f)"),
        ("<g> h|i ~j~", "\\<g\\> h\\|i \\~j\\~"),
        ("back\\slash", "back\\\\slash"),
        ("R&D &amp; &#169;", "R&D \\&amp; \\&#169;"),
        ("    indented", "indented"),
    ],
)
def test_escape(line: str, escaped: str) -> None:
    assert cycle_archive.escape(line) == escaped


def test_file_name_falls_back_when_nothing_is_left() -> None:
    assert cycle_archive.file_name("Ночь", "🦇", "md") == "cycle-downtime.md"
