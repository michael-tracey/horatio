"""Moving a player's character to its home troupe as an NPC: the custodian's tool (#1711),
for when a player leaves for good, or a character passes to the storytellers.

It is a move, not a copy, and the reverse of giving an NPC to a player
(horatio.npc_gifts): the same character becomes a sheeted NPC of its home troupe, and
everything that hangs off it stays: its sheet, name, picture, backstory, titles, status,
equipment, boons, blood bonds, sire and history. Its player keeps nothing. Storytellers
who want the player to keep theirs copy it instead (horatio.npc_copies).

**What ends.** Its visits to other troupes, as leaving them would (an NPC is in one
troupe): its titles there go. Its free changes as a new character, if they are open. The
domains it edits on the troupe's maps. A retired character is active again.

**What is open.** What its player asked for and still waits is withdrawn: changes for
approval, quest requests nobody has started on, questions at a game, conversations not
yet open, drinks and Vaulderies reported. Letters they had not sent are thrown away, as
only they could see them. A downtime they sent stays for staff to answer, as an NPC's
assigned to nobody does (horatio.downtime_players), and nobody is told of its results;
`CycleParticipant.played_by_id` keeps who played it. Its private conversations go on
with it in them, and its player let out.

**What its player sees after.** Nothing of it. `player_id` becomes the custodian who
moved it, as an NPC's is whoever made it, and what a player reads by having written or
asked for it asks whether they still speak for the character (horatio.letters,
horatio.conversations). Columns naming who did something keep the old player.

**Its XP** is kept but not shown, since an NPC has none. The sheet is frozen as it
leaves its player, so that giving it to a player again (horatio.npc_gifts) goes on from
its own XP history, with only what staff changed since priced. That is how a move is
undone.

It is refused for a character with no home troupe, one whose home troupe is archived,
and one with a Play View game under way, as a move to another player is.
"""

import uuid
from dataclasses import dataclass, field

from sqlalchemy import func, or_, select, update
from sqlalchemy.orm import Session

from horatio import audit, conversations, free_changes, play, reconciliation, titles
from horatio.models import (
    Approval,
    AuditEvent,
    Character,
    Conversation,
    ConversationMember,
    ConversationMessage,
    ConversationRequest,
    CycleParticipant,
    DowntimeCycle,
    GameRequest,
    Letter,
    QuestRequest,
    ScheduledGame,
    Submission,
    Troupe,
    TroupeMembership,
    User,
    Vaulderie,
    VaulderieParticipant,
)
from horatio.notifications import approval_items, notify, staff_for
from horatio.permissions import TroupeAction
from horatio.sheets import conflict, freeze_sheet, lock_character, unprocessable

MOVED = "character.moved_to_troupe"


@dataclass(frozen=True)
class Downtime:
    """A downtime cycle under way that the character is in, and whether it sent its
    downtime."""

    cycle: str
    sent: bool


@dataclass(frozen=True)
class Preview:
    """What moving the character to its home troupe as an NPC would do."""

    character: Character
    from_player: User
    home: Troupe | None
    # The troupes it visits, each with the titles it holds there, which end.
    visits: list[tuple[Troupe, list[str]]] = field(default_factory=list)
    # What is withdrawn or thrown away, in words.
    withdrawn: list[str] = field(default_factory=list)
    downtimes: list[Downtime] = field(default_factory=list)
    # How many private conversations it stays in, its player let out.
    conversations: int = 0
    free_changes_open: bool = False
    # Why it can't be moved now, if it can't.
    refusal: str | None = None


def home_of(db: Session, character: Character) -> Troupe | None:
    return db.get(Troupe, character.home_troupe_id) if character.home_troupe_id else None


def refusal(db: Session, character: Character) -> str | None:
    """Why the character can't become an NPC of its home troupe now, or None."""
    if character.kind != "pc":
        return f"{character.name} is an NPC already."
    home = home_of(db, character)
    if home is None:
        return f"{character.name} has no home troupe to be an NPC of."
    if home.archived_at is not None:
        return f"{home.name}, its home troupe, is archived."
    game = play.current_game(db, character)
    if game is not None and play.game_events(db, game):
        return (
            f"{character.name} is in a game on the Play View. End it first with"
            " Reset for next game, so the game isn't split between two people."
        )
    return None


# --- what is open ---------------------------------------------------------------------------


@dataclass
class Open:
    """What the character's player asked for that still waits, and what they hadn't
    sent."""

    approvals: list[Approval]
    quests: list[QuestRequest]
    questions: list[GameRequest]
    # Conversations waiting for the storytellers, and requests for busy characters.
    asked: list[Conversation]
    requests: list[ConversationRequest]
    vaulderies: list[Vaulderie]
    drafts: list[Letter]


def open_of(db: Session, character: Character) -> Open:
    from horatio import game_requests  # imports horatio.play

    return Open(
        approvals=list(
            db.scalars(
                select(Approval)
                .where(Approval.character_id == character.id, Approval.status == "pending")
                .order_by(Approval.created_at, Approval.id)
            )
        ),
        quests=list(
            db.scalars(
                select(QuestRequest)
                .where(QuestRequest.character_id == character.id, QuestRequest.status == "new")
                .order_by(QuestRequest.id)
            )
        ),
        questions=list(
            db.scalars(
                select(GameRequest)
                .join(ScheduledGame, ScheduledGame.id == GameRequest.game_id)
                .where(
                    GameRequest.character_id == character.id,
                    GameRequest.status.in_(game_requests.OPEN),
                    ScheduledGame.ends_at > game_requests.now(),
                )
                .order_by(GameRequest.id)
            )
        ),
        asked=list(
            db.scalars(
                select(Conversation)
                .where(
                    Conversation.asked_as_id == character.id,
                    Conversation.state == conversations.WAITING,
                )
                .order_by(Conversation.id)
            )
        ),
        requests=list(
            db.scalars(
                select(ConversationRequest)
                .where(
                    ConversationRequest.asked_as_id == character.id,
                    ConversationRequest.state == "waiting",
                )
                .order_by(ConversationRequest.id)
            )
        ),
        vaulderies=list(
            db.scalars(
                select(Vaulderie)
                .where(
                    Vaulderie.status == "pending",
                    Vaulderie.recorded_by == character.player_id,
                    Vaulderie.id.in_(
                        select(VaulderieParticipant.vaulderie_id).where(
                            VaulderieParticipant.character_id == character.id
                        )
                    ),
                )
                .order_by(Vaulderie.id)
            )
        ),
        drafts=list(
            db.scalars(
                select(Letter)
                .where(
                    Letter.sender_id == character.id,
                    Letter.state == "draft",
                    Letter.on_behalf.is_(False),
                )
                .order_by(Letter.id)
            )
        ),
    )


def counted(n: int, one: str, many: str) -> list[str]:
    return [] if not n else [f"{n} {one if n == 1 else many}"]


def in_words(db: Session, character: Character, found: Open) -> list[str]:
    """What `withdraw` ends, for the custodian to read first."""
    troupes = {
        t.id: t
        for t in db.scalars(
            select(Troupe).where(Troupe.id.in_({a.troupe_id for a in found.approvals}))
        )
    }
    items = approval_items(db, troupes, [(a, character) for a in found.approvals])
    waiting = len(found.asked) + len(found.requests)
    return [
        *(item.summary for item in items),
        *(f"Quest request: {q.objective}" for q in found.quests),
        *counted(len(found.questions), "question at a game", "questions at a game"),
        *counted(waiting, "conversation asked for", "conversations asked for"),
        *counted(len(found.vaulderies), "Vaulderie reported", "Vaulderies reported"),
        *counted(len(found.drafts), "letter not sent", "letters not sent"),
    ]


def withdraw(db: Session, actor: User, character: Character, found: Open) -> None:
    """End what the player asked for, and throw away what they hadn't sent."""
    from horatio import bonds, conversation_requests, game_requests, quests, vinculum

    reconciliation.withdraw_waiting(db, actor, character, found.approvals)
    for quest in found.quests:
        quests.withdraw(db, actor, quest)
    for question in found.questions:
        game_requests.withdraw(db, actor, question)
    for conversation in found.asked:
        conversation_requests.never_opened(db, conversation)
    for request in found.requests:
        conversation_requests.end_withdrawn(db, actor, request)
    for vaulderie in found.vaulderies:
        vinculum.end_withdrawn(db, actor, vaulderie)
    for letter in found.drafts:
        db.delete(letter)
    for draft in db.scalars(
        select(ConversationMessage).where(
            ConversationMessage.character_id == character.id,
            ConversationMessage.author_id == character.player_id,
            ConversationMessage.sent_at.is_(None),
        )
    ):
        db.delete(draft)
    home = home_of(db, character)
    if home is not None:
        # The drinks waiting on another player; those waiting on staff went above.
        bonds.left_troupe(db, character, home)
    db.flush()


def visits(db: Session, character: Character) -> list[tuple[TroupeMembership, Troupe]]:
    """The troupes it is in now besides its home, archived ones too, by name."""
    return [
        (membership, troupe)
        for membership, troupe in db.execute(
            select(TroupeMembership, Troupe)
            .join(Troupe, Troupe.id == TroupeMembership.troupe_id)
            .where(
                TroupeMembership.character_id == character.id,
                TroupeMembership.left_at.is_(None),
                TroupeMembership.troupe_id != character.home_troupe_id,
            )
            .order_by(Troupe.name, Troupe.id)
        )
    ]


def downtimes(db: Session, character: Character) -> list[Downtime]:
    """The downtime cycles under way that it is in."""
    return [
        Downtime(name, status == "submitted")
        for name, status in db.execute(
            select(DowntimeCycle.name, Submission.status)
            .select_from(CycleParticipant)
            .join(DowntimeCycle, DowntimeCycle.id == CycleParticipant.cycle_id)
            .outerjoin(Submission, Submission.participant_id == CycleParticipant.id)
            .where(
                CycleParticipant.character_id == character.id,
                CycleParticipant.removed_at.is_(None),
                DowntimeCycle.status.in_(("open", "closed")),
            )
            .order_by(DowntimeCycle.closes_at, DowntimeCycle.id)
        )
    ]


def preview(db: Session, character: Character) -> Preview:
    player = db.get_one(User, character.player_id)
    why = refusal(db, character)
    if character.kind != "pc" or character.home_troupe_id is None:
        return Preview(character, player, home_of(db, character), refusal=why)
    return Preview(
        character=character,
        from_player=player,
        home=home_of(db, character),
        visits=[(t, titles.held(db, t.id, character.id)) for _, t in visits(db, character)],
        withdrawn=in_words(db, character, open_of(db, character)),
        downtimes=downtimes(db, character),
        conversations=db.scalar(
            select(func.count())
            .select_from(ConversationMember)
            .join(Conversation, Conversation.id == ConversationMember.conversation_id)
            .where(
                ConversationMember.character_id == character.id,
                ConversationMember.left_at.is_(None),
                Conversation.state.in_((conversations.QUEUED, conversations.MADE)),
            )
        )
        or 0,
        free_changes_open=free_changes.window(db, character) is not None,
        refusal=why,
    )


# --- the move -------------------------------------------------------------------------------


def keep_who_played(db: Session, character: Character, player: User) -> None:
    """Name `player` on the downtimes they played as the character: those sent, and
    those of cycles over, since it became theirs."""
    since = db.scalar(
        select(func.max(AuditEvent.created_at)).where(
            AuditEvent.character_id == character.id,
            AuditEvent.action.in_(("npc.given", "npc.claimed", "character.moved")),
        )
    )
    sent = select(Submission.participant_id).where(Submission.status == "submitted")
    over = select(DowntimeCycle.id).where(DowntimeCycle.status.in_(("closed", "complete")))
    query = update(CycleParticipant).where(
        CycleParticipant.character_id == character.id,
        CycleParticipant.played_by_id.is_(None),
        or_(CycleParticipant.id.in_(sent), CycleParticipant.cycle_id.in_(over)),
    )
    if since is not None:
        query = query.where(CycleParticipant.created_at > since)
    db.execute(query.values(played_by_id=player.id))


def move(db: Session, actor: User, character: Character, reason: str) -> None:
    """Make the character an NPC of its home troupe, as the custodian `actor`, for
    `reason`. In its log and the troupe's; its player and the troupe's lead storyteller
    and storytellers are told. Callers check that `actor` is the custodian, and
    commit."""
    # These import much of Horatio.
    from horatio import (
        conversation_departures,
        delivery,
        discord_channels,
        domain_editors,
        npc_assignments,
    )

    reason = reason.strip()
    if not reason:
        raise unprocessable("Give a reason for the move.")
    character = lock_character(db, character.id)
    why = refusal(db, character)
    if why is not None:
        raise conflict(why)
    home = db.get_one(Troupe, character.home_troupe_id)
    player = db.get_one(User, character.player_id)
    was_retired = character.status == "retired"

    withdraw(db, actor, character, open_of(db, character))
    left: list[uuid.UUID] = []
    for membership, troupe in visits(db, character):
        reconciliation.end_membership(db, actor, character, troupe, membership)
        audit.record(
            db,
            actor,
            "troupe.leave",
            troupe_id=troupe.id,
            character_id=character.id,
            kind="visit",
            troupe=troupe.name,
        )
        left.append(troupe.id)
    if free_changes.window(db, character) is not None:
        free_changes.end(db, character, "it became an NPC", tell=False)
    domain_editors.character_left(db, actor, character, "became an NPC", home)
    keep_who_played(db, character, player)
    # What was still to be sent to its player about it isn't.
    delivery.drop_waiting(db, character)
    # The sheet as it leaves its player, from which giving it back goes on.
    freeze_sheet(db, actor, character, home.id)

    character.kind = "npc"
    character.player_id = actor.id
    character.owner_troupe_id = home.id
    character.npc_kind = character.splat
    character.npc_form = "sheeted"
    character.building_troupe_id = None
    character.status = "active"
    character.left_reason = None
    character.left_listed = False
    # As any NPC starts: staff list it if players should see it there.
    character.on_whos_who = False
    db.flush()

    # A channel Horatio made for it on Discord, and its conversations, let its player out.
    discord_channels.changed(db, character)
    if was_retired:
        conversation_departures.came_back(db, actor, character)
    # Its old player may be a member of its troupes no longer (#1341).
    npc_assignments.settle(db, actor, [player.id], [home.id, *left])

    audit.record(
        db,
        actor,
        MOVED,
        troupe_id=home.id,
        character_id=character.id,
        from_player_id=player.id,
        from_handle=player.handle,
        troupe=home.name,
        reason=reason,
    )
    name = character.name
    if player.id != actor.id:
        # They can no longer open it, so theirs goes to their characters.
        notify(
            db,
            [player.id],
            "character.moved",
            f"The custodian moved {name} to {home.name}, as an NPC of the troupe: {reason}",
            "/characters",
            troupe_id=home.id,
        )
    staff = staff_for(db, home, TroupeAction.GIVE_NPCS)
    notify(
        db,
        [s for s in staff if s not in (actor.id, player.id)],
        "character.moved",
        f"The custodian moved {name} from @{player.handle} to {home.name}, as an NPC: {reason}",
        f"/characters/{character.id}",
        troupe_id=home.id,
        character_id=character.id,
    )
