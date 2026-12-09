"""The custodian's import from a bundle exported from Yorick's database (#1386), from a
small bundle made up here in the exporter's shape (tools/export_troupe.py), never a
real one: invented people at example.com."""

import json
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Connection, func, select
from sqlalchemy.orm import Session

from horatio import backups, sheets, yorick_imports
from horatio.config import get_settings
from horatio.import_yorick_bundle import CHANGE_LOG, XP_HISTORY
from horatio.models import AuditEvent, Character, Notification, User, XpEntry
from horatio.models import Troupe as TroupeRecord
from horatio.yorick_bundle import format_line
from tests.api_helpers import Troupe, sign_up
from tests.test_api_yorick_imports import (
    FAKE_PG_DUMP,
    by_name,
    dry_run,
    import_now,
    imported,
    portrait,
    report,
    upload,
    zipped,
)

TROUPE_ID = "tRoUpE0001"
FOLDER = "lords-20261208-120000"
IDA = "vIdAmArSh1"
TOM = "vOlDtOm001"
WOLF = "vWoLf00001"
PORTRAIT = "pOrTrAiT01"


def pointer(class_name: str, object_id: str) -> dict[str, str]:
    return {"__type": "Pointer", "className": class_name, "objectId": object_id}


def trait(
    object_id: str, owner: str, category: str, name: str, value: int | None = None, free: int = 0
) -> dict[str, Any]:
    row: dict[str, Any] = {
        "objectId": object_id,
        "owner": pointer("Vampire", owner),
        "category": category,
        "name": name,
        "free_value": free,
    }
    if value is not None:
        row["value"] = value
    return row


def vampire(object_id: str, name: str, owner: str, clan: str, **more: Any) -> dict[str, Any]:
    return {
        "objectId": object_id,
        "name": name,
        "owner": pointer("_User", owner),
        "type": "Vampire",
        "state": "",
        "clan": clan,
        "sect": "Camarilla",
        "createdAt": "2024-01-02T03:04:05.000Z",
        **more,
    }


def traits() -> list[dict[str, Any]]:
    return [
        # Ida: her free dots as Yorick holds them.
        trait("t01", IDA, "attributes", "Physical", 3, 3),
        trait("t02", IDA, "attributes", "Social", 5, 5),
        trait("t03", IDA, "attributes", "Mental", 7, 7),
        trait("t04", IDA, "focus_physicals", "Dexterity", 1, 1),
        trait("t05", IDA, "focus_socials", "Charisma", 1, 1),
        trait("t06", IDA, "focus_mentals", "Intelligence", 1, 1),
        trait("t07", IDA, "paths", "Humanity", 5, 5),
        trait("t08", IDA, "skills", "Occult", 3, 3),
        trait("t09", IDA, "skills", "Brawl", 2, 0),
        trait("t10", IDA, "disciplines", "Auspex", 2, 2),
        trait("t11", IDA, "disciplines", "Celerity", 1, 0),
        trait("t12", IDA, "backgrounds", "Generation", 2, 2),
        trait("t13", IDA, "merits", "Versatile", 1, 0),
        trait("t14", IDA, "extra_in_clan_disciplines", "Celerity"),
        # Tom.
        trait("t21", TOM, "attributes", "Physical", 3, 3),
        trait("t22", TOM, "attributes", "Social", 3, 3),
        trait("t23", TOM, "attributes", "Mental", 3, 3),
        trait("t24", TOM, "paths", "Humanity", 5, 5),
        trait("t25", TOM, "disciplines", "Auspex", 1, 1),
        trait("t26", TOM, "disciplines", "Dementation", 1, 1),
        # A trait row no longer on Tom's sheet: his own list leaves it out.
        trait("t27", TOM, "disciplines", "Obfuscate", 3, 0),
    ]


def bundle(
    player_email: str,
    *,
    troupe_id: str = TROUPE_ID,
    manifest: dict[str, Any] | None = None,
    more: dict[str, bytes] | None = None,
) -> bytes:
    """A bundle as the exporter zips it: Ida, whose player is `player_email`; Old Tom,
    whose player has no account here; and a werewolf, left out."""
    ida = vampire(
        IDA,
        "Ida Marsh",
        "uIdA000001",
        "Tremere",
        experience_earned=40,
        experience_spent=30,
        extra_in_clan_disciplines=[pointer("SimpleTrait", "t14")],
        portrait=pointer("CharacterPortrait", PORTRAIT),
    )
    tom = vampire(
        TOM,
        "Old Tom",
        "uToM000001",
        "Malkavian",
        disciplines=[pointer("SimpleTrait", "t25"), pointer("SimpleTrait", "t26")],
        experience_earned=30,
        experience_spent=30,
    )
    wolf = {"objectId": WOLF, "name": "Grey Paw", "type": "Werewolf", "owner": None}
    rows: dict[str, list[dict[str, Any]]] = {
        "Troupe": [{"objectId": troupe_id, "name": "Lords of the Night", "location": "Hereford"}],
        "_User": [
            {"objectId": "uIdA000001", "username": "ida", "email": player_email},
            {"objectId": "uToM000001", "username": "tom", "email": "nobody.here@example.com"},
            {"objectId": "uLsT000001", "username": "lst", "email": "LEAD@example.com"},
        ],
        "staff": [{"role": f"LST_{troupe_id}", "title": "LST", "user": "uLsT000001"}],
        "Vampire": [ida, tom, wolf],
        "SimpleTrait": traits(),
        "ExperienceNotation": [
            {
                "objectId": "n1",
                "owner": pointer("Vampire", IDA),
                "entered": {"__type": "Date", "iso": "2024-01-02T00:00:00.000Z"},
                "reason": "Character Creation XP",
                "alteration_earned": 30,
                "alteration_spent": 0,
            },
            {
                "objectId": "n2",
                "owner": pointer("Vampire", IDA),
                "entered": {"__type": "Date", "iso": "2024-02-03T00:00:00.000Z"},
                "reason": "Update Brawl to 2",
                "alteration_earned": 0,
                "alteration_spent": 30,
            },
            {
                "objectId": "n3",
                "owner": pointer("Vampire", IDA),
                "entered": {"__type": "Date", "iso": "2024-03-04T00:00:00.000Z"},
                "reason": "Game attendance",
                "alteration_earned": 10,
                "alteration_spent": 0,
            },
        ],
        "VampireChange": [
            {
                "objectId": "c1",
                "owner": pointer("Vampire", IDA),
                "category": "skills",
                "name": "Brawl",
                "old_value": 1,
                "value": 2,
                "old_cost": 2,
                "cost": 6,
                "createdAt": "2024-02-03T00:00:00.000Z",
            },
            {
                "objectId": "c2",
                "owner": pointer("Vampire", IDA),
                "category": "merits",
                "name": "Versatile",
                "value": 1,
                "cost": 1,
                "createdAt": "2024-02-04T00:00:00.000Z",
            },
        ],
        "VampireApproval": [
            {"objectId": "a1", "change": pointer("VampireChange", "c1"), "approved": True},
            {"objectId": "a2", "change": pointer("VampireChange", "c2"), "approved": False},
        ],
        "LongText": [
            {
                "objectId": "l1",
                "owner": pointer("Vampire", IDA),
                "category": "extended_print_text",
                "text": "Ida keeps a garden.",
            }
        ],
        "CharacterPortrait": [{"objectId": PORTRAIT}],
    }
    files = {
        f"{FOLDER}/{name}.jsonl": "".join(json.dumps(r) + "\n" for r in found).encode()
        for name, found in rows.items()
    }
    files[f"{FOLDER}/manifest.json"] = json.dumps(
        manifest
        or {
            "schema_version": 1,
            "source": "yorick-parse",
            "exported_at": "2026-12-08T12:00:00+00:00",
            "troupe": {"objectId": troupe_id, "name": "Lords of the Night", "shortname": "lords"},
        }
    ).encode()
    files[f"{FOLDER}/pictures/CharacterPortrait/{PORTRAIT}.jpg"] = portrait()
    # What an exporter shouldn't send is left out.
    files[f"{FOLDER}/notes.txt"] = b"not kept"
    return zipped({**files, **(more or {})})


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    found = Troupe(client_for, session)
    session.commit()
    return found


@pytest.fixture
def kept(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, connection: Connection) -> Path:
    directory = tmp_path / "backups"
    directory.mkdir()
    fake = tmp_path / "pg_dump"
    fake.write_text(FAKE_PG_DUMP)
    fake.chmod(0o755)
    monkeypatch.setattr(get_settings(), "backup_dir", str(directory))
    monkeypatch.setattr(get_settings(), "upload_dir", str(tmp_path / "uploads"))
    monkeypatch.setattr(backups, "PG_DUMP", str(fake))
    monkeypatch.setattr(yorick_imports, "launch", lambda work: work())
    monkeypatch.setattr(
        yorick_imports,
        "open_session",
        lambda: Session(bind=connection, join_transaction_mode="create_savepoint"),
    )
    return tmp_path


def uploaded(troupe: Troupe, data: bytes | None = None) -> dict[str, Any]:
    # The player's email in Yorick, in other capitals: matched ignoring case.
    response = upload(troupe.custodian, troupe, data or bundle(troupe.player.email.upper()))
    assert response.status_code == 200, response.text
    return response.json()


def history(session: Session, character: Character) -> list[AuditEvent]:
    return list(
        session.scalars(
            select(AuditEvent)
            .where(
                AuditEvent.character_id == character.id,
                AuditEvent.action.in_((XP_HISTORY, CHANGE_LOG)),
            )
            .order_by(AuditEvent.id)
        )
    )


# --- who ----------------------------------------------------------------------------------


@pytest.mark.usefixtures("kept")
def test_only_the_custodian_with_custodian_access_can_upload_a_bundle(
    troupe: Troupe, client_for: Callable[[], TestClient], session: Session
) -> None:
    keeper = sign_up(client_for, "keeper", custodian=True, session=session, switched_on=False)
    session.commit()
    for person in (troupe.lead, troupe.storyteller, troupe.assistant, troupe.player, keeper):
        response = upload(person, troupe, bundle(troupe.player.email))
        assert response.status_code == 403, person.handle
        assert person.client.get(f"/yorick-imports/{troupe.id}/report").status_code == 403
        assert person.client.post(f"/yorick-imports/{troupe.id}/import", json={}).status_code == 403


# --- the dry run --------------------------------------------------------------------------


def test_a_bundle_is_checked_with_a_dry_run_that_saves_nothing(
    troupe: Troupe, session: Session, kept: Path
) -> None:
    state = uploaded(troupe)

    assert state["page"]["source"] == "bundle"
    assert state["page"]["name"] == f"{FOLDER}/manifest.json"
    assert state["report_kind"] == "dry_run" and state["error"] is None
    assert state["cannot_import"] is None
    folder = kept / "uploads" / "yorick-imports" / troupe.id / FOLDER
    assert (folder / "Vampire.jsonl").is_file()
    assert (folder / "pictures" / "CharacterPortrait" / f"{PORTRAIT}.jpg").is_file()
    assert not (folder / "notes.txt").exists()
    assert imported(session) == {}
    assert (
        session.scalar(
            select(func.count())
            .select_from(AuditEvent)
            .where(AuditEvent.action.in_((XP_HISTORY, CHANGE_LOG)))
        )
        == 0
    )
    assert session.get_one(TroupeRecord, uuid.UUID(troupe.id)).legacy_id is None

    found = report(troupe)
    summary = "\n".join(found["summary"])
    assert "the troupe Lords of the Night, in Hereford." in summary
    assert "takes its id there (tRoUpE0001)" in summary
    assert "1 character of the type Werewolf" in summary
    assert "2 characters read from the bundle: 2 to be made" in summary
    assert f"LST @{troupe.lead.handle}" in summary
    ida, tom = by_name(found)["Ida Marsh"], by_name(found)["Old Tom"]
    assert ida["outcome"] == "made" and ida["portrait"] == "to be attached"
    assert ida["player_email"] == troupe.player.email.casefold()
    assert (
        f"To be given to its player, @{troupe.player.handle}, with 10 XP unspent in Yorick"
        " carried over." in ida["notes"]
    )
    assert "Yorick's XP: 40 earned, 30 spent, 10 unspent." in ida["notes"]
    assert any(n.startswith("1 change waiting for approval in Yorick") for n in ida["notes"])
    assert any("no account here under their email" in n for n in tom["notes"])
    # Extra in-clan disciplines come from the data, not from notes.
    assert ida["unmatched"] == [] and ida["refused"] == []

    # The files to keep or pass on hold no email.
    for file in ("report.txt", "characters.json"):
        text = troupe.custodian.client.get(f"/yorick-imports/{troupe.id}/{file}").text
        assert "@example.com" not in text.casefold(), file


def test_a_bundle_of_another_troupe_is_refused(
    troupe: Troupe, session: Session, kept: Path
) -> None:
    session.get_one(TroupeRecord, uuid.UUID(troupe.id)).legacy_id = "sOmEoThEr1"
    session.commit()

    response = upload(troupe.custodian, troupe, bundle(troupe.player.email))

    assert response.status_code == 422
    assert "another troupe in Yorick" in response.json()["detail"]
    assert not (kept / "uploads" / "yorick-imports" / troupe.id).exists()


@pytest.mark.usefixtures("kept")
def test_a_bundle_that_reaches_outside_its_folder_is_refused(troupe: Troupe) -> None:
    evil = bundle(troupe.player.email, more={"../evil.jsonl": b"{}\n"})

    response = upload(troupe.custodian, troupe, evil)

    assert response.status_code == 422
    assert "outside its folder" in response.json()["detail"]


@pytest.mark.usefixtures("kept")
def test_a_bundle_of_an_unknown_version_is_refused(troupe: Troupe) -> None:
    manifest = {"schema_version": 2, "source": "yorick-parse", "troupe": {"objectId": TROUPE_ID}}

    response = upload(troupe.custodian, troupe, bundle(troupe.player.email, manifest=manifest))

    assert response.status_code == 422
    assert "version 2" in response.json()["detail"]


# --- the import ---------------------------------------------------------------------------


def test_the_import_gives_each_character_to_its_player_with_yoricks_free_dots_and_xp(
    troupe: Troupe, session: Session, kept: Path
) -> None:
    uploaded(troupe)

    state = import_now(troupe)

    assert state["error"] is None and state["report_kind"] == "import"
    assert state["page"] is None
    found = imported(session)
    assert sorted(found) == ["Ida Marsh", "Old Tom"]
    ida, tom = found["Ida Marsh"], found["Old Tom"]
    # Ida's player has an account here: she is theirs, at home and accepted.
    assert ida.kind == "pc" and str(ida.player_id) == troupe.player.id
    assert str(ida.home_troupe_id) == troupe.id
    assert ida.picture_id is not None
    # Her free dots are Yorick's, put straight on her traits, not fitted.
    assert not ida.fits_picks
    rows = {r.definition.name: r.trait for r in sheets.sheet_rows(session, ida)}
    assert (rows["Occult"].rating, rows["Occult"].free_rating) == (3, 3)
    assert (rows["Brawl"].rating, rows["Brawl"].free_rating) == (2, 0)
    assert (rows["Auspex"].rating, rows["Auspex"].free_rating) == (2, 2)
    assert {r.trait.creation_pick for r in sheets.sheet_rows(session, ida)} == {None}
    assert any(
        r.category.key == "extra_in_clan_disciplines" and r.definition.name == "Celerity"
        for r in sheets.sheet_rows(session, ida)
    )
    # What Yorick had unspent is carried over, and nothing else is left unspent.
    carried = session.scalars(
        select(XpEntry).where(
            XpEntry.character_id == ida.id, XpEntry.reason.like("Unspent XP carried over%")
        )
    ).one()
    assert (carried.amount, carried.reason) == (10, "Unspent XP carried over: unspent in Yorick")
    assert sheets.xp_balance(session, ida) == 10
    # The player isn't told by the bell: the troupe tells them it has moved.
    assert (
        session.scalar(
            select(func.count())
            .select_from(Notification)
            .where(Notification.character_id == ida.id)
        )
        == 0
    )
    player = session.get_one(User, uuid.UUID(troupe.player.id))
    assert player.legacy_id == "uIdA000001"
    # Her history in Yorick is kept in her log, a line each, oldest first.
    lines = [(e.action, e.data["when"], e.data["text"]) for e in history(session, ida)]
    assert lines == [
        (XP_HISTORY, "2 Jan 2024", "Character Creation XP (+30 earned)"),
        (XP_HISTORY, "3 Feb 2024", "Update Brawl to 2 (30 spent)"),
        (XP_HISTORY, "4 Mar 2024", "Game attendance (+10 earned)"),
        (CHANGE_LOG, "3 Feb 2024", "Skills: Brawl 1 → 2 (4 XP)"),
        (CHANGE_LOG, "4 Feb 2024", "Merits: Versatile added at 1 (1 XP)"),
    ]
    assert {e.level for e in history(session, ida)} == {"notice"}
    # Tom's player has no account here: he stays an NPC, his own list of traits only.
    assert (tom.kind, tom.npc_form, tom.legacy_id) == ("npc", "sheeted", TOM)
    assert "Obfuscate" not in {r.definition.name for r in sheets.sheet_rows(session, tom)}
    assert session.get_one(TroupeRecord, uuid.UUID(troupe.id)).legacy_id == TROUPE_ID


def test_importing_again_leaves_a_given_character_alone_and_repeats_nothing(
    troupe: Troupe, session: Session, kept: Path
) -> None:
    uploaded(troupe)
    import_now(troupe)
    first = imported(session)
    tom_history = len(history(session, first["Old Tom"]))
    ida_history = len(history(session, first["Ida Marsh"]))

    get_settings().backup_dir = None
    uploaded(troupe)
    dry_run(troupe)
    assert import_now(troupe, without_backup=True)["error"] is None

    found = imported(session)
    assert {c.id for c in found.values()} == {c.id for c in first.values()}
    characters = by_name(report(troupe))
    assert characters["Ida Marsh"]["outcome"] == "skipped"
    assert characters["Ida Marsh"]["skipped_because"] == "it has been given to its player"
    assert characters["Old Tom"]["outcome"] == "updated"
    assert len(history(session, found["Old Tom"])) == tom_history
    assert len(history(session, found["Ida Marsh"])) == ida_history
    assert (
        session.scalar(
            select(func.count())
            .select_from(XpEntry)
            .where(
                XpEntry.character_id == found["Ida Marsh"].id,
                XpEntry.reason.like("Unspent XP carried over%"),
            )
        )
        == 1
    )


def test_a_character_whose_player_signs_up_later_is_given_on_a_newer_bundle(
    troupe: Troupe, session: Session, kept: Path, client_for: Callable[[], TestClient]
) -> None:
    uploaded(troupe)
    import_now(troupe)
    tom = sign_up(client_for, "nobody.here")
    assert tom.email == "nobody.here@example.com"

    # A newer bundle; backups are named to the second.
    get_settings().backup_dir = None
    uploaded(troupe)
    assert import_now(troupe, without_backup=True)["error"] is None

    found = imported(session)["Old Tom"]
    assert found.kind == "pc" and str(found.player_id) == tom.id


# --- reading Yorick's lines ------------------------------------------------------------------


def test_traits_are_written_as_yoricks_print_writes_them() -> None:
    assert format_line({"name": "Influences: The Elite", "value": 2}, 1) == (
        "Influences x2: The Elite"
    )
    assert format_line({"name": "Brawl", "value": 3.0}, 1) == "Brawl x3"
    assert format_line({"name": "Bloodline: Coyote", "value": 2}, 4) == "Bloodline (2, Coyote)"
    assert format_line({"name": "Versatile", "value": 1}, 4) == "Versatile (1)"
    assert format_line({"name": "Lore: Camarilla", "value": 1}, 0) == "Lore: Camarilla"
