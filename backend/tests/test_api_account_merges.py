"""The custodian merges two accounts of the same person (#272)."""

import uuid
from collections.abc import Callable, Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio.config import get_settings
from horatio.connectors import email
from horatio.models import (
    AuditEvent,
    AuthIdentity,
    EmailChange,
    FormerHandle,
    PushDevice,
    Suspension,
    User,
    Viewing,
)
from horatio.models import Troupe as TroupeRow
from tests.api_helpers import PASSWORD, Person, Troupe, new_character, sign_up, switch_on
from tests.test_api_character_moves import moved, named, sent
from tests.test_api_downtimes import new_cycle, open_cycle
from tests.test_api_email_changes import token_of
from tests.test_api_play import send, tap
from tests.test_api_renames import at_home, other_troupe, summaries, troupe_log, visit
from tests.test_email_connector import FakeSMTP, text_of
from tests.test_web_push import Browser, FakePushService, endpoint, pushes, turn_on  # noqa: F401


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


@pytest.fixture
def twin(client_for: Callable[[], TestClient]) -> Person:
    """The player's second account, signed up with another email: the one merged."""
    return sign_up(client_for, "twin")


@pytest.fixture
def mail(monkeypatch: pytest.MonkeyPatch) -> Iterator[FakeSMTP]:
    fake = FakeSMTP()
    settings = get_settings()
    monkeypatch.setattr(settings, "smtp_host", "mail.example.org")
    monkeypatch.setattr(settings, "mail_from", "Horatio <horatio@example.org>")
    monkeypatch.setattr(email, "smtp_factory", fake)
    yield fake


def preview(person: Person, keep: Person, other: Person) -> Any:
    return person.client.get("/accounts/merge", params={"keep": keep.handle, "merge": other.handle})


def merge(person: Person, keep: Person, other: Person, reason: str = "Signed up twice") -> Any:
    return person.client.post(
        "/accounts/merge", json={"keep": keep.handle, "merge": other.handle, "reason": reason}
    )


def merged(troupe: Troupe, keep: Person, other: Person, reason: str = "Signed up twice") -> None:
    response = merge(troupe.custodian, keep, other, reason)
    assert response.status_code == 204, response.text


def account(troupe: Troupe, person: Person) -> User:
    user = troupe.session.get_one(User, uuid.UUID(person.id))
    troupe.session.refresh(user)
    return user


def vault(person: Person) -> list[str]:
    return [c["id"] for c in person.client.get("/characters").json()]


def staff(person: Person, troupe_id: str) -> dict[str, str]:
    """The troupe's staff, the lead's included, by handle."""
    found = person.client.get(f"/troupes/{troupe_id}/staff").json()
    return {s["handle"]: s["role"] for s in found}


def test_merging_moves_the_characters_and_staff_roles(troupe: Troupe, twin: Person) -> None:
    agnes = at_home(troupe, "Agnes Moreau", twin)
    elsewhere = other_troupe(troupe)
    visit(twin, agnes, elsewhere)
    tom = new_character(troupe, twin, "Old Tom")
    added = troupe.lead.client.put(
        f"/troupes/{troupe.id}/staff", json={"handle": twin.handle, "role": "narrator"}
    )
    assert added.status_code == 200, added.text

    merged(troupe, troupe.player, twin)

    assert set(vault(troupe.player)) >= {agnes, tom}
    assert staff(troupe.lead, troupe.id)[troupe.player.handle] == "narrator"
    assert twin.handle not in staff(troupe.lead, troupe.id)
    # Each character's log says it moved, as a character move does.
    log = [e["message"] for e in troupe.player.client.get(f"/characters/{agnes}/log").json()]
    assert log[0] == (
        f"The custodian, custodian, moved Agnes Moreau (player) from @{twin.handle} to"
        f" @{troupe.player.handle}: accounts merged (Signed up twice)"
    )


def test_the_merged_account_cannot_sign_in_and_its_handle_finds_the_other(
    troupe: Troupe, twin: Person
) -> None:
    merged(troupe, troupe.player, twin)

    # Signed out everywhere.
    assert twin.client.get("/auth/me").status_code == 401
    for login in (twin.email, twin.handle):
        signed_in = troupe.client_for().post(
            "/auth/login", json={"login": login, "password": PASSWORD}
        )
        assert signed_in.status_code == 401
    # Its handle finds the account it was merged into, for good.
    found = troupe.custodian.client.get("/handles", params={"q": twin.handle}).json()
    assert [p["handle"] for p in found["people"]] == [troupe.player.handle]
    held = troupe.session.scalars(
        select(FormerHandle).where(FormerHandle.handle == twin.handle)
    ).one()
    assert str(held.user_id) == troupe.player.id
    assert held.held_until.year == 9999
    response = troupe.lead.client.put(
        f"/troupes/{troupe.id}/staff", json={"handle": twin.handle, "role": "narrator"}
    )
    assert response.status_code == 200, response.text
    assert staff(troupe.lead, troupe.id)[troupe.player.handle] == "narrator"
    # Its profile is the other account's.
    profile = troupe.stranger.client.get(f"/players/{twin.id}").json()
    assert profile["id"] == troupe.player.id
    # It is listed and found nowhere.
    people = troupe.custodian.client.get("/players", params={"q": "twin"}).json()
    assert [p["id"] for p in people] == [troupe.player.id]
    everyone = troupe.custodian.client.get("/handles", params={"limit": 50}).json()
    assert twin.id not in [p["id"] for p in everyone["people"]]
    # No one else can take the handle.
    taken = troupe.stranger.client.put("/handle", json={"handle": twin.handle})
    assert taken.status_code == 409
    # The player can take it back as their own handle.
    account(troupe, troupe.player).handle_changed_at = None
    troupe.session.flush()
    back = troupe.player.client.put("/handle", json={"handle": twin.handle})
    assert back.status_code == 200, back.text


def test_its_email_is_kept_for_the_record_but_freed(
    troupe: Troupe, twin: Person, client_for: Callable[[], TestClient]
) -> None:
    merged(troupe, troupe.player, twin)

    assert account(troupe, twin).email == twin.email
    again = client_for().post(
        "/auth/signup",
        json={"email": twin.email, "password": PASSWORD, "display_name": "Someone new"},
    )
    assert again.status_code == 201, again.text


def test_history_keeps_the_merged_account_and_says_whom_it_was_merged_into(
    troupe: Troupe, twin: Person
) -> None:
    agnes = at_home(troupe, "Agnes Moreau", twin)

    merged(troupe, troupe.player, twin)

    entries = troupe.player.client.get(f"/characters/{agnes}/log").json()
    asked = next(e for e in entries if e["action"] == "approval.request")
    assert asked["actor_id"] == twin.id
    assert asked["actor_name"] == f"twin (merged into @{troupe.player.handle})"
    # And it follows the other account's handle when that changes.
    account(troupe, troupe.player).handle_changed_at = None
    troupe.session.flush()
    changed = troupe.player.client.put("/handle", json={"handle": "the_player"})
    assert changed.status_code == 200, changed.text
    assert account(troupe, twin).display_name == "twin (merged into @the_player)"


def test_a_clash_on_one_troupe_staff_keeps_the_higher_role(troupe: Troupe, twin: Person) -> None:
    # The player is a narrator there, the twin a storyteller.
    for person, role in ((troupe.player, "narrator"), (twin, "storyteller")):
        added = troupe.lead.client.put(
            f"/troupes/{troupe.id}/staff", json={"handle": person.handle, "role": role}
        )
        assert added.status_code == 200, added.text

    found = preview(troupe.custodian, troupe.player, twin).json()

    assert [(s["troupe"]["name"], s["role"], s["had"], s["keeps"]) for s in found["staff"]] == [
        ("Lords of the Night", "storyteller", "narrator", "storyteller")
    ]
    assert found["staff"][0]["summary"] == (
        f"its storyteller role (@{troupe.player.handle}, its narrator, is now its storyteller)"
    )
    merged(troupe, troupe.player, twin)
    roles = staff(troupe.lead, troupe.id)
    assert roles[troupe.player.handle] == "storyteller"
    assert twin.handle not in roles


def test_merging_a_lead_storyteller_makes_the_other_account_lead(
    troupe: Troupe, twin: Person
) -> None:
    # The lead's second account is the one that stays: a narrator of the troupe.
    added = troupe.lead.client.put(
        f"/troupes/{troupe.id}/staff", json={"handle": twin.handle, "role": "narrator"}
    )
    assert added.status_code == 200, added.text

    merged(troupe, twin, troupe.lead)

    row = troupe.session.get_one(TroupeRow, uuid.UUID(troupe.id))
    troupe.session.refresh(row)
    assert str(row.lead_user_id) == twin.id
    roles = staff(twin, troupe.id)
    assert roles[twin.handle] == "lead_storyteller"
    assert troupe.lead.handle not in roles


def test_sign_in_links_password_and_settings_move_where_the_other_has_none(
    troupe: Troupe, twin: Person
) -> None:
    keep = account(troupe, troupe.player)
    other = account(troupe, twin)
    # The player signed up with Google, and has no password; the twin has one, a
    # Discord link, notification settings and a bio.
    keep.password_hash = None
    troupe.session.add(AuthIdentity(user_id=keep.id, provider="google", subject="g-1"))
    troupe.session.add(AuthIdentity(user_id=other.id, provider="discord", subject="d-1"))
    other.preferences = {"email_downtime": True, "ratings": "pips"}
    other.bio = "Plays Toreador."
    keep.preferences = {"ratings": "numbers"}
    troupe.session.flush()

    found = preview(troupe.custodian, troupe.player, twin).json()
    assert found["sign_in"] == ["Discord", "password"]
    assert found["settings"] == ["notification settings", "bio"]
    merged(troupe, troupe.player, twin)

    keep = account(troupe, troupe.player)
    assert keep.preferences == {"ratings": "numbers", "email_downtime": True}
    assert keep.bio == "Plays Toreador."
    providers = troupe.session.scalars(
        select(AuthIdentity.provider).where(AuthIdentity.user_id == keep.id)
    ).all()
    assert sorted(providers) == ["discord", "google"]
    # The twin's password now signs in to the player's account.
    signed_in = troupe.client_for().post(
        "/auth/login", json={"login": troupe.player.handle, "password": PASSWORD}
    )
    assert signed_in.status_code == 200, signed_in.text
    assert signed_in.json()["id"] == troupe.player.id
    assert account(troupe, twin).password_hash is None


def test_pronouns_lines_and_veils_and_the_whos_who_choice_move_where_the_other_has_none(
    troupe: Troupe, twin: Person
) -> None:
    other = account(troupe, twin)
    other.pronouns = "they/them"
    other.lines = ["Spiders"]
    other.veils = ["Torture"]
    other.share_lines_veils = True
    other.preferences = {"whos_who_handle": True}
    troupe.session.flush()

    found = preview(troupe.custodian, troupe.player, twin).json()
    assert found["settings"] == [
        "pronouns",
        "lines and veils (shared with other players)",
        "choice to be named by handle in the Who's Who",
    ]
    merged(troupe, troupe.player, twin)

    keep = account(troupe, troupe.player)
    assert keep.pronouns == "they/them"
    assert (keep.lines, keep.veils, keep.share_lines_veils) == (["Spiders"], ["Torture"], True)
    assert keep.preferences == {"whos_who_handle": True}


def test_the_staying_accounts_own_pronouns_lines_and_veils_and_whos_who_choice_stay(
    troupe: Troupe, twin: Person
) -> None:
    keep = account(troupe, troupe.player)
    keep.pronouns = "she/her"
    keep.veils = ["Blood"]
    keep.preferences = {"ratings": "pips"}
    other = account(troupe, twin)
    other.pronouns = "they/them"
    other.lines = ["Spiders"]
    other.share_lines_veils = True
    # Its email settings move, as a group; the Who's Who choice moves on its own.
    other.preferences = {"whos_who_handle": True, "email_downtime": True}
    troupe.session.flush()

    found = preview(troupe.custodian, troupe.player, twin).json()
    assert found["settings"] == [
        "notification settings",
        "choice to be named by handle in the Who's Who",
    ]
    merged(troupe, troupe.player, twin)

    keep = account(troupe, troupe.player)
    assert keep.pronouns == "she/her"
    assert (keep.lines, keep.veils, keep.share_lines_veils) == ([], ["Blood"], False)
    assert keep.preferences == {"ratings": "pips", "whos_who_handle": True, "email_downtime": True}
    # The setting it changed itself is its own: the other's choice doesn't override it.
    twin_two = sign_up(troupe.client_for, "triplet")
    account(troupe, twin_two).preferences = {"whos_who_handle": True}
    keep.preferences = {"whos_who_handle": False}
    troupe.session.flush()
    assert preview(troupe.custodian, troupe.player, twin_two).json()["settings"] == []


def suspend(troupe: Troupe, person: Person, **body: Any) -> None:
    response = troupe.custodian.client.post(
        f"/players/{person.id}/suspension", json={"reason": "Harassing other players", **body}
    )
    assert response.status_code == 201, response.text


def test_a_suspension_on_the_merged_account_carries_to_the_one_that_stays(
    troupe: Troupe, twin: Person, mail: FakeSMTP
) -> None:
    suspend(troupe, twin, ends_at="2099-03-01T12:00:00Z")
    assert troupe.player.client.get("/auth/me").status_code == 200

    found = preview(troupe.custodian, troupe.player, twin).json()
    keep = f"@{troupe.player.handle}"
    assert found["also"] == [
        f"Its suspension carries to {keep}: {keep} is signed out, and suspended until"
        " 1 Mar 2099, 12:00 (UTC)."
    ]
    merged(troupe, troupe.player, twin)

    # The account that stays is signed out, and kept out until then.
    assert troupe.player.client.get("/auth/me").status_code == 401
    refused = troupe.client_for().post(
        "/auth/login", json={"login": troupe.player.handle, "password": PASSWORD}
    )
    assert refused.status_code == 403
    assert "suspended until 1 Mar 2099" in refused.json()["detail"]
    live = troupe.session.scalars(select(Suspension)).one()
    assert str(live.user_id) == troupe.player.id
    assert live.reason == "Harassing other players"
    assert live.lifted_at is None
    logged = troupe.session.scalars(
        select(AuditEvent)
        .where(AuditEvent.action == "account.suspended")
        .order_by(AuditEvent.created_at, AuditEvent.id)
    ).all()
    assert [e.data.get("kind") for e in logged] == ["until", "merged"]
    assert logged[1].data["user_id"] == troupe.player.id
    entries = troupe.custodian.client.get("/audit", params={"q": "suspended in its place"}).json()
    assert [e["message"] for e in entries["entries"]] == [
        f"custodian merged @{twin.handle}, which was suspended, into player, who is"
        " suspended in its place."
    ]
    # The person is told, though not why.
    merge_mail = [m for m in mail.sent if m["Subject"] == "Your Horatio accounts are now one"]
    text = text_of(merge_mail[0])
    assert f"{keep} is suspended in its place until 1 Mar 2099" in text
    assert "Harassing" not in text


def test_where_both_are_suspended_the_merged_accounts_suspension_is_lifted(
    troupe: Troupe, twin: Person
) -> None:
    suspend(troupe, troupe.player)
    suspend(troupe, twin, ends_at="2099-03-01T12:00:00Z")

    found = preview(troupe.custodian, troupe.player, twin).json()
    assert found["also"] == [
        f"Its suspension is lifted: @{troupe.player.handle} is suspended already, and stays so."
    ]
    merged(troupe, troupe.player, twin)

    kept, lifted = (
        troupe.session.scalars(
            select(Suspension).where(Suspension.user_id == uuid.UUID(person.id))
        ).one()
        for person in (troupe.player, twin)
    )
    # The staying account's stands, with no end date; the closed account's is lifted,
    # so it never ends by itself later and tells the closed account it can sign in.
    assert kept.lifted_at is None and kept.ends_at is None
    assert lifted.lifted_at is not None
    assert lifted.lift_reason == f"Merged into @{troupe.player.handle}, suspended already."
    words = {"q": "lifted suspension merging"}
    entries = troupe.custodian.client.get("/audit", params=words).json()
    assert [e["message"] for e in entries["entries"]] == [
        f"custodian lifted twin's suspension, merging the account into"
        f" @{troupe.player.handle}, which is suspended already."
    ]


def test_a_change_of_email_waiting_on_the_merged_account_is_cancelled(
    troupe: Troupe, twin: Person
) -> None:
    started = troupe.custodian.client.post(
        f"/players/{twin.id}/email-change",
        json={"email": "twin.new@example.org", "reason": "Lost the old one"},
    )
    assert started.status_code == 201, started.text

    found = preview(troupe.custodian, troupe.player, twin).json()
    assert found["also"] == ["Its change of email waiting, to twin.new@example.org, is cancelled."]
    merged(troupe, troupe.player, twin)

    assert troupe.session.scalars(select(EmailChange)).first() is None
    opened = troupe.client_for().post(f"/auth/email-change/{token_of(started.json()['url'])}")
    assert opened.status_code == 404
    entries = troupe.custodian.client.get("/audit", params={"q": "cancelled changing"}).json()
    assert entries["entries"][0]["message"] == (
        "custodian cancelled changing twin's email to twin.new@example.org, merging the"
        f" account into @{troupe.player.handle}."
    )
    # The closed account's email is free for the staying account to change to.
    again = troupe.custodian.client.post(
        f"/players/{troupe.player.id}/email-change",
        json={"email": twin.email, "reason": "Keeps the address of the account merged"},
    )
    assert again.status_code == 201, again.text


def test_viewing_as_the_merged_account_ends_and_it_cannot_be_viewed_as(
    troupe: Troupe, twin: Person
) -> None:
    # Another of the custodian's sign-ins is viewing as the twin.
    elsewhere = troupe.client_for()
    elsewhere.post("/auth/login", json={"login": troupe.custodian.email, "password": PASSWORD})
    switch_on(troupe.session, troupe.session.get_one(User, uuid.UUID(troupe.custodian.id)))
    started = elsewhere.post(f"/players/{twin.id}/view-as", json={"reason": "Lost a sheet"})
    assert started.status_code == 201, started.text
    assert elsewhere.get("/view-as").json()["handle"] == twin.handle

    found = preview(troupe.custodian, troupe.player, twin).json()
    assert found["also"] == [f"Your viewing as @{twin.handle} ends."]
    merged(troupe, troupe.player, twin)

    assert elsewhere.get("/view-as").json() is None
    assert elsewhere.get("/auth/me").json()["id"] == troupe.custodian.id
    viewing = troupe.session.scalars(select(Viewing)).one()
    troupe.session.refresh(viewing)
    assert viewing.ended_at is not None
    entries = troupe.custodian.client.get("/audit", params={"q": "viewing ended"}).json()
    assert [e["message"] for e in entries["entries"]] == [
        "custodian's viewing as twin ended: the account was merged into another."
    ]
    # The closed account is no one now, so it can't be viewed as.
    again = troupe.custodian.client.post(f"/players/{twin.id}/view-as", json={"reason": "Again"})
    assert again.status_code == 404


def test_it_is_logged_and_the_people_it_affects_are_told(
    troupe: Troupe, twin: Person, mail: FakeSMTP
) -> None:
    at_home(troupe, "Agnes Moreau", twin)
    elsewhere = other_troupe(troupe)

    merged(troupe, troupe.player, twin, "Signed up with Google and with email")

    line = (
        f"The custodian, custodian, merged @{twin.handle} into @{troupe.player.handle}, the"
        " same person, moving Agnes Moreau: Signed up with Google and with email"
    )
    assert line in troupe_log(troupe.lead, troupe.id)
    assert not any("merged" in m for m in troupe_log(troupe.stranger, elsewhere))
    record = troupe.session.scalars(
        select(AuditEvent).where(
            AuditEvent.action == "account.merged", AuditEvent.troupe_id.is_(None)
        )
    ).one()
    assert record.data["merged_id"] == twin.id
    assert record.data["kept_id"] == troupe.player.id
    assert record.data["merged_name"] == "twin"
    assert record.data["merged_email"] == twin.email
    assert len(record.data["characters"]) == 1
    assert record.data["handles"] == [twin.handle]
    # The person, in the bell and at both addresses, and the troupe's lead.
    assert summaries(troupe.player) == [
        f"The custodian merged your account @{twin.handle} into this one,"
        f" @{troupe.player.handle}: Signed up with Google and with email"
    ]
    assert summaries(troupe.lead) == [
        f"The custodian merged @{twin.handle} into @{troupe.player.handle}, the same person,"
        " moving Agnes Moreau: Signed up with Google and with email"
    ]
    assert summaries(troupe.stranger) == []
    assert sorted(m["To"].addresses[0].addr_spec for m in mail.sent) == sorted(
        [troupe.player.email, twin.email]
    )
    text = text_of(mail.sent[0])
    assert f"sign in as @{troupe.player.handle}" in text
    assert "Agnes Moreau" in text


def test_the_lead_can_turn_off_their_copy_but_not_the_persons_own(
    troupe: Troupe, twin: Person, mail: FakeSMTP
) -> None:
    """The lead's copy is staff work (#1077); the person's own is their account's safety."""
    at_home(troupe, "Agnes Moreau", twin)
    choose = {"topic": "merges", "way": "bell", "on": False}
    assert troupe.lead.client.put("/notification-settings", json=choose).status_code == 200
    locked = {"topic": "security", "way": "bell", "on": False}
    assert troupe.player.client.put("/notification-settings", json=locked).status_code == 409

    merged(troupe, troupe.player, twin)

    assert summaries(troupe.lead) == []
    assert len(summaries(troupe.player)) == 1


def test_its_characters_own_discord_channels_stay_off(troupe: Troupe, twin: Person) -> None:
    agnes = at_home(troupe, "Agnes Moreau", twin)
    bram = at_home(troupe, "Bram Holt", troupe.player)
    for person, character in ((twin, agnes), (troupe.player, bram)):
        off = person.client.put(
            "/notification-settings/own-channel", json={"character_id": character, "on": False}
        )
        assert off.status_code == 200, off.text

    merged(troupe, troupe.player, twin)

    kept = account(troupe, troupe.player).preferences["own_channels_off"]
    assert kept == sorted([agnes, bram])


def test_its_devices_stop_getting_pushes(
    troupe: Troupe,
    twin: Person,
    pushes: FakePushService,  # noqa: F811
) -> None:
    """Signed out everywhere, so its devices' pushes stop too (#1054); turned on there
    again, they go to the account that stays."""
    for person, name in ((twin, "twin"), (troupe.player, "player")):
        on = turn_on(person, Browser(endpoint(name)))
        assert on.status_code == 200, on.text

    merged(troupe, troupe.player, twin)

    owners = troupe.session.scalars(select(PushDevice.user_id))
    assert list(owners) == [uuid.UUID(troupe.player.id)]


def test_its_messages_move_to_the_bell_of_the_account_that_stays(
    troupe: Troupe, twin: Person
) -> None:
    agnes = at_home(troupe, "Agnes Moreau", twin)
    # The twin is told of a move, by way of a message to find later.
    moved = troupe.custodian.client.post(
        f"/characters/{agnes}/move", json={"handle": troupe.stranger.handle, "reason": "Test"}
    )
    assert moved.status_code == 204, moved.text
    assert len(summaries(twin)) == 1

    merged(troupe, troupe.player, twin)

    assert any(s.startswith("The custodian moved Agnes Moreau") for s in summaries(troupe.player))


def test_its_blog_articles_move_with_their_changes_waiting(troupe: Troupe, twin: Person) -> None:
    added = troupe.lead.client.put(
        f"/troupes/{troupe.id}/staff", json={"handle": twin.handle, "role": "narrator"}
    )
    assert added.status_code == 200, added.text

    def ok(response: Any, code: int = 200) -> Any:
        assert response.status_code == code, response.text
        return response.json()

    def write(title: str) -> str:
        body = {"title": title, "summary": "", "body": "Start small.", "troupe_id": troupe.id}
        return ok(twin.client.post("/blog/articles", json=body), 201)["id"]

    draft, up = write("Notes from a narrator"), write("Boons 101")
    ok(twin.client.post(f"/blog/articles/{up}/submit"))
    ok(troupe.custodian.client.post(f"/blog/articles/{up}/publish"))
    changed = {"title": "Boons 102", "summary": "", "body": "More.", "troupe_id": troupe.id}
    ok(twin.client.put(f"/blog/articles/{up}", json=changed))
    ok(twin.client.post(f"/blog/articles/{up}/submit"))
    assert "2 blog articles" in ok(preview(troupe.custodian, troupe.player, twin))["others"]

    merged(troupe, troupe.player, twin)

    mine = ok(troupe.player.client.get("/blog/articles/mine"))
    assert {a["id"]: a["mine"] for a in mine} == {draft: True, up: True}
    [waiting] = ok(troupe.custodian.client.get("/blog/queue"))["waiting"]
    assert (waiting["id"], waiting["author_id"]) == (up, troupe.player.id)
    assert waiting["revision"]["title"] == "Boons 102"
    [task] = [
        i["summary"]
        for i in ok(troupe.custodian.client.get("/notifications"))["items"]
        if i["kind"] == "blog_article"
    ]
    assert task == "player asks you to publish changes to the blog article “Boons 102”"
    # The staying account works on them as its own.
    ok(troupe.player.client.post(f"/blog/articles/{up}/withdraw"))
    ok(troupe.player.client.put(f"/blog/articles/{draft}", json=changed))


def test_only_the_custodian_can_merge_accounts(troupe: Troupe, twin: Person) -> None:
    agnes = at_home(troupe, "Agnes Moreau", twin)

    for person in (troupe.lead, troupe.storyteller, troupe.player, twin, troupe.stranger):
        assert merge(person, troupe.player, twin).status_code == 403
        assert preview(person, troupe.player, twin).status_code == 403
    assert agnes in vault(twin)
    assert account(troupe, twin).merged_into_id is None


def test_a_merge_needs_a_reason_and_two_different_people(troupe: Troupe, twin: Person) -> None:
    response = merge(troupe.custodian, troupe.player, twin, " ")
    assert response.status_code == 422
    assert response.json()["detail"] == "Give a reason for the merge."
    response = merge(troupe.custodian, troupe.player, troupe.player)
    assert response.status_code == 409
    assert response.json()["detail"] == (
        "Pick two different people: that is the same account twice."
    )
    response = troupe.custodian.client.post(
        "/accounts/merge", json={"keep": troupe.player.handle, "merge": "nobody", "reason": "x"}
    )
    assert response.status_code == 404


def test_the_custodian_account_cannot_be_merged_away(troupe: Troupe, twin: Person) -> None:
    response = merge(troupe.custodian, twin, troupe.custodian)

    assert response.status_code == 409
    assert response.json()["detail"] == (
        f"@{troupe.custodian.handle} is a custodian, so that account can't be closed."
        " Keep it instead."
    )


def test_a_game_under_way_refuses_the_merge(troupe: Troupe, twin: Person) -> None:
    agnes = at_home(troupe, "Agnes Moreau", twin)
    send(twin, agnes, tap("blood", -1))

    found = preview(troupe.custodian, troupe.player, twin).json()
    response = merge(troupe.custodian, troupe.player, twin)

    assert response.status_code == 409
    assert found["refusals"] == [
        "Agnes Moreau is in a game on the Play View. End it first with Reset for next game,"
        " so the game isn't split between two people."
    ]
    assert agnes in vault(twin)


def test_the_preview_lists_what_moves(troupe: Troupe, twin: Person) -> None:
    agnes = at_home(troupe, "Agnes Moreau", twin)
    elsewhere = other_troupe(troupe)
    visit(twin, agnes, elsewhere)

    found = preview(troupe.custodian, troupe.player, twin)

    assert found.status_code == 200, found.text
    body = found.json()
    assert body["keep"]["handle"] == troupe.player.handle
    assert body["merge"]["handle"] == twin.handle
    assert [(c["name"], [t["name"] for t in c["troupes"]]) for c in body["characters"]] == [
        ("Agnes Moreau", ["Lords of the Night", "Elsewhere"])
    ]
    assert body["handles"] == [twin.handle]
    assert body["refusals"] == []


def test_past_downtimes_read_as_the_staying_accounts(
    troupe: Troupe, twin: Person, client_for: Callable[[], TestClient]
) -> None:
    """The same person played them: none is put down to the account merged away (#1731)."""
    agnes = at_home(troupe)
    first = open_cycle(troupe, new_cycle(troupe))
    sent(troupe.player, agnes)
    assert named(troupe, first) == [troupe.player.handle]

    merged(troupe, twin, troupe.player)
    assert named(troupe, first) == [twin.handle]

    # Still theirs once the character passes to someone else, and that one's accounts
    # are merged, or theirs again.
    heir = sign_up(client_for, "heir")
    moved(troupe, agnes, heir)
    assert named(troupe, first) == [twin.handle]
    again = sign_up(client_for, "again")
    merged(troupe, again, twin)
    assert named(troupe, first) == [again.handle]
