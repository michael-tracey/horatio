"""Deleting a character for good.

Only a character in no troupe can be deleted, so its player must first leave
every troupe, and each of those troupes' logs records that it left. Deletion
then records one last entry in every troupe the character was ever in (or one
outside them, for a character never in a troupe), and removes the character and
everything that is only about it: its sheet, XP, approvals, diableries,
equipment, backstory, its downtime submissions and their responses, the
scheduled games it checked in to and what it asked the storytellers there, and
its games on the Play View with their taps, counters, modifiers and derangements.
The troupe logs keep their entries, with the character's name.
"""

import uuid

from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from horatio import audit, social_age, title_history
from horatio.models import (
    AllowanceAdjustment,
    AlternateIdentity,
    Answer,
    Approval,
    AuditEvent,
    Backstory,
    BackstoryAnswer,
    BackstoryFeedback,
    BloodBond,
    BondReport,
    Boon,
    BoonEvent,
    Character,
    CharacterTitle,
    CharacterTrait,
    CycleParticipant,
    Delivery,
    Diablerie,
    DisciplinePurchase,
    Embrace,
    EquipmentEvent,
    EquipmentItem,
    FeedingAdjustment,
    FeedingCard,
    GameAttendance,
    GameRequest,
    GameXpAward,
    HomeTroupeChange,
    Location,
    Nomination,
    PlayCounter,
    PlayDerangement,
    PlayEffect,
    PlayEvent,
    PlayGame,
    PoolModifier,
    ReconciliationItem,
    Remembrance,
    Response,
    Retainer,
    SheetVersion,
    Submission,
    Teaching,
    TraitException,
    TroupeMembership,
    User,
    Vaulderie,
    VaulderieParticipant,
    VinculumTie,
    XpEntry,
)
from horatio.sheets import conflict, memberships


def delete_character(db: Session, player: User, character: Character) -> None:
    """For a PC, its player deletes it once it is in no troupe. An NPC is deleted by
    its troupe's staff whenever they like."""
    if character.kind == "pc" and memberships(db, character):
        raise conflict("Remove the character from every troupe before deleting it.")

    name = character.name
    if character.kind == "npc":
        # Whoever it was assigned to loses it, and is told (#1341).
        from horatio import npc_assignments  # imports horatio.notifications

        npc_assignments.end_for_npc(db, player, character, "deleted")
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
            character_name=name,
            splat=character.splat,
            kind=character.kind,
            creation_complete=character.creation_completed_at is not None,
            created_at=character.created_at.isoformat(),
        )
    db.flush()

    cid = character.id
    participants = select(CycleParticipant.id).where(CycleParticipant.character_id == cid)
    submissions = select(Submission.id).where(Submission.participant_id.in_(participants))
    answers = select(Answer.id).where(Answer.submission_id.in_(submissions))
    approvals = select(Approval.id).where(Approval.character_id == cid)
    changes = select(HomeTroupeChange.id).where(HomeTroupeChange.approval_id.in_(approvals))

    db.execute(delete(Response).where(Response.answer_id.in_(answers)))
    db.execute(delete(Delivery).where(Delivery.submission_id.in_(submissions)))
    db.execute(delete(Answer).where(Answer.submission_id.in_(submissions)))
    db.execute(delete(Submission).where(Submission.participant_id.in_(participants)))
    db.execute(
        delete(AllowanceAdjustment).where(AllowanceAdjustment.participant_id.in_(participants))
    )
    db.execute(delete(FeedingAdjustment).where(FeedingAdjustment.participant_id.in_(participants)))
    # The Rack's cards dealt to it go; one it took goes back on the Rack.
    db.execute(delete(FeedingCard).where(FeedingCard.dealt_to.in_(participants)))
    db.execute(
        update(FeedingCard)
        .where(FeedingCard.taken_by.in_(participants))
        .values(taken_by=None, taken_at=None)
    )
    # Its remembrances go, with the memories of it; and its Player Nominations and
    # memories of others; those about it keep their words, unlinked.
    remembered = select(Remembrance.id).where(Remembrance.character_id == cid)
    db.execute(delete(Nomination).where(Nomination.remembrance_id.in_(remembered)))
    db.execute(delete(Remembrance).where(Remembrance.character_id == cid))
    db.execute(delete(Nomination).where(Nomination.participant_id.in_(participants)))
    db.execute(
        update(Nomination)
        .where(Nomination.about_character_id == cid)
        .values(about_character_id=None)
    )
    db.execute(delete(CycleParticipant).where(CycleParticipant.character_id == cid))
    # Its game XP awards, which point at its XP entries.
    db.execute(delete(GameXpAward).where(GameXpAward.character_id == cid))
    db.execute(delete(XpEntry).where(XpEntry.character_id == cid))
    db.execute(
        delete(ReconciliationItem).where(ReconciliationItem.home_troupe_change_id.in_(changes))
    )
    db.execute(delete(TraitException).where(TraitException.character_id == cid))
    db.execute(delete(HomeTroupeChange).where(HomeTroupeChange.approval_id.in_(approvals)))
    db.execute(delete(DisciplinePurchase).where(DisciplinePurchase.approval_id.in_(approvals)))
    db.execute(delete(Diablerie).where(Diablerie.character_id == cid))
    # What it was taught goes; what it taught keeps its name.
    db.execute(delete(Teaching).where(Teaching.character_id == cid))
    db.execute(
        update(Teaching)
        .where(Teaching.teacher_id == cid)
        .values(teacher_id=None, spent_game_id=None)
    )
    db.execute(delete(Approval).where(Approval.character_id == cid))
    db.execute(
        update(TroupeMembership)
        .where(TroupeMembership.character_id == cid)
        .values(approved_version_id=None)
    )
    db.execute(delete(TroupeMembership).where(TroupeMembership.character_id == cid))
    db.execute(delete(SheetVersion).where(SheetVersion.character_id == cid))
    db.execute(delete(Retainer).where(Retainer.character_id == cid))
    db.execute(delete(AlternateIdentity).where(AlternateIdentity.character_id == cid))
    db.execute(update(Retainer).where(Retainer.npc_id == cid).values(npc_id=None))
    # A ghoul bound to it keeps its domitor by name.
    db.execute(
        update(Character)
        .where(Character.domitor_id == cid)
        .values(domitor_id=None, domitor_name=name)
    )
    # Its own Embrace goes with it; a childe it sired keeps its sire by name.
    db.execute(delete(Embrace).where(Embrace.character_id == cid))
    db.execute(update(Embrace).where(Embrace.sire_id == cid).values(sire_id=None))
    db.execute(
        update(Character)
        .where(Character.sire_id == cid)
        .values(
            sire_id=None, sire_name=name, sire_clan=social_age.standings(db, [cid])[cid].clan or ""
        )
    )
    # The scheduled games it checked in to, then its games on the Play View, with
    # their taps, and what the player kept there.
    db.execute(delete(GameRequest).where(GameRequest.character_id == cid))
    db.execute(delete(GameAttendance).where(GameAttendance.character_id == cid))
    # Its effects that last until undone go with it; one it used on another character
    # stays on that character, with its name (horatio.play_effects).
    db.execute(delete(PlayEffect).where(PlayEffect.character_id == cid))
    db.execute(
        update(PlayEffect)
        .where(PlayEffect.source_character_id == cid)
        .values(source_character_id=None, source_name=character.name)
    )
    games = select(PlayGame.id).where(PlayGame.character_id == cid)
    db.execute(delete(PlayEvent).where(PlayEvent.game_id.in_(games)))
    db.execute(delete(PlayGame).where(PlayGame.character_id == cid))
    db.execute(delete(PlayCounter).where(PlayCounter.character_id == cid))
    db.execute(delete(PlayDerangement).where(PlayDerangement.character_id == cid))
    db.execute(delete(PoolModifier).where(PoolModifier.character_id == cid))
    # Its equipment, with each item's history; another item's history keeps its name.
    held = select(EquipmentItem.id).where(EquipmentItem.character_id == cid)
    db.execute(delete(EquipmentEvent).where(EquipmentEvent.item_id.in_(held)))
    db.execute(delete(EquipmentItem).where(EquipmentItem.character_id == cid))
    db.execute(delete(CharacterTrait).where(CharacterTrait.character_id == cid))
    db.execute(delete(BackstoryAnswer).where(BackstoryAnswer.character_id == cid))
    db.execute(delete(BackstoryFeedback).where(BackstoryFeedback.character_id == cid))
    db.execute(delete(Backstory).where(Backstory.character_id == cid))
    db.execute(delete(CharacterTitle).where(CharacterTitle.character_id == cid))
    # Its holdings of titles end, and stay in each troupe's court history under its name.
    title_history.ended(db, "deleted", character_id=cid)
    # A troupe's locations it controlled, jointly or as heir, keep its name; a Haven
    # of its is one no longer.
    name = character.name
    db.execute(
        update(Location)
        .where(Location.controller_id == cid)
        .values(control="named", controller_id=None, controller_name=name)
    )
    db.execute(
        update(Location).where(Location.joint_id == cid).values(joint_id=None, joint_name=name)
    )
    db.execute(update(Location).where(Location.heir_id == cid).values(heir_id=None, heir_name=name))
    db.execute(
        update(Location)
        .where(Location.haven_of_id == cid, Location.kind == "haven")
        .values(kind="standard")
    )
    db.execute(
        update(Location)
        .where(Location.haven_of_id == cid)
        .values(haven_of_id=None, haven_advantages=[])
    )
    # A blood bond it is on either side of keeps its name.
    db.execute(
        update(BloodBond).where(BloodBond.thrall_id == cid).values(thrall_id=None, thrall_name=name)
    )
    db.execute(
        update(BloodBond)
        .where(BloodBond.regnant_id == cid)
        .values(regnant_id=None, regnant_name=name)
    )
    # So does a drink reported with it on the other side (one it reported goes with its
    # requests).
    db.execute(
        update(BondReport)
        .where(BondReport.thrall_id == cid)
        .values(thrall_id=None, thrall_name=name)
    )
    db.execute(
        update(BondReport)
        .where(BondReport.regnant_id == cid)
        .values(regnant_id=None, regnant_name=name)
    )
    # A Vaulderie it took part in or officiated, and a background tie it is in, keep its
    # name (#666).
    db.execute(
        update(VaulderieParticipant)
        .where(VaulderieParticipant.character_id == cid)
        .values(character_id=None, name=name)
    )
    db.execute(
        update(Vaulderie)
        .where(Vaulderie.officiant_id == cid)
        .values(officiant_id=None, officiant_name=name)
    )
    db.execute(
        update(VinculumTie).where(VinculumTie.one_id == cid).values(one_id=None, one_name=name)
    )
    db.execute(
        update(VinculumTie)
        .where(VinculumTie.other_id == cid)
        .values(other_id=None, other_name=name)
    )
    # A boon it owes or holds keeps its name; its log forgets who it was done as.
    db.execute(update(Boon).where(Boon.debtor_id == cid).values(debtor_id=None, debtor_name=name))
    db.execute(
        update(Boon).where(Boon.creditor_id == cid).values(creditor_id=None, creditor_name=name)
    )
    db.execute(
        update(BoonEvent).where(BoonEvent.as_character_id == cid).values(as_character_id=None)
    )
    db.execute(update(AuditEvent).where(AuditEvent.character_id == cid).values(character_id=None))
    db.delete(character)
    db.flush()
