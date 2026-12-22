"""A troupe with one of everything a route's address can name, and the people a policy lets
in or refuses (tests.route_access), for tests/test_route_access.py."""

import inspect
import re
import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, date, datetime, timedelta
from typing import Any, get_args, get_origin

from fastapi import UploadFile
from fastapi.routing import iter_route_contexts
from fastapi.testclient import TestClient
from httpx2 import Response
from pydantic import BaseModel, TypeAdapter
from sqlalchemy import Connection, select
from sqlalchemy.orm import Session

from horatio import models, production
from horatio.app import SAFE_METHODS, app
from horatio.rules.store import sync_rule_set
from tests.api_helpers import Person, Troupe, new_character, sign_up
from tests.conftest import ghoul_rule_set
from tests.route_access import ACCESS

PATH_PARAM = re.compile(r"{(\w+)(?::\w+)?}")
NOW = datetime.now(UTC)
LATER = NOW + timedelta(days=7)


def changing_routes() -> Iterator[tuple[str, Callable[..., Any]]]:
    """Every route of the app that isn't only read, as tests.route_access writes one,
    and its endpoint."""
    for route in iter_route_contexts(app.routes):
        for method in sorted(set(route.methods or ()) - SAFE_METHODS):
            path = (route.path or "").removeprefix("/api")
            assert route.endpoint is not None
            yield f"{method} {path}", route.endpoint


ROUTES = dict(changing_routes())


class World(Troupe):
    """The troupe of tests.api_helpers, with another troupe beside it, a second player,
    a character of each kind, and one row of everything a route's address starts with."""

    def __init__(self, client_for: Callable[[], TestClient], session: Session) -> None:
        super().__init__(client_for, session)
        sync_rule_set(session, ghoul_rule_set())
        self.anonymous = client_for()
        self.custodian_off = sign_up(
            client_for, "offduty", custodian=True, session=session, switched_on=False
        )
        self.rival = sign_up(client_for, "rival")
        self.other = sign_up(client_for, "other")
        made = self.custodian.client.post(
            "/troupes", json={"name": "The Other Court", "lead_handle": self.rival.handle}
        )
        assert made.status_code == 201, made.text
        self.elsewhere: str = made.json()["id"]
        self.pc = self.at_home(self.player, "Agnes")
        self.others_pc = self.at_home(self.other, "Bram")
        npc = self.storyteller.client.post(f"/troupes/{self.id}/npcs", json={"name": "The Prince"})
        assert npc.status_code == 201, npc.text
        self.npc: str = npc.json()["id"]
        # The Embrace asks first that it is a ghoul's.
        self.ghoul = str(
            self.add(
                models.Character(
                    player_id=uuid.UUID(self.player.id),
                    home_troupe_id=uuid.UUID(self.id),
                    creation_completed_at=NOW,
                    status="active",
                    splat="ghoul",
                    name="Corin",
                )
            )
        )
        self.add(
            models.TroupeMembership(
                troupe_id=uuid.UUID(self.id), character_id=uuid.UUID(self.ghoul), joined_at=NOW
            )
        )
        # Off, these refuse everyone alike before they ask who it is.
        here = session.get_one(models.Troupe, uuid.UUID(self.id))
        here.game_xp = {"absentee": True}
        here.downtime_production = True
        here.letters = {"burning": True}
        here.at_game_requests = True
        here.boons = True
        here.blood_bonds = "staff"
        self.first = self.rows()

    @contextmanager
    def undone(self) -> Iterator[None]:
        """Put everything back as it was, whatever the routes sent meanwhile commit."""
        connection = self.session.get_bind()
        assert isinstance(connection, Connection)
        self.session.commit()
        before = connection.begin_nested()
        try:
            yield
        finally:
            self.session.rollback()
            before.rollback()
            self.session.expire_all()

    def person(self, name: str) -> Person:
        return getattr(self, name)

    def send(self, client: TestClient, route: str, given: dict[str, Any] | None = None) -> Response:
        """The route, asked about what is here: with what `given` says in its body, and
        otherwise the least it reads. An id is `given` by its name here, as "{npc}"."""
        endpoint = ROUTES[route]
        method, address = self.address(route, endpoint)
        sent = dict(body_for(route, endpoint))
        if isinstance(sent.get("json"), dict):
            here = {"troupe_id": self.id} if "troupe_id" in sent["json"] else {}
            words = {
                k: v.format_map(vars(self)) if isinstance(v, str) else v
                for k, v in (given or {}).items()
            }
            sent["json"] = sent["json"] | here | words
        return client.request(method, address, **sent)

    def at_home(self, player: Person, name: str) -> str:
        character_id = new_character(self, player, name)
        asked = player.client.post(
            f"/characters/{character_id}/home-troupe", json={"troupe_id": self.id}
        ).json()
        approved = self.lead.client.post(f"/approvals/{asked['id']}/approve", json={})
        assert approved.status_code == 200, approved.text
        return character_id

    def add(self, row: Any) -> uuid.UUID:
        self.session.add(row)
        self.session.flush()
        return row.id

    def rows(self) -> dict[str, str]:
        """What each address starts with, before its first id, and the id of one."""
        add = self.add
        troupe, pc = uuid.UUID(self.id), uuid.UUID(self.pc)
        player, staff = uuid.UUID(self.player.id), uuid.UUID(self.storyteller.id)
        game = add(models.ScheduledGame(troupe_id=troupe, starts_at=NOW, ends_at=LATER))
        self.game = str(game)
        cycle = add(
            models.DowntimeCycle(
                troupe_id=troupe,
                name="October",
                status="open",
                closes_at=LATER,
                grace_ends_at=LATER,
            )
        )
        participant = add(
            models.CycleParticipant(
                cycle_id=cycle, character_id=pc, allowance={}, allowance_breakdown={}
            )
        )
        self.participant = str(participant)
        submission = add(models.Submission(participant_id=participant, status="submitted"))
        # A Produce action, as only one is asked whether staff approve what it makes.
        question = add(
            models.Question(
                cycle_id=cycle,
                position=1,
                kind=production.PRODUCE,
                action_kind="any",
                prompt="What?",
            )
        )
        answer = add(
            models.Answer(
                submission_id=submission,
                question_id=question,
                body="",
                structured={production.RECIPE: next(iter(production.recipes()))},
            )
        )
        add(models.RandomTable(troupe_id=troupe, name="x", entries=["A rat"]))
        quest = add(models.Quest(troupe_id=troupe, name="The sire", created_by=staff))
        shared = add(models.SharedBackground(troupe_id=troupe, name="Docks", background="Haven"))
        entry = add(
            models.InfluenceEntry(
                troupe_id=troupe,
                type="elite",
                number=1,
                happened_at=NOW,
                name="Agnes",
                source="hand",
                needs_details=True,
            )
        )

        def letter(state: str) -> uuid.UUID:
            return add(
                models.Letter(
                    troupe_id=troupe,
                    sender_id=pc,
                    sender_name="Agnes",
                    written_by_id=player,
                    state=state,
                )
            )

        found = {
            "cycles": cycle,
            "responses": add(models.Response(answer_id=answer)),
            "nominations": add(
                models.Nomination(cycle_id=cycle, participant_id=participant, text="Bram")
            ),
            "deliveries": add(
                models.Delivery(
                    submission_id=submission, channel="discord", message="Hello", sent_by=staff
                )
            ),
            "quests": quest,
            "quest-requests": add(
                models.QuestRequest(
                    troupe_id=troupe, character_id=pc, requested_by=player, objective="Find him"
                )
            ),
            "approvals": add(
                models.Approval(
                    character_id=pc, troupe_id=troupe, kind="sheet_change", requested_by=player
                )
            ),
            "maps": add(models.Map(troupe_id=troupe, name="The city", kind="image")),
            "locations": add(
                models.Location(troupe_id=troupe, name="Elysium", kind="standard", rating=1)
            ),
            "posts": add(
                models.Post(
                    troupe_id=troupe,
                    kind="announcement",
                    title="Tonight",
                    author_id=staff,
                    status="published",
                    published_at=NOW,
                )
            ),
            "agencies": add(models.NewsAgency(troupe_id=troupe, name="The Herald")),
            "blog/articles": add(
                models.BlogPost(
                    author_id=uuid.UUID(self.narrator.id), title="Boons 101", slug="boons-101"
                )
            ),
            "shared-backgrounds": shared,
            "shared-background-entries": add(
                models.SharedBackgroundEntry(
                    background_id=shared,
                    kind="contribution",
                    character_id=pc,
                    dots=1,
                    happened_at=NOW,
                    name="Agnes",
                )
            ),
            "influence-entries": entry,
            "influence-effects": add(
                models.InfluenceEffect(
                    troupe_id=troupe,
                    kind="attack",
                    type="elite",
                    levels=1,
                    starts_at=NOW,
                    ends_at=LATER,
                )
            ),
            "influence-blocks": add(models.InfluenceBlock(entry_id=entry, added_by=staff)),
            # Its writer's while it is a draft, and staff's once it is sent.
            "letters": letter("draft"),
            "letters/sent": letter("waiting"),
            "requests": add(
                models.GameRequest(
                    troupe_id=troupe,
                    game_id=game,
                    character_id=pc,
                    asked_by_id=player,
                    kind="rules",
                )
            ),
            "projects": add(
                models.Project(
                    character_id=pc,
                    troupe_id=troupe,
                    name="A ritual",
                    kind="research",
                    target=3,
                    started_by=player,
                )
            ),
            "in-character-messages": add(
                models.InCharacterMessage(
                    troupe_id=troupe,
                    character_id=uuid.UUID(self.npc),
                    sent_by=staff,
                    channel="1",
                    message_id="1",
                    body="Kneel.",
                )
            ),
            "backstory-sets": (
                a_set := add(
                    models.BackstoryQuestionSet(troupe_id=troupe, name="Mortal life", position=1)
                )
            ),
            "backstory-questions": add(
                models.BackstoryQuestion(set_id=a_set, position=1, kind="short", text="Who?")
            ),
            "teachings": add(
                models.Teaching(
                    character_id=uuid.UUID(self.others_pc),
                    troupe_id=troupe,
                    trait_definition_id=self.session.scalars(
                        select(models.TraitDefinition.id).limit(1)
                    ).one(),
                    rating=1,
                    teacher_id=pc,
                    teacher_name="Agnes",
                    status="asked",
                )
            ),
            "clan-logos": add(
                models.ClanLogo(
                    splat="vampire", clan="Toreador", image_id=uuid.uuid4(), uploaded_by=staff
                )
            ),
            "blog/tags": add(models.BlogTag(name="Court life", slug="court-life")),
            "troupe-requests": add(models.TroupeRequest(requester_id=player, name="New Court")),
            "two-step/passkeys": add(
                models.Passkey(user_id=player, credential_id=b"1", public_key=b"1", name="Phone")
            ),
            "notification-settings/devices": add(
                models.PushDevice(
                    user_id=player,
                    endpoint="https://push.test/1",
                    p256dh="1",
                    auth="1",
                    name="Phone",
                )
            ),
            "account/sessions": add(
                models.Session(user_id=player, token_hash="another", expires_at=LATER)
            ),
            "conversations": (
                talk := add(
                    models.Conversation(
                        troupe_id=troupe, state="made", asked_by_id=player, asked_at=NOW
                    )
                )
            ),
            "conversation-requests": add(
                models.ConversationRequest(
                    troupe_id=troupe,
                    conversation_id=talk,
                    title="A quiet word",
                    names="Agnes",
                    asked_by_id=player,
                    asked_as_id=pc,
                    asked_as_name="Agnes",
                    asked_at=NOW,
                    lapses_at=LATER,
                )
            ),
        }
        add(
            models.ConversationMember(conversation_id=talk, character_id=pc, character_name="Agnes")
        )
        ids = {start: str(found_id) for start, found_id in found.items()}
        return ids | {
            "troupes": self.id,
            "yorick-imports": self.id,
            "boon-imports": self.id,
            "tools/npc-picks": self.id,
            "blog/authors": "agnes",
            "players": self.player.id,
            "two-step/reset": self.player.id,
        }

    def address(self, route: str, endpoint: Callable[..., Any]) -> tuple[str, str]:
        """The route's method and path, about what is here: its first id is a real one's,
        so a 404 isn't for want of it."""
        policy = ACCESS[route]
        method, path = route.split(" ")
        character = getattr(self, policy.of)
        known = {
            "character_id": character,
            "game_id": self.game,
            "user_id": self.player.id,
            "troupe_id": self.id,
            "participant_id": self.participant,
            "splat": "vampire",
            "kind": "discord",
            "token": "x",
        }
        start = path[1:].partition("/{")[0]
        if start == "letters" and policy.action:
            start = "letters/sent"
        types = inspect.signature(endpoint).parameters
        for number, name in enumerate(PATH_PARAM.findall(path)):
            if name in known:
                value = known[name]
            elif number == 0:
                assert start in self.first, f"Add a row to World.rows() for {route}"
                value = self.first[start]
            else:
                value = str(sample(TypeAdapter(types[name].annotation).json_schema()))
            path = PATH_PARAM.sub(value, path, count=1)
        return method, path


def sample(schema: dict[str, Any], outer: dict[str, Any] | None = None) -> Any:
    """The least a JSON schema allows: only what it requires, and as small as it may be."""
    defs: dict[str, Any] = schema.get("$defs", outer or {})
    if "$ref" in schema:
        return sample(defs[schema["$ref"].rpartition("/")[2]], defs)
    if "const" in schema:
        return schema["const"]
    if "enum" in schema:
        return schema["enum"][0]
    for one_of in ("anyOf", "oneOf", "allOf"):
        if one_of in schema:
            return sample(schema[one_of][0], defs)
    match schema.get("type"):
        case "object":
            fields = schema.get("properties", {})
            # A constant is what tells one alternative from another, required or not.
            needed = {*schema.get("required", ()), *(n for n, f in fields.items() if "const" in f)}
            return {name: sample(fields[name], defs) for name in fields if name in needed}
        case "array":
            return [sample(schema["items"], defs) for _ in range(schema.get("minItems", 0))]
        case "integer" | "number":
            return schema.get("minimum", schema.get("exclusiveMinimum", 0) + 1)
        case "boolean":
            return False
        case "null":
            return None
        case _:
            pass
    match schema.get("format"):
        case "uuid":
            return str(uuid.uuid4())
        case "date":
            return date.today().isoformat()
        case "date-time":
            return NOW.isoformat()
        case _:
            return "x" * max(schema.get("minLength", 1), 1)


# What is sent where the least a schema allows is not enough.
SENT: dict[str, dict[str, Any]] = {
    # Each setting has its own line of TROUPE_POLICY: this is one of the house rules'.
    "PATCH /troupes/{troupe_id}": {"json": {"time_zone": "Europe/London"}},
    "DELETE /troupes/{troupe_id}/scenes": {"params": {"unused_since": NOW.isoformat()}},
    "POST /players/{user_id}/email-change": {"json": {"email": "new@example.com"}},
    "POST /characters/{character_id}/play/modifiers": {
        "json": {"label": "Rain", "amount": 1, "pools": "all"}
    },
    "POST /responses/{response_id}/items": {
        "json": {"quality": {"item_id": str(uuid.uuid4()), "name": "Sharp"}}
    },
    "POST /clan-logos": {
        "data": {"clan": "Toreador"},
        "files": {"file": ("a.png", b"x", "image/png")},
    },
}


def body_for(route: str, endpoint: Callable[..., Any]) -> dict[str, Any]:
    """The least the route reads, as arguments for the client: what it is sent is
    checked before who sends it, so a refusal needs a body that passes."""
    if route in SENT:
        return SENT[route]
    for parameter in inspect.signature(endpoint).parameters.values():
        kind = parameter.annotation
        bare = get_args(kind)[0] if get_origin(kind) is not None and get_args(kind) else kind
        if bare is UploadFile or bare == list[UploadFile]:
            return {"files": {parameter.name: ("a.png", b"x", "image/png")}}
        if parameter.name in ("body", "changes") and bare is not bytes:
            return {"json": sample(TypeAdapter(kind).json_schema())}
        if isinstance(kind, type) and issubclass(kind, BaseModel):
            return {"json": sample(TypeAdapter(kind).json_schema())}
    return {}
