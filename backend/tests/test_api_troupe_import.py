"""Importing characters by the batch (issue #567): a troupe's staff bring in a troupe's
export, matching player characters to their players, and an NPC's equipment with it
(issues #1100, #1130), and a player imports the .zip of their characters."""

import io
import json
import zipfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from tests.api_helpers import Person, Troupe, backstory_optional, sign_up
from tests.test_api_character_backup import built, exported, sheet
from tests.test_api_downtimes import member_character
from tests.test_api_npc_gifts import built as npc
from tests.test_api_pictures import kept, photo, upload  # noqa: F401
from tests.test_api_play_stock import stock_npc
from tests.test_api_titles_by_sect import give, listed
from tests.test_api_troupe_equipment import DAGGER, RIFLE, given

pytestmark = pytest.mark.usefixtures("without_bank")


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture
def other(troupe: Troupe, session: Session) -> str:
    """A second troupe, led by the first's storyteller, to import into."""
    made = troupe.custodian.client.post(
        "/troupes", json={"name": "Court of Echoes", "lead_handle": troupe.storyteller.handle}
    )
    assert made.status_code == 201, made.text
    troupe_id: str = made.json()["id"]
    backstory_optional(session, troupe_id)
    return troupe_id


def troupe_zip(troupe: Troupe, **params: Any) -> bytes:
    response = troupe.storyteller.client.get(
        f"/troupes/{troupe.id}/character-backups", params=params
    )
    assert response.status_code == 200, response.text
    return response.content


def rezip(content: bytes, change: Callable[[str, dict[str, Any]], None]) -> bytes:
    """The zip with each character file changed by `change`."""
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(content)) as source, zipfile.ZipFile(out, "w") as target:
        for name in source.namelist():
            data = source.read(name)
            if name.endswith(".horatio-character.json"):
                document = json.loads(data)
                change(name, document)
                data = json.dumps(document).encode()
            target.writestr(name, data)
    return out.getvalue()


def post(
    person: Person,
    path: str,
    content: bytes,
    name: str = "backup.zip",
    **form: Any,
) -> Any:
    data = {k: json.dumps(v) if not isinstance(v, str) else v for k, v in form.items()}
    return person.client.post(
        path, files=[("files", (name, content, "application/zip"))], data=data
    )


def keyed(content: bytes, by_name: dict[str, Any]) -> dict[str, Any]:
    """What staff chose, by each file's key in the zip rather than its character's name."""
    keys: dict[str, str] = {}
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        for name in archive.namelist():
            try:
                keys[json.loads(archive.read(name))["character"]["name"]] = name
            except (ValueError, KeyError, TypeError):
                continue
    return {keys[name]: decision for name, decision in by_name.items()}


def review(person: Person, troupe_id: str, content: bytes, **decisions: Any) -> dict[str, Any]:
    response = post(
        person,
        f"/troupes/{troupe_id}/character-imports/review",
        content,
        decisions=keyed(content, decisions),
    )
    assert response.status_code == 200, response.text
    return response.json()


def run(person: Person, troupe_id: str, content: bytes, **decisions: Any) -> Any:
    return post(
        person,
        f"/troupes/{troupe_id}/character-imports",
        content,
        decisions=keyed(content, decisions),
    )


def by_name(found: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {e["name"]: e for e in found["entries"]}


def characters_of(person: Person, troupe_id: str) -> list[tuple[str, str]]:
    roster = person.client.get(f"/troupes/{troupe_id}/characters")
    assert roster.status_code == 200, roster.text
    return sorted((e["character_name"], e["kind"]) for e in roster.json())


def test_a_troupes_export_comes_into_another_troupe(troupe: Troupe, other: str) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    lucien = npc(troupe, "Lucien")
    content = troupe_zip(troupe)

    found = review(troupe.storyteller, other, content)

    entries = by_name(found)
    assert found["can_give"] is True
    assert entries["Lucien"]["outcome"] == "new"
    assert entries["Lucien"]["kind"] == "npc"
    # Matched by the handle in the file, and given to them at once.
    assert entries["Agnes"]["outcome"] == "given"
    assert entries["Agnes"]["matched_by"] == "handle"
    assert entries["Agnes"]["player"]["handle"] == troupe.player.handle
    assert entries["Agnes"]["file_player"] == f"@{troupe.player.handle} (player)"
    assert entries["Agnes"]["review"]["parts"]
    # The review saved nothing.
    assert characters_of(troupe.storyteller, other) == []

    done = run(troupe.storyteller, other, content, Agnes={})
    assert done.status_code == 201, done.text
    entries = by_name(done.json())
    copy = entries["Agnes"]["character_id"]
    character = troupe.player.client.get(f"/characters/{copy}").json()
    assert (character["player_id"], character["home_troupe_id"]) == (troupe.player.id, other)
    assert character["kind"] == "pc"
    assert sheet(troupe.player, copy) == sheet(troupe.player, agnes)
    new_npc = entries["Lucien"]["character_id"]
    assert sheet(troupe.storyteller, new_npc) == sheet(troupe.storyteller, lucien)
    assert characters_of(troupe.storyteller, other) == [("Agnes", "pc"), ("Lucien", "npc")]
    log = troupe.storyteller.client.get(f"/troupes/{other}/log").json()
    assert any(e["action"] == "npc.imported_from_backup" and "Lucien" in e["message"] for e in log)


def test_unspent_xp_carries_over_only_as_staff_choose(troupe: Troupe, other: str) -> None:
    member_character(troupe, troupe.player, "Agnes")

    def banked(_: str, document: dict[str, Any]) -> None:
        document["xp"].append(
            {"kind": "award", "amount": 12, "reason": "Game night", "on": "2026-10-01"}
        )

    before = by_name(review(troupe.storyteller, other, troupe_zip(troupe)))["Agnes"]["unspent"]
    content = rezip(troupe_zip(troupe), banked)
    found = by_name(review(troupe.storyteller, other, content))
    assert (found["Agnes"]["unspent"], found["Agnes"]["carried_xp"]) == (before + 12, 0)

    done = run(troupe.storyteller, other, content, Agnes={"carried_xp": 10})
    assert done.status_code == 201, done.text
    copy = by_name(done.json())["Agnes"]["character_id"]
    lines = troupe.player.client.get(f"/characters/{copy}/xp").json()
    carried = [e for e in lines if e["reason"].startswith("Unspent XP carried over")]
    assert [e["amount"] for e in carried] == [10]


def test_a_player_is_found_by_email_and_staff_can_choose_another(
    troupe: Troupe, other: str, client_for: Callable[[], TestClient]
) -> None:
    member_character(troupe, troupe.player, "Agnes")
    member_character(troupe, troupe.stranger, "Bertrand")
    newcomer = sign_up(client_for, "newcomer")

    def renamed(_: str, document: dict[str, Any]) -> None:
        # Another Horatio's handles: only the email finds Agnes's player here.
        if document["character"]["name"] == "Agnes":
            document["player"]["handle"] = "someone_else_entirely"
        else:
            document["player"] = {"handle": "nobody_by_this_name", "email": None, "name": ""}

    content = rezip(troupe_zip(troupe, emails=True), renamed)
    found = by_name(review(troupe.storyteller, other, content))
    assert (found["Agnes"]["outcome"], found["Agnes"]["matched_by"]) == ("given", "email")
    # Found by neither, it is held as an NPC to give later.
    assert (found["Bertrand"]["outcome"], found["Bertrand"]["player"]) == ("held", None)

    chosen = by_name(
        review(
            troupe.storyteller,
            other,
            content,
            Agnes={"player": ""},
            Bertrand={"player": newcomer.handle},
        )
    )
    assert chosen["Agnes"]["outcome"] == "held"
    assert (chosen["Bertrand"]["outcome"], chosen["Bertrand"]["matched_by"]) == (
        "given",
        "chosen",
    )
    unknown = by_name(review(troupe.storyteller, other, content, Agnes={"player": "no_such_one"}))
    assert unknown["Agnes"]["outcome"] == "cannot"
    assert unknown["Agnes"]["problem"] == "Nobody has the handle no_such_one."


def test_a_character_with_the_name_of_one_here_waits_for_staff_to_choose(
    troupe: Troupe,
) -> None:
    lucien = npc(troupe, "Lucien")
    content = troupe_zip(troupe, which="npcs")

    found = by_name(review(troupe.storyteller, troupe.id, content))
    assert found["Lucien"]["outcome"] == "undecided"
    assert found["Lucien"]["duplicate"]["character_id"] == lucien
    assert found["Lucien"]["can_replace"] is True
    refused = run(troupe.storyteller, troupe.id, content)
    assert refused.status_code == 409
    assert "Lucien" in refused.json()["detail"]

    assert by_name(review(troupe.storyteller, troupe.id, content, Lucien={"choice": "skip"}))[
        "Lucien"
    ]["outcome"] == ("skipped")

    # Replaced, the NPC stays itself, its sheet as the file has it.
    changed = troupe.storyteller.client.put(
        f"/characters/{lucien}/npc/ratings",
        json={"category": "skills", "name": "Occult", "rating": 3},
    )
    assert changed.status_code == 200, changed.text
    done = run(troupe.storyteller, troupe.id, content, Lucien={"choice": "replace"})
    assert done.status_code == 201, done.text
    assert by_name(done.json())["Lucien"]["outcome"] == "replaced"
    assert by_name(done.json())["Lucien"]["character_id"] == lucien
    assert "Occult" not in [t[1] for t in sheet(troupe.storyteller, lucien)]

    copied = run(troupe.storyteller, troupe.id, content, Lucien={"choice": "copy"})
    assert copied.status_code == 201, copied.text
    assert characters_of(troupe.storyteller, troupe.id) == [("Lucien", "npc"), ("Lucien", "npc")]


def test_a_players_character_here_is_never_replaced(troupe: Troupe) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    content = troupe_zip(troupe, which="pcs")

    found = by_name(review(troupe.storyteller, troupe.id, content))
    assert found["Agnes"]["duplicate"]["character_id"] == agnes
    assert found["Agnes"]["can_replace"] is False
    # Asked to, it still waits to be skipped or copied.
    replace = by_name(review(troupe.storyteller, troupe.id, content, Agnes={"choice": "replace"}))
    assert replace["Agnes"]["outcome"] == "undecided"


def items_here(person: Person, troupe_id: str, character_id: str) -> list[tuple[str, str]]:
    response = person.client.get(
        f"/troupes/{troupe_id}/equipment", params={"character_id": character_id}
    )
    assert response.status_code == 200, response.text
    return sorted((i["name"], i["id"]) for i in response.json()["items"])


def equipment_review(entry: dict[str, Any]) -> list[tuple[str, str, str | None]]:
    parts = entry["review"]["parts"]
    return [
        (i["label"], i["status"], i["reason"])
        for p in parts
        if p["key"] == "equipment"
        for i in p["items"]
    ]


def test_a_sheeted_npcs_equipment_comes_in_and_is_never_doubled(troupe: Troupe, other: str) -> None:
    lucien = npc(troupe, "Lucien")
    given(troupe, lucien, **DAGGER)
    given(troupe, lucien, **RIFLE)
    agnes = member_character(troupe, troupe.player, "Agnes")
    given(troupe, agnes, **DAGGER)
    content = troupe_zip(troupe, sections=["equipment"])

    found = by_name(review(troupe.storyteller, other, content))
    assert equipment_review(found["Lucien"]) == [
        ("Hunting rifle", "new", "Given from the troupe's equipment."),
        ("Silver Dagger", "new", "Given from the troupe's equipment."),
    ]
    # A player character's is shown only.
    assert equipment_review(found["Agnes"]) == [
        ("Silver Dagger", "info", "Give it from the troupe's equipment.")
    ]
    done = run(troupe.storyteller, other, content)
    assert done.status_code == 201, done.text
    entries = by_name(done.json())
    copy = entries["Lucien"]["character_id"]
    items = items_here(troupe.storyteller, other, copy)
    assert [name for name, _ in items] == ["Hunting rifle", "Silver Dagger"]
    assert items_here(troupe.storyteller, other, entries["Agnes"]["character_id"]) == []

    # Replacing it with the same file keeps what it holds, and gives nothing twice.
    again = run(
        troupe.storyteller, other, content, Lucien={"choice": "replace"}, Agnes={"choice": "skip"}
    )
    assert again.status_code == 201, again.text
    assert equipment_review(by_name(again.json())["Lucien"]) == [
        ("Hunting rifle", "kept", "Held here already: kept as it is."),
        ("Silver Dagger", "kept", "Held here already: kept as it is."),
    ]
    assert items_here(troupe.storyteller, other, copy) == items


def test_a_kept_item_takes_the_files_grade_and_qualities_as_the_rules_allow(
    troupe: Troupe, other: str
) -> None:
    lucien = npc(troupe, "Lucien")
    given(troupe, lucien, **DAGGER)
    given(troupe, lucien, **RIFLE)
    content = troupe_zip(troupe, sections=["equipment"])
    copy = by_name(run(troupe.storyteller, other, content).json())["Lucien"]["character_id"]
    held = dict(items_here(troupe.storyteller, other, copy))

    def changed(_: str, document: dict[str, Any]) -> None:
        # The dagger now special, with an effect; the rifle cheap, with a quality too many.
        for item in document["equipment"]:
            if item["name"] == "Silver Dagger":
                item["grade"] = "special"
                item["qualities"] = [*item["qualities"], {"name": "Accurate", "detail": ""}]
                item["effects"] = [{"name": "Bane", "effect": "Burns the Fae."}]
            else:
                item["grade"] = "cheap"

    done = run(troupe.storyteller, other, rezip(content, changed), Lucien={"choice": "replace"})
    assert done.status_code == 201, done.text
    assert equipment_review(by_name(done.json())["Lucien"]) == [
        (
            "Hunting rifle",
            "kept",
            "Held here already: kept as it is. The file's item can't be held here: Cheap gear"
            " has at most 1 quality, not 2.",
        ),
        (
            "Silver Dagger",
            "kept",
            "Held here already: grade standard → special, qualities updated, special effects"
            " updated.",
        ),
    ]
    dagger = troupe.storyteller.client.get(
        f"/troupes/{other}/equipment/{held['Silver Dagger']}"
    ).json()
    assert dagger["grade"] == "special"
    assert [q["name"] for q in dagger["qualities"]] == ["Concealable", "Silver", "Accurate"]
    assert [e["name"] for e in dagger["effects"]] == ["Bane"]
    # Changed as staff change one: in its history, with why.
    assert [(e["action"], e["reason"]) for e in dagger["history"]][-1] == (
        "changed",
        "Imported from a file",
    )
    rifle = troupe.storyteller.client.get(
        f"/troupes/{other}/equipment/{held['Hunting rifle']}"
    ).json()
    assert (rifle["grade"], [e["action"] for e in rifle["history"]]) == ("standard", ["given"])


def test_a_replaced_stock_group_keeps_what_it_holds_and_gets_what_it_lacks(
    troupe: Troupe,
) -> None:
    group = stock_npc(troupe, "vampire", 2, stock={"rating": 2, "count": 3})
    first = given(troupe, group, **DAGGER)["id"]
    second = given(troupe, group, **DAGGER)["id"]
    rifle = given(troupe, group, **RIFLE)["id"]
    for item, member in ((first, 1), (second, 2), (rifle, 2)):
        carried = troupe.storyteller.client.put(
            f"/characters/{group}/npc/stock/items/{item}", json={"member": member}
        )
        assert carried.status_code == 200, carried.text

    def three_daggers(_: str, document: dict[str, Any]) -> None:
        # The group's three daggers, the first now the whole group's, and no rifle.
        dagger = next(i for i in document["equipment"] if i["name"] == "Silver Dagger")
        document["equipment"] = [{**dagger, "member": m} for m in (None, 2, 3)]

    content = rezip(troupe_zip(troupe, sections=["equipment"]), three_daggers)
    decided = {"Bites-the-Hand": {"choice": "replace"}}

    found = by_name(review(troupe.storyteller, troupe.id, content, **decided))
    expected = [
        (
            "Silver Dagger",
            "kept",
            "Held here already: kept as it is. Now the whole group carries it.",
        ),
        ("Silver Dagger", "kept", "Held here already: kept as it is. Member 2 carries it."),
        ("Silver Dagger", "new", "Given from the troupe's equipment: Member 3 carries it."),
        (
            "Hunting rifle",
            "left_alone",
            "Held here and not in the file. Member 2 carries it.",
        ),
    ]
    assert equipment_review(found["Bites-the-Hand"]) == expected
    # The review changed nothing.
    assert len(items_here(troupe.storyteller, troupe.id, group)) == 3

    done = run(troupe.storyteller, troupe.id, content, **decided)
    assert done.status_code == 201, done.text
    entry = by_name(done.json())["Bites-the-Hand"]
    assert (entry["outcome"], entry["character_id"]) == ("replaced", group)
    assert equipment_review(entry) == expected
    held = items_here(troupe.storyteller, troupe.id, group)
    ids = [item for _, item in held]
    assert len(ids) == 4 and {first, second, rifle} < set(ids)
    (third,) = set(ids) - {first, second, rifle}
    members = troupe.storyteller.client.get(f"/characters/{group}/npc/stock").json()
    assert members["item_members"] == {second: 2, third: 3, rifle: 2}

    # A file without its equipment leaves every item here alone, and says nothing of it.
    bare = run(troupe.storyteller, troupe.id, troupe_zip(troupe), **decided)
    assert bare.status_code == 201, bare.text
    assert equipment_review(by_name(bare.json())["Bites-the-Hand"]) == []
    assert items_here(troupe.storyteller, troupe.id, group) == held
    members = troupe.storyteller.client.get(f"/characters/{group}/npc/stock").json()
    assert members["item_members"] == {second: 2, third: 3, rifle: 2}


def test_assistants_hold_every_player_character(troupe: Troupe, other: str) -> None:
    member_character(troupe, troupe.player, "Agnes")
    content = troupe_zip(troupe, which="pcs")

    found = review(troupe.assistant, troupe.id, content, Agnes={"choice": "copy"})
    assert found["can_give"] is False
    assert by_name(found)["Agnes"]["outcome"] == "held"
    asked = post(
        troupe.assistant,
        f"/troupes/{troupe.id}/character-imports/review",
        content,
        decisions=keyed(content, {"Agnes": {"player": troupe.player.handle}}),
    )
    assert asked.status_code == 403
    assert (
        post(troupe.narrator, f"/troupes/{troupe.id}/character-imports/review", content).status_code
        == 403
    )
    assert (
        post(troupe.player, f"/troupes/{other}/character-imports/review", content).status_code
        == 403
    )


def test_a_retired_character_comes_in_retired(troupe: Troupe, other: str) -> None:
    agnes = member_character(troupe, troupe.player, "Agnes")
    retired = troupe.player.client.post(
        f"/characters/{agnes}/retire", json={"reason": "final_death", "note": "", "listed": False}
    )
    assert retired.status_code == 200, retired.text
    content = troupe_zip(troupe, which="pcs")

    done = run(troupe.storyteller, other, content)

    assert done.status_code == 201, done.text
    entry = by_name(done.json())["Agnes"]
    assert (entry["outcome"], entry["retired"]) == ("given", True)
    character = troupe.player.client.get(f"/characters/{entry['character_id']}").json()
    assert character["status"] == "retired"


def test_an_npc_replaced_from_a_retired_file_gives_up_its_titles(troupe: Troupe) -> None:
    """Retired as it was in the file, it gives up its titles here, as retiring does
    (#1290)."""
    lucien = npc(troupe, "Lucien")
    content = troupe_zip(troupe, which="npcs")
    assert give(troupe, lucien, ["Soldier"]).status_code == 200

    def retired(_: str, document: dict[str, Any]) -> None:
        document["character"]["retired"] = True

    done = run(troupe.storyteller, troupe.id, rezip(content, retired), Lucien={"choice": "replace"})

    assert done.status_code == 201, done.text
    assert by_name(done.json())["Lucien"]["character_id"] == lucien
    assert troupe.storyteller.client.get(f"/characters/{lucien}").json()["status"] == "retired"
    assert listed(troupe)["Soldier"]["holders"] == []


def test_a_file_that_cant_be_read_is_listed_and_the_rest_come_in(
    troupe: Troupe, other: str
) -> None:
    npc(troupe, "Lucien")
    out = io.BytesIO()
    with (
        zipfile.ZipFile(io.BytesIO(troupe_zip(troupe)), "r") as source,
        zipfile.ZipFile(out, "w") as target,
    ):
        for name in source.namelist():
            target.writestr(name, source.read(name))
        target.writestr("npcs/Broken.horatio-character.json", "{not json")
        target.writestr(
            "npcs/Future.horatio-character.json",
            json.dumps({"format": "horatio-character", "version": 99}),
        )
    found = review(troupe.storyteller, other, out.getvalue())
    problems = {e["key"]: e["problem"] for e in found["entries"] if e["outcome"] == "cannot"}
    assert set(problems) == {
        "npcs/Broken.horatio-character.json",
        "npcs/Future.horatio-character.json",
    }
    assert "newer Horatio" in problems["npcs/Future.horatio-character.json"]
    assert [e["outcome"] for e in found["entries"] if e["name"] == "Lucien"] == ["new"]

    outside = io.BytesIO()
    with zipfile.ZipFile(outside, "w") as target:
        target.writestr("../evil.horatio-character.json", "{}")
    response = post(
        troupe.storyteller, f"/troupes/{other}/character-imports/review", outside.getvalue()
    )
    assert response.status_code == 422
    assert "outside its folder" in response.json()["detail"]


def test_a_file_with_a_nul_in_its_text_is_listed_and_the_rest_come_in(
    troupe: Troupe, other: str
) -> None:
    """PostgreSQL text can't hold the NUL character, so a file with one is refused as a
    JSON body with one is (#1334)."""
    npc(troupe, "Lucien")
    npc(troupe, "Marguerite")

    def change(name: str, document: dict[str, Any]) -> None:
        if document["character"]["name"] == "Marguerite":
            document["character"]["name"] = "Margue\u0000rite"

    content = rezip(troupe_zip(troupe), change)
    found = review(troupe.storyteller, other, content)

    assert [e["problem"] for e in found["entries"] if e["outcome"] == "cannot"] == [
        "That file holds the NUL character (U+0000), which Horatio can't store."
    ]
    assert [e["outcome"] for e in found["entries"] if e["name"] == "Lucien"] == ["new"]
    done = run(troupe.storyteller, other, content)
    assert done.status_code == 201, done.text
    assert ("Lucien", "npc") in characters_of(troupe.storyteller, other)

    # What staff chose is the form's text, as JSON: a NUL in it is refused.
    response = post(
        troupe.storyteller,
        f"/troupes/{other}/character-imports/review",
        content,
        decisions={"npcs/Lucien.horatio-character.json": {"carried_reason": "Kept\u0000"}},
    )
    assert response.status_code == 422
    assert response.json() == {"detail": "Text can't contain the NUL character (U+0000)."}


# --- a player's .zip ----------------------------------------------------------------------


def test_a_player_imports_the_zip_of_all_their_characters(
    troupe: Troupe, client_for: Callable[[], TestClient]
) -> None:
    heir = sign_up(client_for, "heir")
    agnes = built(troupe, troupe.player, "Agnes")
    built(troupe, troupe.player, "Bertrand")
    everything = troupe.player.client.get("/character-backups")
    assert everything.status_code == 200, everything.text

    found = post(heir, "/characters/import/bundle/review", everything.content)
    assert found.status_code == 200, found.text
    entries = {e["name"]: e for e in found.json()["entries"]}
    assert {n: e["outcome"] for n, e in entries.items()} == {"Agnes": "new", "Bertrand": "new"}
    assert heir.client.get("/characters").json() == []

    only = [entries["Agnes"]["key"]]
    done = post(heir, "/characters/import/bundle", everything.content, only=only)
    assert done.status_code == 201, done.text
    outcomes = {e["name"]: e["outcome"] for e in done.json()["entries"]}
    assert outcomes == {"Agnes": "new", "Bertrand": "skipped"}
    mine = heir.client.get("/characters").json()
    assert [c["name"] for c in mine] == ["Agnes"]
    assert sheet(heir, mine[0]["id"]) == sheet(troupe.player, agnes)
    # One file on its own goes too.
    single = json.dumps(exported(troupe.player, agnes)).encode()
    alone = post(heir, "/characters/import/bundle/review", single, name="Agnes.json")
    assert [e["outcome"] for e in alone.json()["entries"]] == ["new"]


def test_each_picture_in_the_zip_comes_with_its_character(
    troupe: Troupe,
    client_for: Callable[[], TestClient],
    kept: Path,  # noqa: F811
) -> None:
    heir = sign_up(client_for, "heir")
    agnes = built(troupe, troupe.player, "Agnes")
    uploaded = upload(troupe.player, agnes, photo((300, 200)), x=0.1, y=0.0, size=0.5)
    assert uploaded.status_code == 200, uploaded.text
    everything = troupe.player.client.get("/character-backups").content

    done = post(heir, "/characters/import/bundle", everything)

    assert done.status_code == 201, done.text
    copy = done.json()["entries"][0]["character_id"]
    assert heir.client.get(f"/characters/{copy}/picture").json()["picture"] is not None
