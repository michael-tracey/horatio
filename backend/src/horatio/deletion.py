"""Deleting a character for good, and saying beforehand what that does (#1457).

Only a character in no troupe can be deleted, so its player must first leave
every troupe, and each of those troupes' logs records that it left. An NPC is
deleted by its troupe's lead and storytellers whenever they like. Deletion
then records one last entry in every troupe the character was ever in (or one
outside them, for a character never in a troupe), and removes the character and
everything that is only about it: its sheet, XP, approvals, diableries,
equipment, backstory, its downtime submissions and their responses, the
scheduled games it checked in to and what it asked the storytellers there, and
its games on the Play View with their taps, counters, modifiers and derangements.
What it shares with others stays, with its name: boons, blood bonds, a ghoul's
domitor and a childe's sire, locations, Vaulderies, teaching, play effects, the
court history and the troupe logs. Nothing is left linking to a character that
is gone.

**One description of the links.** `LINKS` declares every foreign key to
`characters` once: what deleting does to its rows (its outcome), a label in plain
words, and how (or nothing, where the database's own ON DELETE does it).
`delete_character` acts on it, in its order, and `preview` reads it for the delete
dialog, so the dialog can't say one thing while deleting does another.
`tests/test_api_standing.py` checks that every foreign key to `characters` is
declared here, so a new table can't be missing from either.
"""

import uuid
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal

from sqlalchemy import ColumnElement, Select, delete, func, literal, select, union_all, update
from sqlalchemy.orm import InstrumentedAttribute, Session, aliased

from horatio import audit, place_history, social_age, title_history
from horatio.models import (
    AllowanceAdjustment,
    AlternateIdentity,
    Answer,
    AppliedHouseTrait,
    Approval,
    AuditEvent,
    BackgroundChange,
    Backstory,
    BackstoryAnswer,
    BackstoryFeedback,
    BloodBond,
    BondReport,
    Boon,
    BoonAudit,
    Boonbreaker,
    BoonEvent,
    BoonTalon,
    Character,
    CharacterCondition,
    CharacterTitle,
    CharacterTrait,
    Conversation,
    ConversationMember,
    ConversationMessage,
    ConversationRequest,
    ConversationRequestAnswer,
    CycleParticipant,
    Delivery,
    Diablerie,
    DisciplinePurchase,
    DomainEditor,
    ElysiumBreach,
    Embrace,
    EquipmentEvent,
    EquipmentItem,
    FeedingAdjustment,
    FeedingCard,
    GameAttendance,
    GameRequest,
    GameXpAward,
    HeldStatus,
    HomeTroupeChange,
    IdentityInvestigation,
    IdentityTest,
    InCharacterMessage,
    InfluenceEffect,
    InfluenceEntry,
    Letter,
    LetterAward,
    LetterEnclosure,
    LetterExamination,
    LetterGrant,
    LetterRecipient,
    LetterSecretReader,
    Location,
    MapArea,
    Nomination,
    Notification,
    NpcAssignment,
    NpcClaim,
    OwedAction,
    PlayCounter,
    PlayDerangement,
    PlayEffect,
    PlayEvent,
    PlayGame,
    PlayNotepad,
    PoolModifier,
    Project,
    Quest,
    QuestMember,
    QuestRequest,
    QuestRequirement,
    QuestThrow,
    ReconciliationItem,
    Remembrance,
    Response,
    Retainer,
    RetainerGrowth,
    Scene,
    SceneCharacter,
    SceneFight,
    SceneFightCard,
    SharedBackgroundEntry,
    SheetVersion,
    StatBlockLine,
    StatusBanMark,
    StatusSuppression,
    StockNpc,
    Submission,
    Teaching,
    TitleHolding,
    TraitException,
    Troupe,
    TroupeMembership,
    User,
    Vaulderie,
    VaulderieParticipant,
    VinculumTie,
    XpEntry,
    XpPlan,
)
from horatio.sheets import conflict, memberships

# What deleting does to a link's rows: they go with the character ("removed"); they
# stay and keep its name ("kept"); they stay, no longer saying it was them
# ("unlinked"); or, for an NPC assigned to someone, the assignment ends and they are
# told ("ended").
Outcome = Literal["removed", "kept", "unlinked", "ended"]
OUTCOMES: tuple[Outcome, ...] = ("removed", "kept", "unlinked", "ended")

# What deleting does to a link's rows: given the session, who deletes, and the character.
Clear = Callable[[Session, User, Character], None]


@dataclass(frozen=True)
class Link:
    """One foreign key to `characters`, and what deleting a character does to the rows
    that point at it."""

    column: InstrumentedAttribute[Any]
    outcome: Outcome
    # The rows, in plain words, as the delete dialog lists them: "boons it owes".
    label: str
    # What deleting does to them, in `LINKS`' order, before the character goes. None
    # where the database's own ON DELETE does it.
    clear: Clear | None = None
    # What the dialog calls each row, for a few names beside the count, with the
    # (outer) joins that needs from the link's table. None to count them only.
    name: Any = None
    joins: tuple[tuple[Any, ColumnElement[bool]], ...] = ()

    @property
    def table(self) -> str:
        return self.column.class_.__tablename__

    @property
    def key(self) -> str:
        """The link as "table.column", as the database has it."""
        return f"{self.table}.{self.column.property.columns[0].name}"


def _removed(column: InstrumentedAttribute[Any], *first: Clear) -> Clear:
    """Delete its rows, after `first`: what points at them."""

    def clear(db: Session, actor: User, character: Character) -> None:
        for step in first:
            step(db, actor, character)
        model: Any = column.class_
        db.execute(delete(model).where(column == character.id))

    return clear


def _kept(
    column: InstrumentedAttribute[Any], name: InstrumentedAttribute[Any] | None = None, **also: Any
) -> Clear:
    """Unlink its rows, writing the character's name into `name`, and setting `also`."""

    def clear(db: Session, actor: User, character: Character) -> None:
        values: dict[Any, Any] = {
            column: None,
            **{getattr(column.class_, k): v for k, v in also.items()},
        }
        if name is not None:
            values[name] = character.name
        model: Any = column.class_
        db.execute(update(model).where(column == character.id).values(values))

    return clear


# --- what goes before what it points at ----------------------------------------------------


def _remembrance_nominations(db: Session, actor: User, character: Character) -> None:
    """The memories of it, with its remembrances."""
    remembered = select(Remembrance.id).where(Remembrance.character_id == character.id)
    db.execute(delete(Nomination).where(Nomination.remembrance_id.in_(remembered)))


def _downtimes(db: Session, actor: User, character: Character) -> None:
    """Its downtime submissions and their responses, its allowance and feeding, and its
    Player Nominations and memories of others. The Rack's cards dealt to it go; one it
    took goes back on the Rack."""
    participants = select(CycleParticipant.id).where(CycleParticipant.character_id == character.id)
    submissions = select(Submission.id).where(Submission.participant_id.in_(participants))
    answers = select(Answer.id).where(Answer.submission_id.in_(submissions))
    db.execute(delete(Response).where(Response.answer_id.in_(answers)))
    db.execute(delete(Delivery).where(Delivery.submission_id.in_(submissions)))
    db.execute(delete(Answer).where(Answer.submission_id.in_(submissions)))
    db.execute(delete(Submission).where(Submission.participant_id.in_(participants)))
    db.execute(
        delete(AllowanceAdjustment).where(AllowanceAdjustment.participant_id.in_(participants))
    )
    db.execute(delete(FeedingAdjustment).where(FeedingAdjustment.participant_id.in_(participants)))
    db.execute(delete(FeedingCard).where(FeedingCard.dealt_to.in_(participants)))
    db.execute(
        update(FeedingCard)
        .where(FeedingCard.taken_by.in_(participants))
        .values(taken_by=None, taken_at=None)
    )
    db.execute(delete(Nomination).where(Nomination.participant_id.in_(participants)))


def _approval_steps(db: Session, actor: User, character: Character) -> None:
    approvals = select(Approval.id).where(Approval.character_id == character.id)
    changes = select(HomeTroupeChange.id).where(HomeTroupeChange.approval_id.in_(approvals))
    db.execute(
        delete(ReconciliationItem).where(ReconciliationItem.home_troupe_change_id.in_(changes))
    )
    db.execute(delete(HomeTroupeChange).where(HomeTroupeChange.approval_id.in_(approvals)))
    db.execute(delete(DisciplinePurchase).where(DisciplinePurchase.approval_id.in_(approvals)))


def _approved_versions(db: Session, actor: User, character: Character) -> None:
    db.execute(
        update(TroupeMembership)
        .where(TroupeMembership.character_id == character.id)
        .values(approved_version_id=None)
    )


def _childer(db: Session, actor: User, character: Character) -> None:
    """A childe it sired keeps its sire by name and clan."""
    clan = social_age.standings(db, [character.id])[character.id].clan or ""
    db.execute(
        update(Character)
        .where(Character.sire_id == character.id)
        .values(sire_id=None, sire_name=character.name, sire_clan=clan)
    )


def _play_events(db: Session, actor: User, character: Character) -> None:
    games = select(PlayGame.id).where(PlayGame.character_id == character.id)
    db.execute(delete(PlayEvent).where(PlayEvent.game_id.in_(games)))


def _equipment_events(db: Session, actor: User, character: Character) -> None:
    """Each of its items' history goes with it; another item's keeps its name."""
    held = select(EquipmentItem.id).where(EquipmentItem.character_id == character.id)
    db.execute(delete(EquipmentEvent).where(EquipmentEvent.item_id.in_(held)))


def _titles_end(db: Session, actor: User, character: Character) -> None:
    """Its holdings of titles end, and stay in each troupe's court history under its
    name."""
    title_history.ended(db, "deleted", character_id=character.id)


def _havens(db: Session, actor: User, character: Character) -> None:
    """A Haven of its is one no longer."""
    db.execute(
        update(Location)
        .where(Location.haven_of_id == character.id, Location.kind == "haven")
        .values(kind="standard")
    )
    db.execute(
        update(Location)
        .where(Location.haven_of_id == character.id)
        .values(haven_of_id=None, haven_advantages=[])
    )


def _assignments(db: Session, actor: User, character: Character) -> None:
    """Whoever it was assigned to loses it, and is told (#1341)."""
    from horatio import npc_assignments  # imports horatio.notifications

    npc_assignments.end_for_npc(db, actor, character, "deleted")


# The character on the other side of a link, for its name in the dialog.
_Other = aliased(Character)


def _other(
    column: InstrumentedAttribute[Any], fallback: InstrumentedAttribute[Any] | None = None
) -> dict[str, Any]:
    """Name each row by the character `column` links to, or by `fallback`."""
    name = _Other.name if fallback is None else func.coalesce(_Other.name, fallback)
    return {"name": name, "joins": ((_Other, _Other.id == column),)}


# Every foreign key to characters, in the order deleting acts on them: a row goes before
# what it points at.
LINKS: tuple[Link, ...] = (
    # Ended, and they're told: first, while it is still there to name.
    Link(
        NpcAssignment.character_id,
        "ended",
        "its assignment to a narrator or a player",
        _assignments,
        name=User.display_name,
        joins=((User, User.id == NpcAssignment.user_id),),
    ),
    # --- its downtimes ---
    Link(
        Remembrance.character_id,
        "removed",
        "its remembrances, with the memories of it",
        _removed(Remembrance.character_id, _remembrance_nominations),
    ),
    Link(
        Nomination.about_character_id,
        "unlinked",
        "Player Nominations about it, which keep their words",
        _kept(Nomination.about_character_id),
    ),
    Link(
        CycleParticipant.character_id,
        "removed",
        "its downtimes, with their submissions and responses",
        _removed(CycleParticipant.character_id, _downtimes),
    ),
    Link(Delivery.character_id, "removed", "downtime deliveries to it"),
    Link(OwedAction.character_id, "removed", "downtime actions owed to it"),
    Link(Project.character_id, "removed", "its downtime projects", name=Project.name),
    # --- its XP and approvals ---
    Link(
        GameXpAward.character_id,
        "removed",
        "its XP for games",
        _removed(GameXpAward.character_id),
    ),
    Link(XpEntry.character_id, "removed", "its XP history", _removed(XpEntry.character_id)),
    Link(XpPlan.character_id, "removed", "its XP plans"),
    Link(
        TraitException.character_id,
        "removed",
        "traits given to it by exception",
        _removed(TraitException.character_id),
    ),
    Link(Diablerie.character_id, "removed", "its diableries", _removed(Diablerie.character_id)),
    Link(
        Teaching.character_id,
        "removed",
        "teaching it was given",
        _removed(Teaching.character_id),
    ),
    Link(
        Teaching.teacher_id,
        "kept",
        "teaching it gave",
        _kept(Teaching.teacher_id, spent_game_id=None),
        **_other(Teaching.character_id, Teaching.student_name),
    ),
    Link(
        Approval.character_id,
        "removed",
        "its changes for approval, waiting and decided",
        _removed(Approval.character_id, _approval_steps),
    ),
    Link(
        TroupeMembership.character_id,
        "removed",
        "its places in troupes",
        _removed(TroupeMembership.character_id, _approved_versions),
        name=Troupe.name,
        joins=((Troupe, Troupe.id == TroupeMembership.troupe_id),),
    ),
    Link(
        SheetVersion.character_id,
        "removed",
        "its sheet's history",
        _removed(SheetVersion.character_id),
    ),
    Link(
        Retainer.character_id,
        "removed",
        "its Retainers",
        _removed(Retainer.character_id),
        name=Retainer.name,
    ),
    Link(
        AlternateIdentity.character_id,
        "removed",
        "its alternate identities",
        _removed(AlternateIdentity.character_id),
        name=AlternateIdentity.name,
    ),
    Link(
        Retainer.npc_id,
        "kept",
        "Retainers it is the NPC for",
        _kept(Retainer.npc_id),
        name=Retainer.name,
    ),
    Link(RetainerGrowth.npc_id, "unlinked", "XP it gained as a Retainer"),
    # --- domitor and sire ---
    Link(
        Character.domitor_id,
        "kept",
        "ghouls it is domitor to",
        _kept(Character.domitor_id, Character.domitor_name),
        name=Character.name,
    ),
    Link(Embrace.character_id, "removed", "its Embrace", _removed(Embrace.character_id)),
    Link(
        Embrace.sire_id,
        "kept",
        "Embraces it made",
        _kept(Embrace.sire_id, Embrace.sire_name),
        **_other(Embrace.character_id),
    ),
    Link(Character.sire_id, "kept", "childer it sired", _childer, name=Character.name),
    # --- its games and the Play View ---
    Link(
        GameRequest.character_id,
        "removed",
        "what it asked the storytellers at games",
        _removed(GameRequest.character_id),
    ),
    Link(
        GameAttendance.character_id,
        "removed",
        "the games it checked in to",
        _removed(GameAttendance.character_id),
    ),
    Link(
        PlayEffect.character_id,
        "removed",
        "effects on it that last until undone",
        _removed(PlayEffect.character_id),
    ),
    Link(
        PlayEffect.source_character_id,
        "kept",
        "effects it used on others",
        _kept(PlayEffect.source_character_id, PlayEffect.source_name),
        **_other(PlayEffect.character_id),
    ),
    Link(
        PlayGame.character_id,
        "removed",
        "its games on the Play View, with their taps",
        _removed(PlayGame.character_id, _play_events),
    ),
    Link(
        PlayCounter.character_id,
        "removed",
        "its Play View counters",
        _removed(PlayCounter.character_id),
    ),
    Link(
        PlayDerangement.character_id,
        "removed",
        "its Play View derangements",
        _removed(PlayDerangement.character_id),
    ),
    Link(
        PoolModifier.character_id,
        "removed",
        "its Play View modifiers",
        _removed(PoolModifier.character_id),
    ),
    Link(PlayNotepad.character_id, "removed", "its Play View notepad"),
    Link(
        SceneCharacter.character_id,
        "removed",
        "its places in scenes",
        name=Scene.name,
        joins=((Scene, Scene.id == SceneCharacter.scene_id),),
    ),
    Link(SceneFightCard.character_id, "removed", "its cards in fights"),
    Link(SceneFight.started_by_id, "unlinked", "fights it started"),
    Link(StatBlockLine.character_id, "removed", "staff's changes to its stat block"),
    # --- its equipment, sheet and backstory ---
    Link(
        EquipmentItem.character_id,
        "removed",
        "its equipment",
        _removed(EquipmentItem.character_id, _equipment_events),
        name=EquipmentItem.name,
    ),
    Link(EquipmentItem.blood_of_id, "kept", "vials of its blood", name=EquipmentItem.name),
    Link(EquipmentEvent.from_character_id, "kept", "equipment it handed on"),
    Link(EquipmentEvent.to_character_id, "kept", "equipment handed to it"),
    Link(
        CharacterTrait.character_id, "removed", "its sheet", _removed(CharacterTrait.character_id)
    ),
    Link(AppliedHouseTrait.character_id, "removed", "house rules' traits on its sheet"),
    Link(BackgroundChange.character_id, "removed", "changes to its backgrounds"),
    Link(
        BackstoryAnswer.character_id,
        "removed",
        "its backstory's answers",
        _removed(BackstoryAnswer.character_id),
    ),
    Link(
        BackstoryFeedback.character_id,
        "removed",
        "feedback on its backstory",
        _removed(BackstoryFeedback.character_id),
    ),
    Link(Backstory.character_id, "removed", "its backstory", _removed(Backstory.character_id)),
    # --- titles and status ---
    Link(
        CharacterTitle.character_id,
        "removed",
        "titles it holds",
        _removed(CharacterTitle.character_id),
        name=CharacterTitle.name,
    ),
    Link(
        TitleHolding.character_id,
        "kept",
        "titles in the court history",
        _titles_end,
        name=TitleHolding.name,
    ),
    Link(HeldStatus.character_id, "removed", "its status", name=HeldStatus.name),
    Link(HeldStatus.patron_id, "kept", "status it gave", name=HeldStatus.name),
    Link(StatusBanMark.character_id, "removed", "its status bans"),
    Link(StatusSuppression.character_id, "removed", "status it can't use for a while"),
    Link(ElysiumBreach.violator_id, "kept", "breaches of Elysium it made"),
    Link(
        CharacterCondition.character_id,
        "removed",
        "its lasting conditions",
        name=CharacterCondition.name,
    ),
    # --- the troupe's locations ---
    Link(
        Location.controller_id,
        "kept",
        "locations it controls",
        _kept(Location.controller_id, Location.controller_name, control="named"),
        name=Location.name,
    ),
    Link(
        Location.joint_id,
        "kept",
        "locations it controls jointly",
        _kept(Location.joint_id, Location.joint_name),
        name=Location.name,
    ),
    Link(
        Location.heir_id,
        "kept",
        "locations it is heir to",
        _kept(Location.heir_id, Location.heir_name),
        name=Location.name,
    ),
    Link(
        Location.haven_of_id,
        "unlinked",
        "its havens, which stay as ordinary locations",
        _havens,
        name=Location.name,
    ),
    Link(
        MapArea.claimant_id,
        "kept",
        "domain claims on the troupe's maps, which keep its name",
        _kept(MapArea.claimant_id, MapArea.claimant_name, claimant="named"),
        name=MapArea.name,
    ),
    Link(DomainEditor.character_id, "removed", "its grants to edit domains on the troupe's maps"),
    # --- blood bonds and the Vaulderie ---
    Link(
        BloodBond.thrall_id,
        "kept",
        "blood bonds it is a thrall in",
        _kept(BloodBond.thrall_id, BloodBond.thrall_name),
        **_other(BloodBond.regnant_id, BloodBond.regnant_name),
    ),
    Link(
        BloodBond.regnant_id,
        "kept",
        "blood bonds it is the regnant of",
        _kept(BloodBond.regnant_id, BloodBond.regnant_name),
        **_other(BloodBond.thrall_id, BloodBond.thrall_name),
    ),
    Link(
        BondReport.thrall_id,
        "kept",
        "drinks reported with it as thrall",
        _kept(BondReport.thrall_id, BondReport.thrall_name),
    ),
    Link(
        BondReport.regnant_id,
        "kept",
        "drinks reported with it as regnant",
        _kept(BondReport.regnant_id, BondReport.regnant_name),
    ),
    Link(
        VaulderieParticipant.character_id,
        "kept",
        "Vaulderies it took part in",
        _kept(VaulderieParticipant.character_id, VaulderieParticipant.name),
    ),
    Link(
        Vaulderie.officiant_id,
        "kept",
        "Vaulderies it officiated",
        _kept(Vaulderie.officiant_id, Vaulderie.officiant_name),
    ),
    Link(
        VinculumTie.one_id,
        "kept",
        "Vinculum ties it is in",
        _kept(VinculumTie.one_id, VinculumTie.one_name),
        **_other(VinculumTie.other_id, VinculumTie.other_name),
    ),
    Link(
        VinculumTie.other_id,
        "kept",
        "Vinculum ties it is in",
        _kept(VinculumTie.other_id, VinculumTie.other_name),
        **_other(VinculumTie.one_id, VinculumTie.one_name),
    ),
    # --- boons ---
    Link(
        Boon.debtor_id,
        "kept",
        "boons it owes",
        _kept(Boon.debtor_id, Boon.debtor_name),
        **_other(Boon.creditor_id, Boon.creditor_name),
    ),
    Link(
        Boon.creditor_id,
        "kept",
        "boons it holds",
        _kept(Boon.creditor_id, Boon.creditor_name),
        **_other(Boon.debtor_id, Boon.debtor_name),
    ),
    Link(
        BoonEvent.as_character_id,
        "unlinked",
        "changes to the boon ledger made as it",
        _kept(BoonEvent.as_character_id),
    ),
    Link(BoonAudit.subject_id, "kept", "audits of its boons"),
    Link(BoonAudit.as_character_id, "unlinked", "boon audits made as it"),
    Link(BoonAudit.given_to_id, "unlinked", "boon audits given to it"),
    Link(BoonTalon.character_id, "removed", "its access to the boon ledger as a Lesser Harpy"),
    Link(BoonTalon.given_by_id, "unlinked", "Lesser Harpies it named"),
    Link(Boonbreaker.character_id, "removed", "its marks as a Boonbreaker"),
    Link(Boonbreaker.declared_as_id, "unlinked", "Boonbreakers it declared"),
    # --- influence, quests and the rest ---
    Link(InfluenceEntry.character_id, "kept", "its entries in the influence log"),
    Link(InfluenceEntry.target_character_id, "kept", "influence actions aimed at it"),
    Link(InfluenceEffect.character_id, "kept", "influence effects on it"),
    Link(QuestRequest.character_id, "removed", "its quest requests"),
    Link(
        QuestMember.character_id,
        "removed",
        "its places in quests",
        name=Quest.name,
        joins=((Quest, Quest.id == QuestMember.quest_id),),
    ),
    Link(QuestThrow.character_id, "removed", "its throws in quests"),
    Link(Quest.leader_id, "unlinked", "quests it led", name=Quest.name),
    Link(QuestRequirement.met_by_character_id, "kept", "quest requirements it met"),
    Link(SharedBackgroundEntry.character_id, "kept", "its entries in shared backgrounds' logs"),
    Link(IdentityInvestigation.investigator_id, "removed", "identity investigations it made"),
    Link(IdentityInvestigation.target_id, "removed", "identity investigations into it"),
    Link(IdentityTest.investigator_id, "removed", "identity tests it made"),
    Link(IdentityTest.target_id, "removed", "identity tests of it"),
    Link(InCharacterMessage.character_id, "removed", "its messages in IC chat"),
    # Shared with the other characters in them (#1465): they keep its name.
    Link(
        ConversationMember.character_id,
        "kept",
        "its private conversations on Discord",
        name=Conversation.channel_name,
        joins=((Conversation, Conversation.id == ConversationMember.conversation_id),),
    ),
    Link(Conversation.asked_as_id, "unlinked", "private conversations asked for as it"),
    # Requests for busy characters (#1508) keep its name, in each one's log.
    Link(Conversation.held_as_id, "unlinked", "private conversations it put on hold"),
    Link(ConversationRequest.asked_as_id, "kept", "requests for conversations it made"),
    Link(ConversationRequestAnswer.character_id, "kept", "requests for conversations made of it"),
    # Its messages in conversations held in Horatio (#1510) keep its name.
    Link(ConversationMessage.character_id, "kept", "its messages in private conversations"),
    # Its letters stay with the characters they went between, with its name (#1473).
    Link(Letter.sender_id, "kept", "letters it sent", name=Letter.subject),
    # Forged in its name (#1495): counted with those it sent, as the world sees them,
    # and never named, so the dialog doesn't tell its player of a forgery.
    Link(Letter.forged_as_id, "kept", "letters it sent"),
    Link(
        LetterRecipient.character_id,
        "kept",
        "letters it received",
        name=Letter.subject,
        joins=((Letter, Letter.id == LetterRecipient.letter_id),),
    ),
    Link(LetterGrant.character_id, "removed", "extra letters it was given"),
    Link(LetterAward.character_id, "removed", "letter awards it was given"),
    # What its packages enclosed stays on record, with its name (#1497).
    Link(LetterEnclosure.from_character_id, "kept", "what its packages enclosed"),
    Link(LetterEnclosure.to_character_id, "kept", "what packages brought it"),
    Link(LetterSecretReader.character_id, "removed", "its reading of letters' secret writing"),
    Link(LetterExamination.character_id, "removed", "what examining its letters found"),
    Link(NpcClaim.character_id, "removed", "its claim links"),
    Link(StockNpc.character_id, "removed", "its Stock NPC rating and specializations"),
    Link(Notification.character_id, "kept", "notifications about it"),
    # Last: the logs keep its name, as each entry says it.
    Link(
        AuditEvent.character_id,
        "kept",
        "its entries in the logs",
        _kept(AuditEvent.character_id),
    ),
)


@dataclass(frozen=True)
class Found:
    """One kind of link the character has, for the delete dialog: how many rows, and
    a few of their names."""

    outcome: Outcome
    label: str
    count: int
    names: list[str]


# How many names the dialog shows beside a count.
NAMES = 3


def _names(link: Link, cid: uuid.UUID) -> Select[Any]:
    query: Select[Any] = select(link.name).select_from(link.column.class_)
    for target, on in link.joins:
        query = query.outerjoin(target, on)
    return (
        query.where(link.column == cid, link.name.is_not(None), link.name != "")
        .distinct()
        .order_by(link.name)
        .limit(NAMES)
    )


def preview(db: Session, character: Character) -> list[Found]:
    """What deleting the character would do: each kind of link it has, in `LINKS`'
    order, with how many rows and up to `NAMES` of their names. Its counts in one
    query, then one for the names of each kind it has."""
    cid = character.id
    counts = union_all(
        *(
            select(literal(i).label("i"), func.count().label("n"))
            .select_from(link.column.class_)
            .where(link.column == cid)
            for i, link in enumerate(LINKS)
        )
    )
    # Two links with one label, such as either side of a Vinculum tie, are one line.
    found: dict[str, Found] = {}
    for i, n in sorted((row.i, row.n) for row in db.execute(counts)):
        if not n:
            continue
        link = LINKS[i]
        names = [str(x) for x in db.scalars(_names(link, cid))] if link.name is not None else []
        had = found.get(link.label)
        if had is not None:
            n += had.count
            names = sorted({*had.names, *names})[:NAMES]
        found[link.label] = Found(link.outcome, link.label, n, names)
    return list(found.values())


def delete_character(db: Session, player: User, character: Character) -> None:
    """For a PC, its player deletes it once it is in no troupe. An NPC is deleted by
    its troupe's lead and storytellers whenever they like (horatio.permissions)."""
    if character.kind == "pc" and memberships(db, character):
        raise conflict("Remove the character from every troupe before deleting it.")

    # What ends, and tells someone, goes first, while it is there to name.
    for link in LINKS:
        if link.outcome == "ended" and link.clear is not None:
            link.clear(db, player, character)
    troupe_ids: list[uuid.UUID | None] = list(
        db.scalars(
            select(TroupeMembership.troupe_id)
            .where(TroupeMembership.character_id == character.id)
            .distinct()
        )
    )
    # Every troupe it was in gets an entry for its log, and the custodian's search of
    # the whole log finds each. One that was never in a troupe gets one outside them,
    # so its deletion is still on record (#1063).
    for troupe_id in troupe_ids or [None]:
        audit.record(
            db,
            player,
            "npc.deleted" if character.kind == "npc" else "character.deleted",
            troupe_id=troupe_id,
            character_id=character.id,
            character_name=character.name,
            splat=character.splat,
            kind=character.kind,
            creation_complete=character.creation_completed_at is not None,
            created_at=character.created_at.isoformat(),
        )
    db.flush()

    # Who held a place through time keeps its name (#1638): not among `LINKS`, which the
    # delete dialog lists for its player, as a location's past controllers are staff's.
    place_history.keep_name(db, character)
    for link in LINKS:
        if link.outcome != "ended" and link.clear is not None:
            link.clear(db, player, character)
    db.delete(character)
    db.flush()
