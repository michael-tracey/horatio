import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from horatio.models.base import Record


class DowntimeCycle(Record):
    """One round of downtimes for a troupe (CONTEXT.md: Downtime Cycle)."""

    __tablename__ = "downtime_cycles"
    __table_args__ = (
        CheckConstraint("status in ('draft', 'open', 'closed', 'complete')", name="status"),
        CheckConstraint("grace_ends_at >= closes_at", name="grace_after_close"),
        # One open cycle per troupe at a time.
        Index(
            "uq_downtime_cycles_one_open",
            "troupe_id",
            unique=True,
            postgresql_where=text("status = 'open'"),
        ),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    name: Mapped[str]
    status: Mapped[str] = mapped_column(default="draft", server_default="draft")
    opened_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Submissions after this are late; after the grace period they need a storyteller.
    closes_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    grace_ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Experience each character gets for submitting its downtime; 0 for none.
    completion_xp: Mapped[int] = mapped_column(default=2, server_default="2")
    # Feeding actions each clan needs this cycle (horatio.feeding), copied from
    # the last cycle: {"Gangrel": {"amount": 2, "reason": "..."}}. A clan not
    # named needs the rule book's 1.
    feeding_difficulty: Mapped[dict[str, dict[str, Any]]] = mapped_column(
        JSONB, default=dict, server_default="{}"
    )
    # When its Player Nominations were first published (horatio.nominations): once
    # only, with any late ones added after.
    nominations_published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Question(Record):
    """One prompt on a cycle's downtime form. Each cycle owns its own questions: an
    action question, a custom one, the Quest action (horatio.quest_actions), which
    names a quest and spends an action of its `action_kind`, or the Produce action
    (horatio.production), which makes items and spends one too."""

    __tablename__ = "questions"
    __table_args__ = (
        CheckConstraint("kind in ('action', 'custom', 'quest', 'produce')", name="kind"),
        CheckConstraint(
            "(kind in ('action', 'quest', 'produce')) = (action_kind is not null)",
            name="action_has_kind",
        ),
        CheckConstraint(
            "answer_type in ('long_text', 'short_text', 'choice', 'number', 'yes_no')",
            name="answer_type",
        ),
    )

    cycle_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("downtime_cycles.id"), index=True)
    position: Mapped[int]
    kind: Mapped[str]
    action_kind: Mapped[str | None]
    prompt: Mapped[str]
    help_text: Mapped[str] = mapped_column(default="", server_default="")
    answer_type: Mapped[str] = mapped_column(default="long_text", server_default="long_text")
    options: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    required: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Action questions: at most this many answers, each spending an action.
    # Null means as many as the allowance permits.
    max_answers: Mapped[int | None]
    # Who sees the question, for example {"splats": ["vampire"]}; null = everyone.
    visible_to: Mapped[dict[str, Any] | None] = mapped_column(JSONB)


class DowntimeKeyword(Record):
    """One of a troupe's downtime keywords, as its house rules have it
    (horatio.keywords): what kind of action an answer is. A troupe with no rows plays
    Horatio's defaults; its first change writes them all, so its rows are the whole
    list. A keyword is retired, never deleted, so past downtimes keep it."""

    __tablename__ = "downtime_keywords"
    __table_args__ = (
        UniqueConstraint("troupe_id", "key"),
        CheckConstraint("cost >= 0", name="cost"),
        CheckConstraint("step between 1 and 6", name="step"),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    # One of the defaults' keys (whose effects it keeps), or the troupe's own.
    key: Mapped[str]
    position: Mapped[int]
    name: Mapped[str]
    # One line on the form, saying what the keyword is for.
    explanation: Mapped[str] = mapped_column(default="", server_default="")
    # What it asks for besides the description: character, target, territory, trait,
    # teacher, item.
    fields: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    # The action kinds it can be spent from.
    action_kinds: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    # Only as the one action a cycle the Computer skill gives (MET: VTM p. 93).
    computers_only: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Fits a Science action (p. 97).
    science: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Actions it costs.
    cost: Mapped[int] = mapped_column(default=1, server_default="1")
    # Required each cycle of characters of these social ages.
    required_for: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    # Where it comes in the resolution order (horatio.keywords.STEPS).
    step: Mapped[int] = mapped_column(default=5, server_default="5")
    retired_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class CycleParticipant(Record):
    """A character taking part in a downtime cycle, and its action allowance,
    fixed when it joined the cycle."""

    __tablename__ = "cycle_participants"
    __table_args__ = (UniqueConstraint("cycle_id", "character_id"),)

    cycle_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("downtime_cycles.id"), index=True)
    character_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("characters.id"), index=True)
    allowance: Mapped[dict[str, int]] = mapped_column(JSONB)
    allowance_breakdown: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    # What the sheet said about feeding when it joined (horatio.feeding): its
    # clan, the traits that change feeding, and its Herd. Null for participants
    # from before feeding was tracked, worked out from the sheet as it stands.
    feeding: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    # Null when added as the cycle opened.
    added_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    removed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # A storyteller let this participant submit after the grace period.
    late_accepted_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # The award for completing this downtime, once given: never given twice.
    completion_xp_entry_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("xp_entries.id"))
    # Who played it, where its character has since passed to another player or become an
    # NPC (horatio.downtime_players): the player it had then. Null while whoever plays
    # the character now did.
    played_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # Flaws whose upkeep staff waived this cycle, by name (horatio.flaw_upkeep): nothing
    # follows from leaving it unpaid.
    upkeep_waived: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")


class AllowanceAdjustment(Record):
    __tablename__ = "allowance_adjustments"

    participant_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("cycle_participants.id"), index=True
    )
    action_kind: Mapped[str]
    delta: Mapped[int]
    reason: Mapped[str]
    adjusted_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    # The owed action it took off, so cancelling that (an undone tap at a game)
    # gives the action back.
    owed_action_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("owed_actions.id", ondelete="CASCADE"), index=True
    )


class FeedingAdjustment(Record):
    """A storyteller's change to how many feeding actions one character needs in
    one cycle, with a reason (horatio.feeding)."""

    __tablename__ = "feeding_adjustments"

    participant_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("cycle_participants.id"), index=True
    )
    delta: Mapped[int]
    reason: Mapped[str]
    adjusted_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))


class FeedingTerritory(Record):
    """A feeding territory (Vol. 2, pp. 304-305): an area of the domain where only
    the vampires its Authority names may feed, rated Small to Large. Staff keep the
    list as the Authority proclaims it; it is known to everyone in the domain.
    Revoked or lost territories are archived, not deleted (horatio.territories)."""

    __tablename__ = "feeding_territories"
    __table_args__ = (
        CheckConstraint(
            "size in ('small', 'moderate', 'notable', 'significant', 'large')", name="size"
        ),
        CheckConstraint(
            "holder_kind in ('unassigned', 'clan', 'character', 'rack', 'named')",
            name="holder_kind",
        ),
        CheckConstraint("(holder_kind = 'clan') = (holder_clan <> '')", name="holder_clan"),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    name: Mapped[str]
    size: Mapped[str] = mapped_column(default="small", server_default="small")
    # Where it is, in a few words.
    area: Mapped[str] = mapped_column(default="", server_default="")
    # Who the proclamation reserves it for, in its words: "Clan Toreador", "the Prince".
    held_by: Mapped[str] = mapped_column(default="", server_default="")
    # The characters who may feed there, by id; none until it is assigned.
    holder_ids: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    # Who it is assigned to (#1543): no one yet; a clan (`holder_clan`, by clan without
    # the bloodline), whose vampires at home in the troupe feed there; a character, as
    # their personal domain (its one id in `holder_ids`); the Rack, the domain's best
    # feeding ground, open to all; or someone named in words (`held_by`), a pack or the
    # Authority's own reserve, with the characters chosen to feed there.
    holder_kind: Mapped[str] = mapped_column(default="unassigned", server_default="unassigned")
    holder_clan: Mapped[str] = mapped_column(default="", server_default="")
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class FeedingCard(Record):
    """A Feeding Card: one vessel a character can feed on in a cycle, with the Rack
    (Vol. 2, pp. 298-303; horatio.rack). Laid out on the Rack, set aside in a
    feeding territory, or dealt to one character only, for its Herd or for hunting
    outside the Rack. A character takes one; no one else can then."""

    __tablename__ = "feeding_cards"
    __table_args__ = (
        CheckConstraint("source in ('rack', 'territory', 'herd', 'hunt')", name="source"),
        CheckConstraint(
            "resonance in ('choleric', 'melancholic', 'phlegmatic', 'sanguine')",
            name="resonance",
        ),
        CheckConstraint("(source = 'territory') = (territory_id is not null)", name="territory"),
        CheckConstraint("(source in ('herd', 'hunt')) = (dealt_to is not null)", name="dealt_to"),
    )

    cycle_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("downtime_cycles.id"), index=True)
    source: Mapped[str] = mapped_column(default="rack", server_default="rack")
    number: Mapped[int]
    resonance: Mapped[str]
    # The Dyscrasia it carries, by name, or "".
    dyscrasia: Mapped[str] = mapped_column(default="", server_default="")
    # Who the vessel is: appearance, occupation, anything else.
    descriptor: Mapped[str] = mapped_column(default="", server_default="")
    territory_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("feeding_territories.id"))
    # The one participant a Herd or hunting card was dealt to.
    dealt_to: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("cycle_participants.id"))
    taken_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("cycle_participants.id"), index=True
    )
    taken_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class OwedAction(Record):
    """A downtime action a character owes for something done between games, such
    as learning a discipline dot (MET: VTM p. 111), or for influence spent at a
    game (p. 510). It comes off the allowance of the next cycle the character
    takes part in in that troupe."""

    __tablename__ = "owed_actions"

    character_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), index=True
    )
    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"))
    action_kind: Mapped[str]
    amount: Mapped[int]
    reason: Mapped[str]
    owed_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    # The participation it came off; null while still owed.
    participant_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("cycle_participants.id", ondelete="SET NULL")
    )
    # The Play View tap that spent influence at a game; undoing it cancels this.
    play_event_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("play_events.id", ondelete="CASCADE"), index=True
    )
    # What owes it, where staff applied it from a response (horatio.downtime_effects):
    # "hungry_dead" for Call of the Hungry Dead, which does not stack (MET: VtM core
    # p. 181), "indirect_attack" for an indirect influence attack (p. 512).
    source: Mapped[str | None]
    response_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("responses.id", ondelete="CASCADE"), index=True
    )


class Submission(Record):
    __tablename__ = "submissions"
    __table_args__ = (
        CheckConstraint("status in ('draft', 'submitted')", name="status"),
        CheckConstraint(
            "feeding_result is null or feeding_result in ('full', 'half', 'other')",
            name="feeding_result",
        ),
        CheckConstraint(
            "feeding_resonance is null or feeding_resonance in"
            " ('choleric', 'melancholic', 'phlegmatic', 'sanguine')",
            name="feeding_resonance",
        ),
    )

    participant_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("cycle_participants.id"), unique=True
    )
    status: Mapped[str] = mapped_column(default="draft", server_default="draft")
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    late: Mapped[bool] = mapped_column(default=False, server_default="false")
    # The Feeding section (horatio.feeding): feeding actions spent and where, and
    # how the character's Herd is shared out, gifts to other characters included.
    feeding: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")
    # The storytellers' answer: full or half Blood next game, or something else.
    feeding_result: Mapped[str | None]
    # A line of flavour with a full or half answer, or the answer itself for other.
    feeding_reply: Mapped[str] = mapped_column(default="", server_default="")
    # How the answer was worked out, as the player is shown it.
    feeding_working: Mapped[str] = mapped_column(default="", server_default="")
    feeding_answered_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    feeding_answered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # With Blood Resonance (horatio.resonance): the humor of the blood the character
    # fed on, and the Dyscrasia it carried, by name ("" for none).
    feeding_resonance: Mapped[str | None]
    feeding_dyscrasia: Mapped[str] = mapped_column(default="", server_default="")
    # With Feeding Territories: the characters whose patrol caught this one poaching,
    # by id (horatio.territories).
    feeding_caught_by: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    # The player used Quick Hands, Quick Work this cycle (Vol. II Issue 1, p. 76): two
    # more general actions, no feeding, and the next game at half Blood.
    quick_hands: Mapped[bool] = mapped_column(default=False, server_default="false")
    # How each flaw's upkeep is paid this cycle (horatio.flaw_upkeep), by the flaw's
    # name: {"paid": "self" | "delegated" | "no", "delegate": who does it for them}.
    upkeep: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")


class Answer(Record):
    __tablename__ = "answers"
    __table_args__ = (UniqueConstraint("submission_id", "question_id", "slot"),)

    submission_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("submissions.id"), index=True)
    question_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("questions.id"), index=True)
    # Which answer to this question: an action question may be answered several times.
    slot: Mapped[int] = mapped_column(default=1, server_default="1")
    body: Mapped[str]
    # The action kind's extra fields, such as an influence level; the characters it
    # is aimed at, a Cancel or Observe, and the project it counts toward
    # (horatio.targets, horatio.projects); its keyword and the keyword's fields
    # (horatio.keywords).
    structured: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")
    # Staff say an action aimed at a character isn't against them, such as a friendly
    # visit, so a Haven's Location doesn't double its cost (horatio.targets).
    not_against: Mapped[bool] = mapped_column(default=False, server_default="false")
    # A Cancel or Observe: the action of its target's that staff paired it with.
    paired_answer_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("answers.id", ondelete="SET NULL"), index=True
    )


class Response(Record):
    """A staff member's answer to one answer in a submission (CONTEXT.md: Response)."""

    __tablename__ = "responses"
    __table_args__ = (
        CheckConstraint("status in ('unassigned', 'assigned', 'written')", name="status"),
        CheckConstraint(
            "not (assigned_to_any_narrator and assigned_to_user_id is not null)",
            name="one_assignee",
        ),
    )

    answer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("answers.id"), unique=True)
    body: Mapped[str] = mapped_column(default="", server_default="")
    status: Mapped[str] = mapped_column(default="unassigned", server_default="unassigned")
    assigned_to_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id"), index=True
    )
    assigned_to_any_narrator: Mapped[bool] = mapped_column(default=False, server_default="false")
    assigned_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    written_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    written_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The influence log entry staff logged this answer in (horatio.influence_log).
    influence_entry_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("influence_entries.id", ondelete="SET NULL"), index=True
    )
    # A Produce action's staff decision (horatio.production): {"decision": "approved"
    # or "refused", ...what was approved}. None until staff decide.
    production: Mapped[dict[str, Any] | None] = mapped_column(JSONB)


class Delivery(Record):
    """Sending a submission's responses to its player (CONTEXT.md: Delivery), a
    quest's news to one of its characters, or a troupe's post to Discord."""

    __tablename__ = "deliveries"
    __table_args__ = (
        CheckConstraint("channel in ('horatio', 'discord', 'email')", name="channel"),
        CheckConstraint("status in ('pending', 'sent', 'failed', 'cancelled')", name="status"),
        CheckConstraint(
            "(submission_id is not null and quest_id is null and character_id is null"
            " and post_id is null)"
            " or (submission_id is null and quest_id is not null and character_id is not null"
            " and post_id is null)"
            " or (submission_id is null and quest_id is null and character_id is null"
            " and post_id is not null)",
            name="one_subject",
        ),
        CheckConstraint(
            "(post_id is null) = (action is null) and action in ('sync', 'delete')",
            name="action",
        ),
        # Never send the same submission's results twice on one channel; an
        # update is a new revision.
        Index(
            "uq_deliveries_sent_once",
            "submission_id",
            "channel",
            "revision",
            unique=True,
            postgresql_where=text("status = 'sent' and not test_mode"),
        ),
    )

    # A downtime's results, or a quest's news for one of its characters
    # (horatio.quests): its requirements, or a scenario's result.
    submission_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("submissions.id"), index=True
    )
    quest_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("quests.id", ondelete="CASCADE"), index=True
    )
    character_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE")
    )
    # A troupe's news story, to Discord (horatio.posts).
    post_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("posts.id", ondelete="CASCADE"), index=True
    )
    # For a post: "sync" makes Discord show it as it now stands, posting or editing;
    # "delete" removes the messages named in `external_ids`, once it is unpublished.
    action: Mapped[str | None]
    # A quest's message's subject, such as "Quest: The Lost Journal".
    subject: Mapped[str] = mapped_column(default="", server_default="")
    # A downtime's results: 1 when first delivered, and one more for each update
    # delivered after responses were written or changed (horatio.responses).
    revision: Mapped[int] = mapped_column(default=1, server_default="1")
    channel: Mapped[str]
    # pending, sent or failed; or cancelled, never sent, when the player turned off the
    # character's own Discord channel while it waited (#1134, horatio.delivery).
    status: Mapped[str] = mapped_column(default="pending", server_default="pending")
    test_mode: Mapped[bool] = mapped_column(default=False, server_default="false")
    message: Mapped[str]
    sent_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    attempts: Mapped[int] = mapped_column(default=0, server_default="0")
    last_error: Mapped[str | None]
    external_ids: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")
    # A pending delivery is not tried again before this (backing off after a failure).
    next_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Set when someone marked it sent by hand, having sent it themselves.
    marked_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class TroupeConnector(Record):
    """A way out of Horatio a troupe has set up, such as its Discord server
    (CONTEXT.md: Connector). In-app delivery is always on and has no row."""

    __tablename__ = "troupe_connectors"
    __table_args__ = (
        UniqueConstraint("troupe_id", "kind"),
        CheckConstraint("kind in ('discord', 'email')", name="kind"),
        CheckConstraint("mode in ('full', 'alert')", name="mode"),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    kind: Mapped[str]
    enabled: Mapped[bool] = mapped_column(default=False, server_default="false")
    # The whole result, or only a note that it is ready with a link to Horatio.
    mode: Mapped[str] = mapped_column(default="alert", server_default="alert")
    # Send everything to the connector's test target instead of to players.
    test_mode: Mapped[bool] = mapped_column(default=False, server_default="false")
    # The connector's own settings (a server, channels, a test target). No secrets.
    settings: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")


class RandomTable(Record):
    """A fill table, such as feeding or patrol results. Entries may name other
    tables in square brackets, "[Location]", to be filled in from them."""

    __tablename__ = "random_tables"
    __table_args__ = (UniqueConstraint("troupe_id", "name"),)

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    name: Mapped[str]
    entries: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")


class Project(Record):
    """Work a character does over several downtime cycles, such as changing its Path
    (MET: VTM p. 306): a target number of actions, and perhaps a least number a
    month or it starts over (horatio.projects)."""

    __tablename__ = "projects"
    __table_args__ = (
        CheckConstraint("kind in ('path_change', 'research', 'other')", name="kind"),
        CheckConstraint("status in ('proposed', 'active', 'finished', 'dropped')", name="status"),
        CheckConstraint("target >= 1", name="target"),
        CheckConstraint("monthly_minimum is null or monthly_minimum >= 1", name="monthly_minimum"),
        CheckConstraint("progress >= 0", name="progress"),
    )

    character_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), index=True
    )
    # The character's home troupe when it started: its staff keep the project, and
    # its cycles' actions count toward it.
    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    name: Mapped[str]
    kind: Mapped[str]
    target: Mapped[int]
    # Fewer actions than this toward it in a cycle starts it over; null for no such rule.
    monthly_minimum: Mapped[int | None]
    progress: Mapped[int] = mapped_column(default=0, server_default="0")
    # Proposed by its player until staff confirm it.
    status: Mapped[str] = mapped_column(default="proposed", server_default="proposed")
    # A Path change: the Path it changes to, and whether a teacher has it.
    path: Mapped[str] = mapped_column(default="", server_default="")
    with_teacher: Mapped[bool] = mapped_column(default=False, server_default="false")
    # How often it has started over.
    restarts: Mapped[int] = mapped_column(default=0, server_default="0")
    started_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    confirmed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # A finished Path change: staff changed the sheet's Morality to the new Path.
    sheet_changed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class ProjectCycle(Record):
    """What one completed cycle did for a project: the actions spent on it, and
    whether it started over for too few."""

    __tablename__ = "project_cycles"
    __table_args__ = (UniqueConstraint("project_id", "cycle_id"),)

    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    cycle_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("downtime_cycles.id"), index=True)
    spent: Mapped[int]
    started_over: Mapped[bool] = mapped_column(default=False, server_default="false")
    # The project's progress once the cycle was counted.
    progress: Mapped[int]


class BackgroundChange(Record):
    """A background raised or lowered for a while (horatio.downtime_effects): Crafts or
    Performance in a downtime raise Resources or Fame by 1 until the troupe's next cycle
    opens (MET: VtM core pp. 93, 96); overtaxed Resources are 2 lower until six games
    and three months have passed, whichever is later, half that once three downtime
    actions go on recovering (p. 103). Staff lower any other background for a while
    (#1373): a dot back every two games or a month, whichever is longer (p. 98), all
    back on a date, or when staff say. An Old Boy's Club Elysium gives a dot of Fame
    for two games or a month, whichever is longer (source "elysium", horatio.venues;
    Vol. II Issue 1 p. 132)."""

    __tablename__ = "background_changes"
    __table_args__ = (
        CheckConstraint(
            "source in ('crafts', 'performance', 'overtaxed', 'lowered', 'elysium')",
            name="source",
        ),
        CheckConstraint(
            "(source = 'lowered') = (recovery is not null)"
            " and recovery in ('book', 'date', 'staff')",
            name="recovery",
        ),
    )

    character_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), index=True
    )
    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"))
    # The background's name: "Resources", "Fame", or for one staff lower, any.
    trait: Mapped[str]
    # Which of a background bought once each it is: the Retainer's or identity's name.
    detail: Mapped[str] = mapped_column(default="", server_default="")
    delta: Mapped[int]
    source: Mapped[str]
    # Lowered by staff: how the dots come back. "book", a dot every two games or a
    # month, whichever is longer (p. 98); "date", all on `ends_at`; "staff", when
    # staff say. None for the rest.
    recovery: Mapped[str | None]
    # Lowered by staff: why, and whether its player is shown why.
    reason: Mapped[str] = mapped_column(default="", server_default="")
    reason_shown: Mapped[bool] = mapped_column(default=False, server_default="false")
    # Staff gave the dots back before their time.
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ended_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # The response staff applied it from; undoing it there removes it.
    response_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("responses.id", ondelete="CASCADE"), index=True
    )
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # Overtaxed: the games to play and the date to pass, whichever is later. A month's
    # boost has neither: it lasts until the troupe's next cycle opens.
    games: Mapped[int] = mapped_column(default=0, server_default="0")
    ends_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The response whose three actions halved an overtaxed loss's wait.
    halved_by_response_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("responses.id", ondelete="SET NULL")
    )
    added_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
