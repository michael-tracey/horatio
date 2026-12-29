"""Private Discord conversations between characters (#1465, horatio.conversations):
asking for one from the Play View or the character page, a character's conversations,
a conversation's own page, and the staff's side under Game night: the requests
waiting for approval, every conversation and the troupe's settings. A request for a
busy character, answered by its player, and each character's requests log; taking a
conversation off hold (#1508, horatio.conversation_requests)."""

import uuid
from datetime import datetime
from typing import Any, Literal

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import (
    between_characters,
    conversation_closing,
    conversation_departures,
    conversation_ending,
    conversation_holding,
    conversation_messages,
    conversation_reading,
    conversation_requests,
    conversations,
    whos_who,
)
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.connectors import SendError
from horatio.conversation_storage import NOT_SET_UP, storage
from horatio.models import (
    Character,
    Conversation,
    ConversationPrompt,
    ConversationRequest,
    Troupe,
    TroupeMembership,
    User,
)
from horatio.permissions import playable_character, visible_character

router = APIRouter(tags=["conversations"])

State = Literal["waiting", "asking", "queued", "made", "closed"]
# Where a request for busy characters stands (#1508), and each one's answer.
RequestState = Literal["waiting", "joined", "turned_away", "lapsed", "withdrawn"]
Answer = Literal["waiting", "joined", "turned_away"]
Mode = Literal["off", "open", "approval"]
# Where conversations are held (#1510).
Place = Literal["discord", "horatio"]


class ConversationMemberOut(BaseModel):
    character_id: uuid.UUID | None
    name: str
    kind: str | None
    # When and why it left: taken out, Final Death, or retired. None while it is in it.
    left_at: datetime | None
    left_why: str | None
    # Whether the viewer can take it out.
    can_take_out: bool


class ConversationWaitingOut(BaseModel):
    # Someone Horatio can't let in yet, and why: not on the server, a storyteller to
    # confirm their Discord username, or no Discord account Horatio knows.
    name: str
    status: str


class ConversationProblemOut(BaseModel):
    kind: str
    note: str
    fix: str | None
    since: datetime


class ConversationPromptOut(BaseModel):
    """Horatio's question once a character left a conversation of three or more,
    dead or retired (#1465): Archive this channel or Keep it going, as on Discord."""

    id: uuid.UUID
    character_name: str
    # Why they left: "final_death" or "retired".
    why: str | None
    # What was chosen, and by whom: "archive" still to be taken back with Undo.
    choice: Literal["archive", "keep"] | None
    chosen_by: str | None
    can_choose: bool


class HoldChoiceOut(BaseModel):
    id: uuid.UUID
    title: str


class RequestAnswerOut(BaseModel):
    """One busy character a request waits for (#1508), and what its player did."""

    character_id: uuid.UUID | None
    name: str
    answer: Answer
    answered_at: datetime | None
    # When its player chose to keep it waiting.
    kept_at: datetime | None
    # The conversation it put on hold to join, by name.
    held: str | None
    # For the viewer, its player, while it waits: whether they must put one of its
    # conversations on hold to join, those they can, and why they can't join now.
    mine: bool = False
    needs_hold: bool = False
    hold_choices: list[HoldChoiceOut] = []
    why_not_join: str | None = None


class ConversationRequestOut(BaseModel):
    """A request for a conversation waiting for its busy characters (#1508), or one
    that ended, as the requests log keeps it."""

    id: uuid.UUID
    troupe_id: uuid.UUID
    troupe_name: str
    # Its conversation, while there is one to go to.
    conversation_id: uuid.UUID | None
    title: str
    names: str
    asked_by: str
    asked_as: str
    asked_as_id: uuid.UUID | None
    asked_at: datetime
    lapses_at: datetime
    state: RequestState
    ended_at: datetime | None
    # Word its asker left once it was turned away.
    word: str | None
    word_at: datetime | None
    answers: list[RequestAnswerOut]
    # Whether the viewer asked it, and what they can do with it.
    mine: bool
    can_withdraw: bool
    can_leave_word: bool


class ConversationOut(BaseModel):
    id: uuid.UUID
    troupe_id: uuid.UUID
    troupe_name: str
    state: State
    # Where it is held: a channel on Discord, or in Horatio (#1510).
    place: Place = "discord"
    # Its channel's name as it is, or as it will be: "#agnes-wren-marcus-vale".
    title: str
    # Whether its asker chose the name (a conversation of three or more).
    chosen: bool
    # The channel on Discord, once made.
    link: str | None
    # What holds it up, in words.
    note: str | None
    waiting_for: list[ConversationWaitingOut]
    members: list[ConversationMemberOut]
    asked_by: str
    asked_at: datetime
    made_at: datetime | None
    # Marked to close (#1466 closes it): when, and why.
    closing_at: datetime | None
    closing_reason: str | None
    closed_at: datetime | None
    # When anyone last wrote in it, as the daily check found (#1466).
    last_active_at: datetime | None = None
    # The conversation of the same characters its members were pointed to.
    merged_into_id: uuid.UUID | None
    can_add: bool
    can_rename: bool
    # Adding a third character to two needs a name chosen.
    needs_name_to_add: bool
    # For the troupe's running staff: what the daily check found wrong.
    problems: list[ConversationProblemOut]
    can_fix: bool
    can_decide: bool
    # Horatio's questions still open, once a character in it died or retired.
    prompts: list[ConversationPromptOut] = []
    # Held in Horatio: someone else wrote in it since the viewer last read it.
    unread: bool = False
    # Whether the viewer can end it (#1507): a member, of one under way.
    can_end: bool = False
    # Who ended it, while it closes.
    ended_by: str | None = None
    # On hold (#1508): since when, who put it on hold and as which character, and
    # whether the viewer takes it off hold.
    held_at: datetime | None = None
    held_by: str | None = None
    held_as: str | None = None
    can_unhold: bool = False
    # Asking (#1508): the request waiting for its busy characters.
    request: ConversationRequestOut | None = None


class ConversationLimitsOut(BaseModel):
    """For the troupe's running staff (#1509): the troupe's limits on open conversations
    and on those on hold (#1508), and the character's own over each, None where it has
    none."""

    most_open: int
    own_most_open: int | None
    most_held: int = conversations.MOST_HELD
    own_most_held: int | None = None
    # Whether the viewer changes it: the troupe's storytellers.
    can_change: bool


class ConversationLimitsIn(BaseModel):
    """A character's own limits in a troupe (#1509): each one sent is set, or with null
    goes back to the troupe's; one left out stays as it is. 0 open: it can't be in a
    conversation; 0 on hold (#1508): it can't put one on hold."""

    troupe_id: uuid.UUID
    most_open: int | None = Field(default=None, ge=0, le=conversations.MOST_OPEN_LIMIT)
    most_held: int | None = Field(default=None, ge=0, le=conversations.MOST_HELD_LIMIT)


class ConversationTroupeOut(BaseModel):
    troupe_id: uuid.UUID
    troupe_name: str
    # Why nobody can ask from Horatio's pages there now, or None.
    unavailable: str | None
    # Why the viewer can't ask now (turned off for them, say), or None when they can.
    why_not: str | None
    mode: Mode
    most_characters: int
    # Where a conversation asked for now is held (#1510).
    place: Place = "discord"
    # Asking as the character, its player; or on its behalf, as running staff.
    as_player: bool
    on_behalf: bool
    # For the troupe's running staff alone: the character's limits there.
    limits: ConversationLimitsOut | None = None


class CharacterConversationsOut(BaseModel):
    troupes: list[ConversationTroupeOut]
    conversations: list[ConversationOut]


class ConversationChoiceOut(BaseModel):
    id: uuid.UUID
    name: str
    kind: str
    # The titles it holds in the troupe, for the picker.
    title: str


class ConversationAsk(BaseModel):
    troupe_id: uuid.UUID
    # The others, beside the character asked from.
    others: list[uuid.UUID] = Field(min_length=1, max_length=conversations.MOST_CHARACTERS_LIMIT)
    # Needed with three or more characters.
    name: str | None = Field(default=None, max_length=200)


class ConversationAsked(BaseModel):
    conversation: ConversationOut
    # It was there already, made, queued or waiting: the asker is taken to it.
    existing: bool


class ConversationAdd(BaseModel):
    character_id: uuid.UUID
    name: str | None = Field(default=None, max_length=200)


class ConversationName(BaseModel):
    name: str = Field(max_length=200)


class ConversationRefusal(BaseModel):
    reason: str = Field(default="", max_length=1000)


class ConversationChoice(BaseModel):
    choice: Literal["archive", "keep", "undo"]


class ConversationFix(BaseModel):
    how: Literal["fix", "remake"]


class ConversationEnd(BaseModel):
    # What happened, in a few sentences: kept with its history.
    summary: str = Field(max_length=conversation_ending.SUMMARY_LIMIT)


class ConversationRulesIn(BaseModel):
    mode: Mode
    most_characters: int = Field(ge=2, le=conversations.MOST_CHARACTERS_LIMIT)
    most_open: int = Field(ge=1, le=conversations.MOST_OPEN_LIMIT)
    # Days without a message before a conversation closes, its history kept (#1466).
    idle_days: int = Field(
        default=conversations.IDLE_DAYS,
        ge=conversation_closing.IDLE_DAYS_LEAST,
        le=conversation_closing.IDLE_DAYS_MOST,
    )
    # Hours a character waits after a conversation it was in ends (#1507).
    cooldown_hours: int = Field(
        default=conversations.COOLDOWN_HOURS, ge=0, le=conversations.COOLDOWN_HOURS_MOST
    )
    # The most conversations on hold for one character, and the hours a request
    # waiting for a busy character lasts before it lapses (#1508).
    most_held: int = Field(default=conversations.MOST_HELD, ge=0, le=conversations.MOST_HELD_LIMIT)
    lapse_hours: int = Field(
        default=conversations.LAPSE_HOURS,
        ge=conversations.LAPSE_HOURS_LEAST,
        le=conversations.LAPSE_HOURS_MOST,
    )


class ConversationSettingsIn(ConversationRulesIn):
    # Where conversations asked for from now on are held (#1510); None leaves it as it is.
    place: Place | None = None


class ConversationSettingsOut(ConversationRulesIn):
    # Where conversations asked for now are held (#1510).
    place: Place = "discord"
    # How many conversations still open are held in the other place.
    open_elsewhere: int = 0


class ConversationPlayerOut(BaseModel):
    id: uuid.UUID
    name: str
    handle: str


class StaffConversationsOut(BaseModel):
    settings: ConversationSettingsOut
    # Whether the viewer changes the settings, approves and stops players.
    can_decide: bool
    unavailable: str | None
    # Why no conversation can close here, its history kept, or None when one can.
    closing_waits: str | None
    waiting: list[ConversationOut]
    conversations: list[ConversationOut]
    # Every request for a busy character (#1508), newest first: the requests log.
    requests: list[ConversationRequestOut] = []


class RequestAnswerIn(BaseModel):
    # Which of the viewer's busy characters answers; left out, the first still to.
    character_id: uuid.UUID | None = None


class RequestJoinIn(RequestAnswerIn):
    # The conversation to put on hold to join, when the character is at its limit.
    hold_id: uuid.UUID | None = None


class RequestWordIn(BaseModel):
    text: str = Field(max_length=conversation_requests.WORD_LIMIT)


class ConversationStopIn(BaseModel):
    reason: str = Field(default="", max_length=1000)


# --- reading -------------------------------------------------------------------------------


def conversation_out(db: Session, user: User, conversation: Conversation) -> ConversationOut:
    troupe = db.get_one(Troupe, conversation.troupe_id)
    staff = conversations.running(db, user, troupe)
    found = conversations.members(db, conversation, left=True)
    kinds = {
        c.id: c.kind
        for c in db.scalars(
            select(Character).where(
                Character.id.in_([m.character_id for m in found if m.character_id])
            )
        )
    }
    out = conversations.taking_out(db, user, conversation)
    asker = db.get(User, conversation.asked_by_id)
    current = [m for m in found if m.left_at is None]
    request = conversation_requests.waiting_for(db, conversation)
    return ConversationOut(
        id=conversation.id,
        troupe_id=troupe.id,
        troupe_name=troupe.name,
        state=conversation.state,  # type: ignore[arg-type]  # one of the four
        place=conversation.place,  # type: ignore[arg-type]  # one of the two
        title=conversations.title_of(db, conversation),
        chosen=conversation.chosen_name is not None,
        link=conversations.link_of(conversation),
        note=conversation.note,
        waiting_for=[
            ConversationWaitingOut(
                name=str(w.get("name") or "Someone"), status=str(w.get("status"))
            )
            for w in (conversation.waiting or {}).values()
        ],
        members=[
            ConversationMemberOut(
                character_id=m.character_id,
                name=m.character_name,
                kind=kinds.get(m.character_id) if m.character_id else None,
                left_at=m.left_at,
                left_why=m.left_why,
                can_take_out=m.left_at is None and m.character_id in out,
            )
            for m in found
        ],
        asked_by=asker.display_name if asker else "Someone",
        asked_at=conversation.asked_at,
        made_at=conversation.made_at,
        closing_at=conversation.closing_at,
        closing_reason=conversation.closing_reason,
        closed_at=conversation.closed_at,
        last_active_at=conversation.last_active_at,
        merged_into_id=conversation.merged_into_id,
        can_add=conversations.changing(db, user, conversation),
        can_rename=conversations.renaming(db, user, conversation),
        needs_name_to_add=len(current) == 2 and conversation.chosen_name is None,
        problems=[
            ConversationProblemOut(
                kind=kind,
                note=str(p.get("note") or ""),
                fix=p.get("fix"),
                since=datetime.fromisoformat(p["since"]),
            )
            for kind, p in (conversation.problems or {}).items()
        ]
        if staff
        else [],
        can_fix=staff and conversation.state == conversations.MADE,
        can_decide=conversation.state == conversations.WAITING
        and conversations.deciding(db, user, troupe),
        prompts=prompts_out(db, user, conversation),
        unread=conversations.in_horatio(conversation)
        and conversation.state == conversations.MADE
        and conversation_messages.unread(db, user, conversation),
        can_end=conversation_ending.can_end(db, user, conversation),
        ended_by=conversation_ending.ended_by(db, conversation),
        held_at=conversation.held_at if conversations.held(conversation) else None,
        held_by=conversation_holding.holder(db, conversation),
        held_as=conversation_holding.held_as(db, conversation),
        can_unhold=conversation_holding.can_unhold(user, conversation),
        request=request_out(db, user, request) if request is not None else None,
    )


def request_out(db: Session, user: User, request: ConversationRequest) -> ConversationRequestOut:
    troupe = db.get_one(Troupe, request.troupe_id)
    asker = db.get(User, request.asked_by_id)
    conversation = (
        db.get(Conversation, request.conversation_id) if request.conversation_id else None
    )
    waiting = (
        request.state == conversation_requests.WAITING
        and conversation is not None
        and conversation.state == conversations.ASKING
    )
    mine = (
        {c.id for c in conversations.people(db, conversation).get(user.id, [])}
        if waiting and conversation is not None
        else set()
    )
    answers: list[RequestAnswerOut] = []
    for a in conversation_requests.answers_of(db, request):
        held = db.get(Conversation, a.held_id) if a.held_id else None
        out = RequestAnswerOut(
            character_id=a.character_id,
            name=a.character_name,
            answer=a.answer,  # type: ignore[arg-type]  # one of the three
            answered_at=a.answered_at,
            kept_at=a.kept_at,
            held=conversations.title_of(db, held) if held is not None else None,
        )
        if a.answer == conversation_requests.WAITING and a.character_id in mine:
            assert conversation is not None
            character = db.get_one(Character, a.character_id)
            needs, most = conversation_requests.needs_hold(db, troupe, character)
            until = conversations.cooling(db, troupe, [character.id])
            out.mine = True
            out.needs_hold = needs
            out.hold_choices = [
                HoldChoiceOut(id=c.id, title=conversations.title_of(db, c))
                for c in conversation_requests.hold_choices(db, character, conversation)
            ]
            if until:
                out.why_not_join = conversations.busy_words(user, [character], until)
            elif most == 0:
                out.why_not_join = (
                    f"{character.name} can't be in a conversation in {troupe.name} now."
                )
        answers.append(out)
    return ConversationRequestOut(
        id=request.id,
        troupe_id=troupe.id,
        troupe_name=troupe.name,
        conversation_id=conversation.id
        if conversation is not None and conversation.state != conversations.CLOSED
        else None,
        title=request.title,
        names=request.names,
        asked_by=asker.display_name if asker else "Someone",
        asked_as=request.asked_as_name,
        asked_as_id=request.asked_as_id,
        asked_at=request.asked_at,
        lapses_at=request.lapses_at,
        state=request.state,  # type: ignore[arg-type]  # one of the five
        ended_at=request.ended_at,
        word=request.word,
        word_at=request.word_at,
        answers=answers,
        mine=request.asked_by_id == user.id,
        can_withdraw=waiting and request.asked_by_id == user.id,
        can_leave_word=request.state == conversation_requests.TURNED_AWAY
        and request.word is None
        and request.asked_by_id == user.id,
    )


def prompts_out(db: Session, user: User, conversation: Conversation) -> list[ConversationPromptOut]:
    found = conversation_departures.open_prompts(db, conversation)
    if not found:
        return []
    can = conversation_departures.may_choose(db, user, conversation)
    out: list[ConversationPromptOut] = []
    for p in found:
        chooser = db.get(User, p.chosen_by_id) if p.chosen_by_id else None
        out.append(
            ConversationPromptOut(
                id=p.id,
                character_name=p.character_name,
                why=p.why,
                choice=p.choice,  # type: ignore[arg-type]  # one of the two, or None
                chosen_by=chooser.display_name if chooser else None,
                can_choose=can,
            )
        )
    return out


def seen_conversation(db: Session, user: User, conversation_id: uuid.UUID) -> Conversation:
    """The conversation, or 404 when it isn't there or `user` may not see it: those who
    may see it, and those who left it too, who may still read its history (#1466)."""
    conversation = db.get(Conversation, conversation_id)
    if conversation is None or not conversation_reading.may_read(db, user, conversation):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such conversation.")
    return conversation


def locked_conversation(db: Session, user: User, conversation_id: uuid.UUID) -> Conversation:
    """The conversation, locked to change it, or 404 unless `user` may see it now: one
    who left it only reads it."""
    found = seen_conversation(db, user, conversation_id)
    if not conversations.may_see(db, user, found):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such conversation.")
    conversation = db.get(
        Conversation, conversation_id, with_for_update=True, populate_existing=True
    )
    assert conversation is not None
    return conversation


def troupes_of(db: Session, character: Character) -> list[Troupe]:
    """The troupes the character is in now, not archived, by name."""
    return list(
        db.scalars(
            select(Troupe)
            .join(TroupeMembership, TroupeMembership.troupe_id == Troupe.id)
            .where(
                TroupeMembership.character_id == character.id,
                TroupeMembership.left_at.is_(None),
                Troupe.archived_at.is_(None),
            )
            .order_by(Troupe.name)
        )
    )


def asking_in(db: Session, user: User, character: Character, troupe: Troupe) -> tuple[bool, bool]:
    """Whether `user` asks as the character there (its player, or the person an NPC is
    assigned to), and whether on its behalf (the troupe's running staff)."""
    as_player = character.id in {c.id for c in conversations.own_characters(db, user, troupe)}
    return as_player, not as_player and conversations.running(db, user, troupe)


def troupe_out(
    db: Session, user: User, character: Character, troupe: Troupe
) -> ConversationTroupeOut:
    parts = conversations.settings_for(db, troupe.id)
    as_player, on_behalf = asking_in(db, user, character, troupe)
    place = conversations.place_of(db, troupe)
    why_not: str | None = None
    if as_player:
        if character.status != "active":
            why_not = f"{character.name} is retired."
        elif conversations.stopped_reason(parts, user) is not None:
            why_not = between_characters.stopped_words(troupe)
    elif not on_behalf:
        why_not = "Only its player, or the troupe's staff, ask for its conversations."
    if why_not is None:
        # Waiting after a conversation it was in ended (#1507).
        until = conversations.cooling(db, troupe, [character.id])
        if until:
            why_not = conversations.busy_words(user, [character], until)
    return ConversationTroupeOut(
        troupe_id=troupe.id,
        troupe_name=troupe.name,
        unavailable=conversations.unavailable(db, troupe),
        why_not=why_not,
        mode=parts["mode"],
        most_characters=parts["most_characters"],
        place=place,  # type: ignore[arg-type]  # one of the two
        as_player=as_player,
        on_behalf=on_behalf,
        limits=limits_out(db, user, character, troupe, parts),
    )


def limits_out(
    db: Session, user: User, character: Character, troupe: Troupe, parts: dict[str, Any]
) -> ConversationLimitsOut | None:
    if not conversations.running(db, user, troupe):
        return None
    own = conversations.own_limits(db, troupe.id, [character.id]).get(character.id, {})
    return ConversationLimitsOut(
        most_open=parts["most_open"],
        own_most_open=own.get("most_open"),
        most_held=parts["most_held"],
        own_most_held=own.get("most_held"),
        can_change=conversations.deciding(db, user, troupe),
    )


@router.get("/characters/{character_id}/conversations")
def character_conversations(
    character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> CharacterConversationsOut:
    """A character's private conversations on Discord, for its player and staff, and
    whether they can ask for another in each of its troupes."""
    character = playable_character(db, user, character_id)
    troupes = [troupe_out(db, user, character, t) for t in troupes_of(db, character)]
    found = [
        c for c in conversations.of_character(db, character) if conversations.may_see(db, user, c)
    ]
    return CharacterConversationsOut(
        troupes=troupes,
        conversations=[conversation_out(db, user, c) for c in found],
    )


def asking_troupe(db: Session, user: User, character: Character, troupe_id: uuid.UUID) -> Troupe:
    troupe = next((t for t in troupes_of(db, character) if t.id == troupe_id), None)
    if troupe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"{character.name} isn't in that troupe.")
    as_player, on_behalf = asking_in(db, user, character, troupe)
    if not as_player and not on_behalf:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Only its player, or the troupe's staff, ask for its conversations.",
        )
    return troupe


def choice_list(db: Session, troupe: Troupe, found: list[Character]) -> list[ConversationChoiceOut]:
    held = whos_who.titles_held(db, troupe)
    return [
        ConversationChoiceOut(
            id=c.id, name=c.name, kind=c.kind, title=", ".join(sorted(held.get(c.id, [])))
        )
        for c in found
    ]


@router.put(
    "/characters/{character_id}/conversations/limits", status_code=status.HTTP_204_NO_CONTENT
)
def change_conversation_limits(
    character_id: uuid.UUID, body: ConversationLimitsIn, db: DbSession, user: CurrentUser
) -> None:
    """Raise or lower the character's own limits in one of its troupes, over the
    troupe's, or set one back to the troupe's: its storytellers (#1509)."""
    character = visible_character(db, user, character_id)
    troupe = next((t for t in troupes_of(db, character) if t.id == body.troupe_id), None)
    if troupe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"{character.name} isn't in that troupe.")
    changes = {name: getattr(body, name) for name in body.model_fields_set if name != "troupe_id"}
    conversations.set_own_limits(db, user, troupe, character, changes)
    db.commit()


@router.get("/characters/{character_id}/conversations/choices")
def conversation_choices(
    character_id: uuid.UUID, troupe_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[ConversationChoiceOut]:
    """Whom the character can talk privately with in the troupe: its other characters,
    as the troupe's pickers offer them, and for staff every one."""
    character = playable_character(db, user, character_id)
    troupe = asking_troupe(db, user, character, troupe_id)
    as_player, _ = asking_in(db, user, character, troupe)
    found = conversations.choices(db, troupe, as_staff=not as_player)
    return choice_list(db, troupe, [c for c in found if c.id != character.id])


@router.post("/characters/{character_id}/conversations")
def ask_conversation(
    character_id: uuid.UUID, body: ConversationAsk, db: DbSession, user: CurrentUser
) -> ConversationAsked:
    """Ask for a private conversation between the character and others: as its player,
    or as staff on its behalf. A set of characters that has one already takes you to
    it; one that was closed is reopened."""
    character = playable_character(db, user, character_id)
    troupe = asking_troupe(db, user, character, body.troupe_id)
    as_player, _ = asking_in(db, user, character, troupe)
    others = list(db.scalars(select(Character).where(Character.id.in_(body.others))))
    if len(others) != len(set(body.others)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such character.")
    asked = conversations.ask(
        db, user, troupe, [character, *others], body.name, character if as_player else None
    )
    db.commit()
    return ConversationAsked(
        conversation=conversation_out(db, user, asked.conversation), existing=asked.existing
    )


@router.get("/conversations/{conversation_id}")
def read_conversation(
    conversation_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> ConversationOut:
    """One conversation, for the people in it and the troupe's staff."""
    return conversation_out(db, user, seen_conversation(db, user, conversation_id))


@router.get("/conversations/{conversation_id}/choices")
def adding_choices(
    conversation_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[ConversationChoiceOut]:
    """Whom the viewer can add to the conversation."""
    conversation = seen_conversation(db, user, conversation_id)
    troupe = db.get_one(Troupe, conversation.troupe_id)
    if not conversations.changing(db, user, conversation):
        return []
    inside = {m.character_id for m in conversations.members(db, conversation)}
    found = conversations.choices(db, troupe, conversations.running(db, user, troupe))
    return choice_list(db, troupe, [c for c in found if c.id not in inside])


# --- changing one ----------------------------------------------------------------------------


@router.post("/conversations/{conversation_id}/characters")
def add_character(
    conversation_id: uuid.UUID, body: ConversationAdd, db: DbSession, user: CurrentUser
) -> ConversationOut:
    """Add a character: refused when the new set has a conversation already, which the
    refusal names."""
    conversation = locked_conversation(db, user, conversation_id)
    character = db.get(Character, body.character_id)
    if character is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such character.")
    conversations.add(db, user, conversation, character, body.name)
    db.commit()
    return conversation_out(db, user, conversation)


@router.delete("/conversations/{conversation_id}/characters/{character_id}")
def take_out_character(
    conversation_id: uuid.UUID, character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> ConversationOut:
    """Take a character out: its player their own, staff any."""
    conversation = locked_conversation(db, user, conversation_id)
    if character_id not in conversations.taking_out(db, user, conversation):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Only its player, or the troupe's staff, take a character out.",
        )
    conversations.take_out(db, user, conversation, character_id)
    db.commit()
    return conversation_out(db, user, conversation)


@router.put("/conversations/{conversation_id}/name")
def rename_conversation(
    conversation_id: uuid.UUID, body: ConversationName, db: DbSession, user: CurrentUser
) -> ConversationOut:
    conversation = locked_conversation(db, user, conversation_id)
    conversations.rename(db, user, conversation, body.name)
    db.commit()
    return conversation_out(db, user, conversation)


def deciding_on(db: Session, user: User, conversation_id: uuid.UUID) -> Conversation:
    conversation = locked_conversation(db, user, conversation_id)
    troupe = db.get_one(Troupe, conversation.troupe_id)
    if not conversations.deciding(db, user, troupe):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Only the troupe's storytellers approve conversations."
        )
    return conversation


@router.post("/conversations/{conversation_id}/approve")
def approve_conversation(
    conversation_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> ConversationOut:
    conversation = deciding_on(db, user, conversation_id)
    conversations.approve(db, user, conversation)
    db.commit()
    return conversation_out(db, user, conversation)


@router.post("/conversations/{conversation_id}/refuse", status_code=status.HTTP_204_NO_CONTENT)
def refuse_conversation(
    conversation_id: uuid.UUID, body: ConversationRefusal, db: DbSession, user: CurrentUser
) -> None:
    conversation = deciding_on(db, user, conversation_id)
    conversations.refuse(db, user, conversation, body.reason)
    db.commit()


@router.post("/conversations/{conversation_id}/prompts/{prompt_id}")
def choose_on_prompt(
    conversation_id: uuid.UUID,
    prompt_id: uuid.UUID,
    body: ConversationChoice,
    db: DbSession,
    user: CurrentUser,
) -> ConversationOut:
    """Keep a conversation going once a character in it died or retired, archive it,
    or take an archive back, as its buttons on Discord do: the players of its
    characters, and the troupe's staff. The message on Discord follows."""
    conversation = locked_conversation(db, user, conversation_id)
    prompt = db.get(ConversationPrompt, prompt_id, with_for_update=True)
    if prompt is None or prompt.conversation_id != conversation.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such question.")
    if not conversation_departures.may_choose(db, user, conversation):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Only the players of the characters in it, and the troupe's staff, choose.",
        )
    conversation_departures.choose_in_horatio(db, user, conversation, prompt, body.choice)
    db.commit()
    return conversation_out(db, user, conversation)


@router.post("/conversations/{conversation_id}/end")
def end_conversation(
    conversation_id: uuid.UUID, body: ConversationEnd, db: DbSession, user: CurrentUser
) -> ConversationOut:
    """End a conversation, with a summary of what happened (#1507): any member. Horatio
    keeps its history and the summary, then closes it."""
    conversation = locked_conversation(db, user, conversation_id)
    conversation_ending.end(db, user, conversation, body.summary)
    db.commit()
    return conversation_out(db, user, conversation)


@router.post("/conversations/{conversation_id}/unhold")
def unhold_conversation(
    conversation_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> ConversationOut:
    """Take a conversation off hold (#1508): whoever put it on hold. Its members write in
    it again, in the same channel on Discord."""
    conversation = locked_conversation(db, user, conversation_id)
    conversation_holding.unhold(db, user, conversation)
    db.commit()
    return conversation_out(db, user, conversation)


# --- requests for busy characters (#1508) -----------------------------------------------------


def seen_request(db: Session, user: User, request_id: uuid.UUID) -> ConversationRequest:
    """The request, locked, or 404 unless `user` asked it or answers it: the players of
    its asking and asked characters, and the troupe's running staff."""
    request = db.get(ConversationRequest, request_id, with_for_update=True)
    if request is None or not may_see_request(db, user, request):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such request.")
    return request


def may_see_request(db: Session, user: User, request: ConversationRequest) -> bool:
    if conversations.still_asker(db, user, request.asked_by_id, request.asked_as_id):
        return True
    troupe = db.get_one(Troupe, request.troupe_id)
    mine = {c.id for c in conversations.own_characters(db, user, troupe)}
    if request.asked_as_id in mine or any(
        a.character_id in mine for a in conversation_requests.answers_of(db, request)
    ):
        return True
    return conversations.running(db, user, troupe)


def answered(db: Session, user: User, request: ConversationRequest) -> ConversationRequestOut:
    db.commit()
    return request_out(db, user, request)


@router.post("/conversation-requests/{request_id}/join")
def join_request(
    request_id: uuid.UUID, body: RequestJoinIn, db: DbSession, user: CurrentUser
) -> ConversationRequestOut:
    """Join now, as a busy character: one of its conversations goes on hold when it is
    at its limit. Once each busy character has joined, the conversation opens."""
    request = seen_request(db, user, request_id)
    conversation_requests.join(db, user, request, body.character_id, body.hold_id)
    return answered(db, user, request)


@router.post("/conversation-requests/{request_id}/keep")
def keep_request(
    request_id: uuid.UUID, body: RequestAnswerIn, db: DbSession, user: CurrentUser
) -> ConversationRequestOut:
    """Keep it waiting, to join later."""
    request = seen_request(db, user, request_id)
    conversation_requests.keep(db, user, request, body.character_id)
    return answered(db, user, request)


@router.post("/conversation-requests/{request_id}/turn-away")
def turn_away_request(
    request_id: uuid.UUID, body: RequestAnswerIn, db: DbSession, user: CurrentUser
) -> ConversationRequestOut:
    """Turn it away: the request ends, and its asker can leave word."""
    request = seen_request(db, user, request_id)
    conversation_requests.turn_away(db, user, request, body.character_id)
    return answered(db, user, request)


@router.post("/conversation-requests/{request_id}/withdraw")
def withdraw_request(
    request_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> ConversationRequestOut:
    """Its asker withdraws it while it waits."""
    request = seen_request(db, user, request_id)
    conversation_requests.withdraw(db, user, request)
    return answered(db, user, request)


@router.put("/conversation-requests/{request_id}/word")
def leave_word(
    request_id: uuid.UUID, body: RequestWordIn, db: DbSession, user: CurrentUser
) -> ConversationRequestOut:
    """Its asker leaves word once it was turned away: a short message of the request's
    own, never a letter."""
    request = seen_request(db, user, request_id)
    conversation_requests.leave_word(db, user, request, body.text)
    return answered(db, user, request)


@router.get("/characters/{character_id}/conversation-requests")
def character_requests(
    character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[ConversationRequestOut]:
    """The requests the character asked, or was asked: for its player (or whoever it is
    assigned to), and the troupe's running staff."""
    character = playable_character(db, user, character_id)
    troupes = troupes_of(db, character)
    own = any(
        character.id in {c.id for c in conversations.own_characters(db, user, t)} for t in troupes
    )
    found = conversation_requests.of_character(db, character)
    return [
        request_out(db, user, r)
        for r in found
        if own or conversations.running(db, user, db.get_one(Troupe, r.troupe_id))
    ]


@router.post("/conversations/{conversation_id}/fix")
def fix_conversation(
    conversation_id: uuid.UUID, body: ConversationFix, db: DbSession, user: CurrentUser
) -> ConversationOut:
    """Put a conversation's channel right, or make one deleted on Discord again: the
    troupe's running staff."""
    conversation = locked_conversation(db, user, conversation_id)
    troupe = db.get_one(Troupe, conversation.troupe_id)
    if not conversations.running(db, user, troupe):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the troupe's staff fix its channels.")
    try:
        conversations.fix(db, user, conversation, body.how)
    except SendError as failure:
        db.rollback()
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, failure.reason) from None
    db.commit()
    return conversation_out(db, user, conversation)


# --- the staff's side --------------------------------------------------------------------------


def staff_of(db: Session, user: User, troupe_id: uuid.UUID, *, deciding: bool = False) -> Troupe:
    troupe = db.get(Troupe, troupe_id)
    if troupe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such troupe.")
    allowed = (
        conversations.deciding(db, user, troupe)
        if deciding
        else conversations.running(db, user, troupe)
    )
    if not allowed:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Only the troupe's storytellers do that."
            if deciding
            else "Only the troupe's staff see its conversations.",
        )
    return troupe


def players_in(db: Session, troupe: Troupe) -> list[User]:
    """The players of the troupe's player characters now, by name."""
    return list(
        db.scalars(
            select(User)
            .where(
                User.id.in_(
                    select(Character.player_id)
                    .join(TroupeMembership, TroupeMembership.character_id == Character.id)
                    .where(
                        TroupeMembership.troupe_id == troupe.id,
                        TroupeMembership.left_at.is_(None),
                        Character.kind == "pc",
                    )
                )
            )
            .order_by(User.display_name, User.id)
        )
    )


@router.get("/troupes/{troupe_id}/conversations")
def staff_conversations(
    troupe_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> StaffConversationsOut:
    """The troupe's private conversations, for its running staff: the requests waiting
    for approval, the rest not closed (those made, by when they were last written in,
    the quietest first) and the settings. The players stopped from asking are under
    Settings › Between characters (horatio.api.letters)."""
    troupe = staff_of(db, user, troupe_id)
    parts = conversations.settings_for(db, troupe.id)
    # Those made, the quietest first (#1466): the ones to close to make room; then
    # those still to be made.
    live = sorted(
        db.scalars(
            select(Conversation).where(
                Conversation.troupe_id == troupe.id,
                Conversation.state.in_((conversations.QUEUED, conversations.MADE)),
            )
        ),
        key=lambda c: (
            c.state != conversations.MADE,
            c.last_active_at or c.made_at or c.asked_at,
            str(c.id),
        ),
    )
    return StaffConversationsOut(
        settings=settings_out(db, troupe, parts),
        can_decide=conversations.deciding(db, user, troupe),
        unavailable=conversations.unavailable(db, troupe),
        closing_waits=NOT_SET_UP if storage() is None else None,
        waiting=[conversation_out(db, user, c) for c in conversations.waiting_in(db, troupe)],
        conversations=[conversation_out(db, user, c) for c in live],
        requests=[request_out(db, user, r) for r in conversation_requests.of_troupe(db, troupe)],
    )


def settings_out(db: Session, troupe: Troupe, parts: dict[str, Any]) -> ConversationSettingsOut:
    place = conversations.place_of(db, troupe)
    other = conversations.HORATIO if place == conversations.DISCORD else conversations.DISCORD
    return ConversationSettingsOut(
        place=place,  # type: ignore[arg-type]  # one of the two
        mode=parts["mode"],
        most_characters=parts["most_characters"],
        most_open=parts["most_open"],
        idle_days=parts["idle_days"],
        cooldown_hours=parts["cooldown_hours"],
        most_held=parts["most_held"],
        lapse_hours=parts["lapse_hours"],
        open_elsewhere=conversations.open_in(db, troupe, other),
    )


@router.put("/troupes/{troupe_id}/conversations/settings", status_code=status.HTTP_204_NO_CONTENT)
def change_conversation_settings(
    troupe_id: uuid.UUID, body: ConversationSettingsIn, db: DbSession, user: CurrentUser
) -> None:
    """Whether players can ask for conversations (off, open, or with approval), the
    limits, the days without a message before one closes, the hours a character waits
    after one ends, and where they are held (#1510): the troupe's storytellers."""
    troupe = staff_of(db, user, troupe_id, deciding=True)
    conversations.change_settings(
        db,
        user,
        troupe,
        body.mode,
        body.most_characters,
        body.most_open,
        body.idle_days,
        body.cooldown_hours,
        place=body.place,
        most_held=body.most_held,
        lapse_hours=body.lapse_hours,
    )
    db.commit()
