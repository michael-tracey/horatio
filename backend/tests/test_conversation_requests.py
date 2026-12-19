"""Asking a busy character, holding a conversation, and leaving word (#1508), against a
fake Discord and a folder standing in for the bucket, and in Horatio: a busy character
gets a waiting request, not a refusal; joining puts the current conversation on hold,
saves its history so far and respects the hold limit; holding makes the channel
read-only and taking it off lets them write again, and ending it saves the rest;
turning away ends the request, with any word left and never a letter; a request
lapses; the requests log shows each side its own, and staff every one; approval comes
first; and a request of three waits for each busy one."""

import uuid
from datetime import timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import func, select

from horatio import conversation_closing, conversation_requests, conversations
from horatio.connectors import discord
from horatio.models import Conversation, ConversationRequest, Letter
from tests.api_helpers import Person
from tests.test_api_downtimes import member_character
from tests.test_conversation_closing import FakeHistory, closings, parts_of
from tests.test_conversation_closing import fake as history_fake
from tests.test_conversation_closing import kept as kept_folder
from tests.test_conversation_closing import talk as history_talk
from tests.test_conversations import Talk
from tests.test_conversations_in_horatio import Here, NoDiscord
from tests.test_conversations_in_horatio import here as here_fixture
from tests.test_conversations_in_horatio import no_discord as no_discord_fixture
from tests.test_discord_channels import OTHER, PLAYER

fake, kept, talk = history_fake, kept_folder, history_talk
here, no_discord = here_fixture, no_discord_fixture


def busy(talk: Talk) -> Conversation:
    """Each character may be in one open conversation, and Agnès is in one with
    Marcus, made on Discord."""
    assert talk.settings_put(most_open=1).status_code == 204
    asked = talk.asked()["conversation"]
    talk.work()
    return talk.conversation(asked["id"])


def page(person: Person, conversation_id: str) -> dict[str, Any]:
    response = person.client.get(f"/conversations/{conversation_id}")
    assert response.status_code == 200, response.text
    return response.json()


def answer(person: Person, request_id: str, how: str, **body: Any) -> Any:
    return person.client.post(f"/conversation-requests/{request_id}/{how}", json=body)


def joined(person: Person, request_id: str, **body: Any) -> dict[str, Any]:
    response = answer(person, request_id, "join", **body)
    assert response.status_code == 200, response.text
    return response.json()


def rule_for(channel: dict[str, Any], who: str) -> dict[str, Any]:
    return next(o for o in channel["permission_overwrites"] if o["id"] == who)


def writes(channel: dict[str, Any], who: str) -> bool:
    rule = rule_for(channel, who)
    return bool(int(rule["allow"]) & discord.SEND_MESSAGES) and not (
        int(rule.get("deny", 0)) & discord.SEND_MESSAGES
    )


def requests_of(person: Person, character: str) -> list[dict[str, Any]]:
    response = person.client.get(f"/characters/{character}/conversation-requests")
    assert response.status_code == 200, response.text
    return response.json()


# --- asking a busy character -------------------------------------------------------------------


def test_a_busy_character_gets_a_waiting_request_not_a_refusal(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    busy(talk)

    # Cass asks as Cora for Agnès, who is in as many open conversations as she may be.
    asked = talk.ask(talk.cass, talk.cora, [talk.agnes])

    assert asked.status_code == 200, asked.text
    shown = asked.json()["conversation"]
    assert shown["state"] == "asking"
    request = shown["request"]
    assert (request["state"], request["asked_as"], request["mine"]) == (
        "waiting",
        "Cora Lind",
        True,
    )
    assert [(a["name"], a["answer"]) for a in request["answers"]] == [("Agnès Wren", "waiting")]
    assert request["can_withdraw"] is True
    # Nothing is made on Discord while it waits.
    assert talk.work() == 0
    # Agnès's player is told, with what they can do.
    assert any(
        "Cora Lind asks Agnès Wren for a private conversation, and Agnès Wren is busy: join"
        " now, keep it waiting, or turn it away. It lapses on" in n
        for n in talk.bell_of(talk.troupe.player)
    )
    theirs = page(talk.troupe.player, shown["id"])["request"]
    [mine] = theirs["answers"]
    assert (mine["mine"], mine["needs_hold"], mine["why_not_join"]) == (True, True, None)
    assert [c["title"] for c in mine["hold_choices"]] == ["#agnes-wren-marcus-vale"]
    assert any(
        "asked for a private conversation between Agnès Wren and Cora Lind, as Cora Lind: it"
        " waits for Agnès Wren, who is busy, to join it." in m
        for m in talk.log()
    )
    # Asking again takes Cora to it.
    again = talk.asked(talk.cass, talk.cora, [talk.agnes])
    assert (again["existing"], again["conversation"]["id"]) == (True, shown["id"])

    # Cora's request counts against her own open conversations, not Agnès's.
    assert conversations.open_count(talk.session, [talk.character(talk.cora).id]) == {
        talk.character(talk.cora).id: 1
    }
    assert conversations.open_count(talk.session, [talk.character(talk.agnes).id]) == {
        talk.character(talk.agnes).id: 1
    }

    # Staff acting as staff never ask: on a busy character's behalf they are refused.
    npc = talk.troupe.storyteller.client.post(
        f"/troupes/{talk.troupe.id}/npcs", json={"name": "Prince Vasquez", "wizard": False}
    ).json()["id"]
    on_behalf = talk.ask(talk.troupe.storyteller, npc, [talk.marcus])
    assert on_behalf.status_code == 409
    assert "Marcus Vale is in as many open conversations" in on_behalf.json()["detail"]

    # An NPC's request waits like anyone's: the Prince, assigned to Cass, asks for Marcus.
    cass = talk.user(talk.cass)
    assigned = talk.troupe.storyteller.client.post(
        f"/troupes/{talk.troupe.id}/npc-assignments",
        json={"character_id": npc, "user_id": str(cass.id)},
    )
    assert assigned.status_code == 201, assigned.text
    by_npc = talk.asked(talk.cass, npc, [talk.marcus])["conversation"]
    assert by_npc["state"] == "asking"
    assert by_npc["request"]["asked_as"] == "Prince Vasquez"

    # The asker's own character must be free.
    dora = member_character(talk.troupe, talk.cass, "Dora Finch")
    full = talk.ask(talk.troupe.player, talk.agnes, [dora])
    assert full.status_code == 409
    assert "Agnès Wren is in as many open conversations" in full.json()["detail"]


def test_approval_comes_before_waiting(talk: Talk, fake: FakeHistory, kept: Path) -> None:
    busy(talk)
    assert talk.settings_put(mode="approval", most_open=1).status_code == 204

    asked = talk.asked(talk.cass, talk.cora, [talk.agnes])["conversation"]

    # It waits for the storytellers first: nobody busy is asked yet.
    assert asked["state"] == "waiting"
    assert asked["request"] is None
    assert not any("asks Agnès Wren" in n for n in talk.bell_of(talk.troupe.player))

    approved = talk.troupe.storyteller.client.post(f"/conversations/{asked['id']}/approve")

    assert approved.status_code == 200, approved.text
    assert approved.json()["state"] == "asking"
    assert approved.json()["request"]["answers"][0]["name"] == "Agnès Wren"
    assert any(
        "The storytellers approved your conversation between Agnès Wren and Cora Lind: Agnès"
        " Wren is busy, so it waits for them to join it." in n
        for n in talk.bell_of(talk.cass)
    )
    assert any("Cora Lind asks Agnès Wren" in n for n in talk.bell_of(talk.troupe.player))


# --- joining and holding --------------------------------------------------------------------


def test_joining_holds_the_current_one_saves_its_history_and_ending_saves_the_rest(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    current = busy(talk)
    channel_id = str(current.channel_id)
    start = conversations.now()
    fake.say(channel_id, start, "Meet me at the docks.")
    fake.say(channel_id, start + timedelta(minutes=1), "I'll bring the boat.", author=OTHER)
    request = talk.asked(talk.cass, talk.cora, [talk.agnes])["conversation"]
    request_id = request["request"]["id"]

    # Others can't answer for Agnès, and at her limit she must choose one to hold.
    assert answer(talk.bram, request_id, "join").status_code == 404
    must = answer(talk.troupe.player, request_id, "join")
    assert must.status_code == 409
    assert "choose one to put on hold" in must.json()["detail"]

    done = joined(talk.troupe.player, request_id, hold_id=str(current.id))

    assert done["state"] == "joined"
    assert done["answers"][0]["held"] == "#agnes-wren-marcus-vale"
    held = talk.conversation(str(current.id))
    assert held.held_at is not None and held.held_as_id == talk.character(talk.agnes).id
    shown = page(talk.bram, str(current.id))
    assert (shown["held_by"], shown["held_as"], shown["can_unhold"]) == (
        "player",
        "Agnès Wren",
        False,
    )
    assert page(talk.troupe.player, str(current.id))["can_unhold"] is True
    # The new one opens, and its asker is told.
    opened = talk.conversation(request["id"])
    assert opened.state == "queued"
    assert any("Agnès Wren joined: your private conversation" in n for n in talk.bell_of(talk.cass))
    # Marcus's player is told it is on hold, and by whom.
    assert any(
        "player put the private conversation #agnes-wren-marcus-vale on hold, as Agnès Wren" in n
        for n in talk.bell_of(talk.bram)
    )
    # A held conversation counts against the most on hold, not the most open.
    agnes = talk.character(talk.agnes).id
    assert conversations.held_count(talk.session, [agnes]) == {agnes: 1}

    # The worker makes the new channel, and makes the held one read-only for every
    # member, saying so in it.
    talk.work()
    channel = talk.made("agnes-wren-marcus-vale")
    assert not writes(channel, PLAYER) and not writes(channel, OTHER)
    assert int(rule_for(channel, PLAYER)["allow"]) & discord.VIEW_CHANNEL
    assert any("Agnès Wren put this conversation on hold" in text for _, text in fake.posted)
    assert writes(talk.made("agnes-wren-cora-lind"), PLAYER)

    # The slow round saves its history so far in Horatio, as closing would.
    assert conversation_closing.keep_due(talk.session, conversations.now()) == 1
    [so_far] = closings(talk, talk.conversation(str(current.id)))
    assert so_far.reason == "held"
    texts = [m["text"] for m in parts_of(kept, so_far)]
    assert {"Meet me at the docks.", "I'll bring the boat."} <= set(texts)
    assert talk.conversation(str(current.id)).saved_through is not None
    # Its members read it there while it is on hold.
    history = talk.bram.client.get(f"/conversations/{current.id}/history").json()
    assert [h["reason"] for h in history["histories"]] == ["held"]
    # Nothing new: nothing saved again.
    assert conversation_closing.keep_due(talk.session, conversations.now()) == 0

    # Only whoever held it takes it off hold, and only with room for it.
    assert talk.bram.client.post(f"/conversations/{current.id}/unhold").status_code == 403
    no_room = talk.troupe.player.client.post(f"/conversations/{current.id}/unhold")
    assert no_room.status_code == 409
    assert "end one first" in no_room.json()["detail"]
    new = talk.conversation(request["id"])
    assert (
        talk.troupe.player.client.post(
            f"/conversations/{new.id}/end", json={"summary": "Cora warned Agnès."}
        ).status_code
        == 200
    )
    conversation_closing.close_due(talk.session, conversations.now())

    unheld = talk.troupe.player.client.post(f"/conversations/{current.id}/unhold")

    assert unheld.status_code == 200, unheld.text
    assert unheld.json()["held_at"] is None
    talk.work()
    channel = talk.made("agnes-wren-marcus-vale")
    assert writes(channel, PLAYER) and writes(channel, OTHER)
    assert any("Agnès Wren took this conversation off hold" in t for _, t in fake.posted)
    assert any("took the private conversation" in n for n in talk.bell_of(talk.bram))

    # Ending it saves the rest: only what came after.
    fake.say(channel_id, conversations.now() + timedelta(minutes=5), "Back to business.")
    ended = talk.bram.client.post(
        f"/conversations/{current.id}/end", json={"summary": "They agreed on the boat."}
    )
    assert ended.status_code == 200, ended.text
    conversation_closing.close_due(talk.session, conversations.now())
    first, rest = closings(talk, talk.conversation(str(current.id)))
    assert (first.reason, rest.reason, rest.summary) == (
        "held",
        "ended",
        "They agreed on the boat.",
    )
    later = [m["text"] for m in parts_of(kept, rest)]
    assert "Back to business." in later
    assert "Meet me at the docks." not in later


def test_holding_respects_the_hold_limit(talk: Talk, fake: FakeHistory, kept: Path) -> None:
    current = busy(talk)
    first = talk.asked(talk.cass, talk.cora, [talk.agnes])["conversation"]
    joined(talk.troupe.player, first["request"]["id"], hold_id=str(current.id))
    talk.work()
    dora = member_character(talk.troupe, talk.cass, "Dora Finch")
    second = talk.asked(talk.cass, dora, [talk.agnes])["conversation"]
    [mine] = page(talk.troupe.player, second["id"])["request"]["answers"]
    assert [c["title"] for c in mine["hold_choices"]] == ["#agnes-wren-cora-lind"]

    # One on hold already, the troupe's limit (1 by default).
    refused = answer(talk.troupe.player, second["request"]["id"], "join", hold_id=str(first["id"]))
    assert refused.status_code == 409
    assert refused.json()["detail"] == (
        "Agnès Wren has as many conversations on hold as Lords of the Night allows (1): take"
        " one off hold, or end one, first."
    )
    assert talk.conversation(first["id"]).held_at is None

    # Its storytellers raise it for her (#1509), and she can.
    raised = talk.troupe.storyteller.client.put(
        f"/characters/{talk.agnes}/conversations/limits",
        json={"troupe_id": talk.troupe.id, "most_held": 2},
    )
    assert raised.status_code == 204, raised.text
    assert any(
        "set Agnès Wren's limit of conversations on hold to 2, where the troupe's is 1." in m
        for m in talk.log()
    )
    joined(talk.troupe.player, second["request"]["id"], hold_id=str(first["id"]))
    agnes = talk.character(talk.agnes).id
    assert conversations.held_count(talk.session, [agnes]) == {agnes: 2}

    # The troupe's setting, with an (i) on its page, from 0 to 20.
    assert talk.settings_put(most_held=21).status_code == 422
    assert talk.settings_put(most_held=0, lapse_hours=48).status_code == 204
    shown = talk.between()["conversations"]
    assert (shown["most_held"], shown["lapse_hours"]) == (0, 48)


# --- turning away, and leaving word ------------------------------------------------------------


def test_turning_away_ends_the_request_with_word_left_and_never_a_letter(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    busy(talk)
    asked = talk.asked(talk.cass, talk.cora, [talk.agnes])["conversation"]
    request_id = asked["request"]["id"]
    # Keep it waiting first: it stays waiting.
    kept_waiting = answer(talk.troupe.player, request_id, "keep")
    assert kept_waiting.status_code == 200
    assert kept_waiting.json()["state"] == "waiting"
    assert kept_waiting.json()["answers"][0]["kept_at"] is not None
    # Word is left only once it is turned away.
    early = talk.cass.client.put(f"/conversation-requests/{request_id}/word", json={"text": "Hi"})
    assert early.status_code == 409

    turned = answer(talk.troupe.player, request_id, "turn-away")

    assert turned.status_code == 200, turned.text
    assert turned.json()["state"] == "turned_away"
    # The conversation never opened, so it is gone: Cora can ask again.
    assert talk.session.get(Conversation, uuid.UUID(asked["id"])) is None
    assert any(
        "Agnès Wren turned away your request for a private conversation with Agnès Wren and"
        " Cora Lind. You can leave word" in n
        for n in talk.bell_of(talk.cass)
    )
    # Only the asker leaves word, once, and briefly.
    assert (
        talk.troupe.player.client.put(
            f"/conversation-requests/{request_id}/word", json={"text": "No."}
        ).status_code
        == 403
    )
    too_long = talk.cass.client.put(
        f"/conversation-requests/{request_id}/word", json={"text": "x" * 501}
    )
    assert too_long.status_code == 422
    word = "The Prince will hear of this, Agnès."
    left = talk.cass.client.put(f"/conversation-requests/{request_id}/word", json={"text": word})
    assert left.status_code == 200, left.text
    assert left.json()["word"] == word
    again = talk.cass.client.put(f"/conversation-requests/{request_id}/word", json={"text": "!"})
    assert again.status_code == 409

    # Agnès's player reads it with the request, and is told; it is never a letter.
    assert any(
        f"Cora Lind left word with the request Agnès Wren turned away: “{word}”" in n
        for n in talk.bell_of(talk.troupe.player)
    )
    [theirs] = requests_of(talk.troupe.player, talk.agnes)
    assert (theirs["state"], theirs["word"], theirs["can_leave_word"]) == (
        "turned_away",
        word,
        False,
    )
    assert talk.session.scalar(select(func.count()).select_from(Letter)) == 0
    assert any("turned away Cora Lind's request" in m for m in talk.log())
    assert talk.ask(talk.cass, talk.cora, [talk.agnes]).status_code == 200


def test_a_request_of_three_waits_for_each_busy_one(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    current = busy(talk)
    group = talk.asked(talk.cass, talk.cora, [talk.agnes, talk.marcus], "The Boathouse")
    conversation = group["conversation"]
    request_id = conversation["request"]["id"]
    # Every busy one gets it.
    assert [a["name"] for a in conversation["request"]["answers"]] == ["Agnès Wren", "Marcus Vale"]
    assert any("Cora Lind asks Marcus Vale" in n for n in talk.bell_of(talk.bram))

    joined(talk.troupe.player, request_id, hold_id=str(current.id))

    # It opens only once each has joined.
    assert talk.conversation(conversation["id"]).state == "asking"
    assert any(
        "Agnès Wren joined your request for a private conversation with Agnès Wren, Cora Lind"
        " and Marcus Vale. It waits for Marcus Vale." in n
        for n in talk.bell_of(talk.cass)
    )
    # Their conversation on hold, Marcus has room, so joins without holding one.
    [marcus] = [a for a in page(talk.bram, conversation["id"])["request"]["answers"] if a["mine"]]
    assert marcus["needs_hold"] is False
    joined(talk.bram, request_id)
    assert talk.conversation(conversation["id"]).state == "queued"


def test_one_turning_away_a_request_of_three_ends_it(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    busy(talk)
    group = talk.asked(talk.cass, talk.cora, [talk.agnes, talk.marcus], "The Boathouse")
    request_id = group["conversation"]["request"]["id"]

    turned = answer(talk.bram, request_id, "turn-away")

    assert turned.status_code == 200, turned.text
    assert any(
        "Marcus Vale turned away Cora Lind's request for a private conversation with Agnès"
        " Wren, Cora Lind and Marcus Vale, so it has ended." in n
        for n in talk.bell_of(talk.troupe.player)
    )
    late = answer(talk.troupe.player, request_id, "join")
    assert late.status_code == 409
    assert "isn't waiting any more" in late.json()["detail"]
    # Cora asks again without Marcus: it waits for Agnès alone.
    dora = member_character(talk.troupe, talk.cass, "Dora Finch")
    again = talk.asked(talk.cass, talk.cora, [talk.agnes, dora], "The Lantern")["conversation"]
    assert again["state"] == "asking"
    assert [a["name"] for a in again["request"]["answers"]] == ["Agnès Wren"]


# --- lapsing ------------------------------------------------------------------------------------


def test_a_request_lapses_after_the_set_time(talk: Talk, fake: FakeHistory, kept: Path) -> None:
    busy(talk)
    assert talk.settings_put(most_open=1, lapse_hours=2).status_code == 204
    assert talk.settings_put(most_open=1, lapse_hours=0).status_code == 422
    asked = talk.asked(talk.cass, talk.cora, [talk.agnes])["conversation"]
    request = talk.session.get_one(ConversationRequest, uuid.UUID(asked["request"]["id"]))
    assert request.lapses_at - request.asked_at == timedelta(hours=2)

    assert (
        conversation_requests.lapse_due(talk.session, conversations.now() + timedelta(hours=1)) == 0
    )
    lapsed = conversation_requests.lapse_due(
        talk.session, conversations.now() + timedelta(hours=2, minutes=1)
    )

    assert lapsed == 1
    talk.session.refresh(request)
    assert request.state == "lapsed"
    assert talk.session.get(Conversation, uuid.UUID(asked["id"])) is None
    assert any(
        "Your request for a private conversation with Agnès Wren and Cora Lind lapsed: Agnès"
        " Wren didn't join in time." in n
        for n in talk.bell_of(talk.cass)
    )
    assert any(
        "Cora Lind's request for a private conversation" in n
        for n in talk.bell_of(talk.troupe.player)
    )
    assert any("lapsed: Agnès Wren didn't join in time." in m for m in talk.log())
    # Answering it now is refused.
    late = answer(talk.troupe.player, str(request.id), "join")
    assert late.status_code == 409
    # By default it lasts a day.
    assert talk.settings_put(most_open=1).status_code == 204
    again = talk.asked(talk.cass, talk.cora, [talk.agnes])["conversation"]
    fresh = talk.session.get_one(ConversationRequest, uuid.UUID(again["request"]["id"]))
    assert fresh.lapses_at - fresh.asked_at == timedelta(hours=24)


def test_its_asker_withdraws_a_request(talk: Talk, fake: FakeHistory, kept: Path) -> None:
    busy(talk)
    asked = talk.asked(talk.cass, talk.cora, [talk.agnes])["conversation"]
    request_id = asked["request"]["id"]
    assert answer(talk.troupe.player, request_id, "withdraw").status_code == 403

    withdrawn = answer(talk.cass, request_id, "withdraw")

    assert withdrawn.status_code == 200, withdrawn.text
    assert withdrawn.json()["state"] == "withdrawn"
    assert talk.session.get(Conversation, uuid.UUID(asked["id"])) is None
    assert any("Cora Lind withdrew their request" in n for n in talk.bell_of(talk.troupe.player))


# --- the requests log --------------------------------------------------------------------------


def test_the_log_shows_each_side_its_own_and_staff_every_one(
    talk: Talk, fake: FakeHistory, kept: Path
) -> None:
    busy(talk)
    by_cora = talk.asked(talk.cass, talk.cora, [talk.agnes])["conversation"]
    answer(talk.troupe.player, by_cora["request"]["id"], "turn-away")
    by_cora_again = talk.asked(talk.cass, talk.cora, [talk.marcus])["conversation"]
    assert by_cora_again["state"] == "asking"

    # Agnès's player sees the one Agnès was asked; Marcus's player only Marcus's.
    agnes_log = requests_of(talk.troupe.player, talk.agnes)
    assert [(r["asked_as"], r["state"]) for r in agnes_log] == [("Cora Lind", "turned_away")]
    marcus_log = requests_of(talk.bram, talk.marcus)
    assert [(r["asked_as"], r["state"]) for r in marcus_log] == [("Cora Lind", "waiting")]
    # Cora's player sees both she asked.
    assert len(requests_of(talk.cass, talk.cora)) == 2
    # Nobody else reads another's.
    assert talk.bram.client.get(f"/characters/{talk.agnes}/conversation-requests").status_code in (
        403,
        404,
    )
    # Staff see every one, on the character and for the troupe.
    assert len(requests_of(talk.troupe.storyteller, talk.agnes)) == 1
    every = talk.staff()["requests"]
    assert sorted((r["asked_as"], r["answers"][0]["name"], r["state"]) for r in every) == [
        ("Cora Lind", "Agnès Wren", "turned_away"),
        ("Cora Lind", "Marcus Vale", "waiting"),
    ]
    assert (
        talk.troupe.player.client.get(f"/troupes/{talk.troupe.id}/conversations").status_code == 403
    )


# --- in Horatio ---------------------------------------------------------------------------------


def test_in_horatio_holding_stops_writing_on_its_page_and_needs_no_discord(
    here: Here, no_discord: NoDiscord, kept: Path
) -> None:
    assert here.settings_put(most_open=1).status_code == 204
    current = here.asked()
    assert current["state"] == "made"
    here.sent(here.troupe.player, current["id"], "Meet me at the docks.")
    asked = here.asked(here.cass, here.cora, [here.agnes])
    assert asked["state"] == "asking"
    # Nobody writes in it while it waits.
    assert here.send(here.cass, asked["id"], "Hello?").status_code == 409

    done = joined(here.troupe.player, asked["request"]["id"], hold_id=current["id"])

    assert done["state"] == "joined"
    # The held one: its messages still read, Horatio says so, and nobody writes.
    messages = here.messages(here.bram, current["id"])
    texts = [m["text"] for m in messages["messages"]]
    assert texts[0] == "Meet me at the docks."
    assert "Agnès Wren put this conversation on hold" in texts[-1]
    assert messages["why_not"].startswith("It is on hold")
    assert here.send(here.bram, current["id"], "Hello?").status_code == 409
    # The new one is open at once.
    assert here.conversation(asked["id"]).state == "made"
    here.sent(here.cass, asked["id"], "We must talk.")
    # Nothing to pull back: no history is kept until it closes.
    assert closings_count(here, current["id"]) == 0

    # Ended, the new one frees Agnès; taken off hold, the old one is written in again.
    assert (
        here.cass.client.post(
            f"/conversations/{asked['id']}/end", json={"summary": "Cora warned Agnès."}
        ).status_code
        == 200
    )
    conversation_closing.close_due(here.session, conversations.now())
    unheld = here.troupe.player.client.post(f"/conversations/{current['id']}/unhold")
    assert unheld.status_code == 200, unheld.text
    here.sent(here.bram, current["id"], "Back to business.")
    assert (
        "took this conversation off hold"
        in here.messages(here.bram, current["id"])["messages"][-2]["text"]
    )


def closings_count(here: Here, conversation_id: str) -> int:
    from horatio.models import ConversationClosing

    return (
        here.session.scalar(
            select(func.count())
            .select_from(ConversationClosing)
            .where(ConversationClosing.conversation_id == uuid.UUID(conversation_id))
        )
        or 0
    )
