"""A big bundle from Yorick's database is read without holding it in memory (#1406):
the API has 512 MB, and a troupe's bundle of tens of MB of rows ran it out of memory.
Made up here, in the exporter's shape (tools/export_troupe.py), never a real one."""

import json
import tracemalloc
from collections.abc import Iterator
from pathlib import Path
from typing import Any

from horatio import yorick_bundle
from tests.test_api_yorick_bundle import pointer

FOLDER = "big-20261209-120000"
CHARACTERS = 60
TRAITS = 300
NOTATIONS = 300
CHANGES = 600
# What reading the bundle may take, as Python counts it. Before #1406 it held every
# row at once: 79 MB for this one, of 34 MB of files, and about 11 MB after.
CAP = 25 * 1024 * 1024


def write(folder: Path, name: str, found: Iterator[dict[str, Any]]) -> None:
    with (folder / f"{name}.jsonl").open("w", encoding="utf-8") as out:
        for row in found:
            out.write(json.dumps(row) + "\n")


def big_bundle(root: Path) -> Path:
    """A troupe of CHARACTERS vampires, each with a long sheet and history, and the
    bulk Yorick's rows carry (ACLs, timestamps). Its manifest's path."""
    folder = root / FOLDER
    folder.mkdir(parents=True)
    acl = {"*": {"read": True}, "role:LST_tRoUpE0001": {"read": True, "write": True}}
    stamp = "2024-01-02T03:04:05.000Z"
    ids = [f"v{n:09d}" for n in range(CHARACTERS)]
    write(folder, "Troupe", iter([{"objectId": "tRoUpE0001", "name": "Big"}]))
    write(
        folder,
        "_User",
        (
            {"objectId": f"u{n:09d}", "username": f"p{n}", "email": f"p{n}@example.com"}
            for n in range(CHARACTERS)
        ),
    )
    write(
        folder,
        "Vampire",
        (
            {
                "objectId": v,
                "name": f"Character {n}",
                "owner": pointer("_User", f"u{n:09d}"),
                "type": "Vampire",
                "clan": "Tremere",
                "disciplines": [pointer("SimpleTrait", f"{v}t{t}") for t in range(0, TRAITS, 10)],
                "ACL": acl,
            }
            for n, v in enumerate(ids)
        ),
    )
    categories = ("skills", "backgrounds", "merits", "lore_specializations", "disciplines")
    write(
        folder,
        "SimpleTrait",
        (
            {
                "objectId": f"{v}t{t}",
                "owner": pointer("Vampire", v),
                "category": categories[t % len(categories)],
                "name": f"Trait {t}: a specialization of some length",
                "value": t % 5 + 1,
                "free_value": t % 2,
                "cost": 3,
                "ACL": acl,
                "createdAt": stamp,
                "updatedAt": stamp,
                "definition_change": {"__type": "Date", "iso": stamp},
            }
            for v in ids
            for t in range(TRAITS)
        ),
    )
    write(
        folder,
        "ExperienceNotation",
        (
            {
                "objectId": f"{v}n{t}",
                "owner": pointer("Vampire", v),
                "entered": {"__type": "Date", "iso": stamp},
                "reason": f"Game attendance, night {t}, with a reason of some length",
                "alteration_earned": 2,
                "alteration_spent": 0,
                "changes": {"__type": "Relation", "className": "VampireChange"},
                "ACL": acl,
                "createdAt": stamp,
                "updatedAt": stamp,
            }
            for v in ids
            for t in range(NOTATIONS)
        ),
    )
    write(
        folder,
        "VampireChange",
        (
            {
                "objectId": f"{v}c{t}",
                "owner": pointer("Vampire", v),
                "category": "skills",
                "name": f"Trait {t}",
                "old_value": 1,
                "value": 2,
                "old_cost": 1,
                "cost": 3,
                "instigator": pointer("_User", "uLsT000001"),
                "type": "update",
                "ACL": acl,
                "createdAt": stamp,
                "updatedAt": stamp,
            }
            for v in ids
            for t in range(CHANGES)
        ),
    )
    manifest = folder / "manifest.json"
    manifest.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "source": "yorick-parse",
                "exported_at": "2026-12-09T12:00:00+00:00",
                "troupe": {"objectId": "tRoUpE0001", "name": "Big", "shortname": "big"},
            }
        )
    )
    return manifest


def test_a_big_bundle_is_read_a_character_at_a_time(tmp_path: Path) -> None:
    manifest = big_bundle(tmp_path)
    size = sum(f.stat().st_size for f in manifest.parent.iterdir())
    assert size > 30 * 1024 * 1024

    tracemalloc.start()
    try:
        outline = yorick_bundle.look_over(manifest)
        with yorick_bundle.open_bundle(manifest) as bundle:
            lines = 0
            for character in bundle.vampires:
                history = bundle.history(character)
                lines += len(history.notations) + len(history.changes)
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()

    assert outline.vampires == len(bundle.vampires) == CHARACTERS
    assert lines == CHARACTERS * (NOTATIONS + CHANGES)
    sheet = bundle.vampires[0].printed
    assert len(sheet.skills) == TRAITS // 5
    assert peak < CAP, f"reading it took {peak / 2**20:.0f} MB"
