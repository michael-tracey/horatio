"""A troupe's characters and log, for its storytellers and assistant storytellers."""

import uuid
from collections.abc import Mapping
from dataclasses import replace
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import HTTPException, Query, status
from pydantic import BaseModel, ConfigDict
from sqlalchemy import Select, select

from horatio import (
    backstories,
    bonds,
    boons,
    character_filter,
    npc_assignments,
    npc_gifts,
    pictures,
    quick_npcs,
    social_age,
    suspensions,
    titles,
    whos_who,
)
from horatio.api.downtimes import staff_troupe
from horatio.api.lines_veils import LinesVeils, lines_veils_of
from horatio.api.printing import PrintedSheet, print_sheet
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.models import (
    Approval,
    AuditEvent,
    Character,
    NpcAssignment,
    NpcClaim,
    RuleSet,
    StockNpc,
    TraitCategory,
    Troupe,
    TroupeMembership,
    User,
)
from horatio.permissions import (
    TroupeAction,
    may,
    open_to,
    require_troupe_action,
    troupe_role,
)
from horatio.rules.model import RuleSetData
from horatio.rules.npc_kinds import kind_name
from horatio.rules.store import read_troupe_rules
from horatio.titles import and_list

router = APIRouter(prefix="/troupes/{troupe_id}", tags=["roster"])


class AssigneeOut(BaseModel):
    """Someone an NPC is assigned to, to view and play (horatio.npc_assignments)."""

    # The assignment, to take it back by.
    id: uuid.UUID
    user_id: uuid.UUID
    handle: str
    display_name: str
    # What it was assigned to them as: "narrator" or "player".
    as_role: str


class RosterEntry(BaseModel):
    character_id: uuid.UUID
    character_name: str
    player_name: str
    # None for an NPC, whose player_name is "NPC".
    player_id: uuid.UUID | None
    player_handle: str | None
    # The character's pronouns, and its player's (None for an NPC); None for none.
    pronouns: str | None
    player_pronouns: str | None
    # The player's account is suspended (horatio.suspensions): the character takes
    # no new actions until it is lifted.
    player_suspended: bool = False
    kind: str  # pc | npc
    # vampire, ghoul…: the rules its sheet is built by.
    splat: str
    # Its player (or staff, for an NPC) has finished building it.
    creation_complete: bool
    # The player has retired the character.
    retired: bool
    # An NPC staff can give to a player as it stands (horatio.npc_gifts).
    givable: bool = False
    # An NPC's kind (horatio.rules.npc_kinds) and the kind's name, its form (sheeted
    # or stock) and a Stock NPC's rating; None for a PC, or for a sheeted NPC's rating.
    npc_kind: str | None
    npc_kind_name: str | None
    npc_form: str | None
    stock_rating: int | None
    # How many a Stock NPC stands for (issue #1056); None for anyone else.
    stock_count: int | None = None
    # Staff list the NPC on the troupe's Who's Who though it holds no title there.
    on_whos_who: bool
    # When the NPC's open claim link expires (horatio.npc_gifts), if it has one.
    claim_expires_at: datetime | None
    titles: list[str]
    # Those of another sect than the character's, kept for staff to look at.
    out_of_sect_titles: list[str]
    # The one of them that gives it status; None if none is active.
    active_title: str | None = None
    # From the sheet as it stands, if it has one.
    sect: str | None
    # Where its picture is (horatio.pictures), or None.
    picture: str | None
    # From the sheet as it stands (horatio.social_age).
    clan: str | None
    # Neonate, Ancilla or Elder.
    social_age: str
    # The troupe holds the character's sheet; otherwise the character visits.
    home: bool
    # Its clan has a seat at court here (horatio.whos_who); if not, who speaks for it.
    seated: bool
    represented_by: str | None
    # Waiting for this troupe to accept it as home.
    waiting: bool
    # Discipline dots waiting on this troupe.
    disciplines_waiting: int
    # Its backstory waits for this troupe's storytellers to read (horatio.backstories).
    backstory_waiting: bool = False
    joined_at: datetime
    # The player's lines and veils, on an active PC (horatio.lines_veils).
    lines_veils: LinesVeils | None
    # Those an NPC is assigned to, to view and play (#1341), for the troupe's running
    # staff; empty for anyone else, and for a PC.
    assigned_to: list[AssigneeOut] = []
    # An NPC its staff archived (horatio.npc_archive): listed only when asked for.
    archived: bool = False


class LogEntry(BaseModel):
    id: uuid.UUID
    at: datetime
    action: str
    message: str
    actor_id: uuid.UUID | None
    actor_name: str | None
    character_id: uuid.UUID | None
    character_name: str | None
    # A PC's player, named in the message unless they are the one who did it.
    player_id: uuid.UUID | None
    player_name: str | None
    data: dict[str, Any]


@router.get("/characters")
def roster(
    troupe_id: uuid.UUID, db: DbSession, user: CurrentUser, archived: bool = False
) -> list[RosterEntry]:
    """Every character in the troupe now, its NPCs among them: those whose home it is
    first, then visitors; its archived NPCs only if `archived` asks for them. For a
    narrator or player with NPCs assigned to them here (#1341), those NPCs alone, and
    nothing that is staff's."""
    troupe = db.get(Troupe, troupe_id)
    if troupe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such troupe.")
    role = troupe_role(db, user, troupe)
    staff = open_to(user, troupe) and may(user, role, TroupeAction.VIEW_MEMBER_CHARACTERS, troupe)
    held = npc_assignments.held_in(db, user, troupe) if not staff else set()
    if not staff and not held:
        require_troupe_action(db, user, troupe, TroupeAction.VIEW_MEMBER_CHARACTERS)
    shows_lines_veils = staff and may(user, role, TroupeAction.VIEW_LINES_VEILS, troupe)
    query = (
        select(TroupeMembership, Character, User)
        .join(Character, TroupeMembership.character_id == Character.id)
        .join(User, Character.player_id == User.id)
        .where(TroupeMembership.troupe_id == troupe_id, TroupeMembership.left_at.is_(None))
    )
    # A Quick NPC assigned to someone is among theirs; staff find theirs under Quick NPCs.
    query = query.where(Character.id.in_(held) if not staff else quick_npcs.listed(archived))
    rows = list(db.execute(query))
    standing = social_age.standings(db, [c.id for _, c, _ in rows])
    suspended = suspensions.suspended_ids(db, [c.player_id for _, c, _ in rows if c.kind == "pc"])
    sects = titles.character_sects(db, [c.id for _, c, _ in rows])
    known = titles.title_data(db, troupe_id)
    seated = whos_who.seated_clans(db, troupe)
    held = titles.held_by(db, troupe_id, [c.id for _, c, _ in rows])
    active = titles.active_titles(db, troupe_id)
    backstories_waiting = set(backstories.waiting(db, troupe))
    pending = list(
        db.execute(
            select(Approval.character_id, Approval.kind).where(
                Approval.troupe_id == troupe_id, Approval.status == "pending"
            )
        )
    )
    npc_ids = [c.id for _, c, _ in rows if c.kind == "npc"]
    stock_rows = {
        row.character_id: row
        for row in db.scalars(select(StockNpc).where(StockNpc.character_id.in_(npc_ids)))
    }
    claims = {
        row.character_id: row.expires_at
        for row in db.scalars(
            select(NpcClaim).where(
                NpcClaim.character_id.in_(npc_ids), NpcClaim.expires_at > datetime.now(UTC)
            )
        )
    }
    if not staff:
        claims = {}
    assigned: dict[uuid.UUID, list[AssigneeOut]] = {}
    if staff:
        for a, person in db.execute(
            select(NpcAssignment, User)
            .join(User, User.id == NpcAssignment.user_id)
            .where(NpcAssignment.troupe_id == troupe.id)
            .order_by(User.display_name, User.handle)
        ):
            assigned.setdefault(a.character_id, []).append(
                AssigneeOut(
                    id=a.id,
                    user_id=person.id,
                    handle=person.handle,
                    display_name=person.display_name,
                    as_role=a.as_role,
                )
            )
    entries = [
        RosterEntry(
            character_id=c.id,
            character_name=c.name,
            player_name=player.display_name if c.kind == "pc" else "NPC",
            player_id=player.id if c.kind == "pc" else None,
            player_handle=player.handle if c.kind == "pc" else None,
            pronouns=c.pronouns,
            player_pronouns=player.pronouns if c.kind == "pc" else None,
            player_suspended=c.kind == "pc" and player.id in suspended,
            kind=c.kind,
            splat=c.splat,
            creation_complete=c.creation_completed_at is not None,
            retired=c.status == "retired",
            givable=staff and c.kind == "npc" and npc_gifts.npc_refusal(c) is None,
            npc_kind=c.npc_kind if c.kind == "npc" else None,
            npc_kind_name=kind_name(c.npc_kind, c.npc_custom_kind) if c.kind == "npc" else None,
            npc_form=c.npc_form if c.kind == "npc" else None,
            stock_rating=stock_rows[c.id].rating if c.id in stock_rows else None,
            stock_count=stock_rows[c.id].count if c.id in stock_rows else None,
            on_whos_who=c.kind == "npc" and c.on_whos_who,
            claim_expires_at=claims.get(c.id),
            titles=held[c.id],
            out_of_sect_titles=[
                t for t in held[c.id] if titles.out_of_sect(known.get(t), sects.get(c.id))
            ],
            active_title=active.get(c.id),
            sect=sects.get(c.id),
            picture=pictures.picture_url(c.id, c.picture_id),
            clan=standing[c.id].clan,
            social_age=standing[c.id].age,
            home=c.home_troupe_id == troupe_id,
            seated=whos_who.has_seat(seated, standing[c.id].clan),
            represented_by=None
            if whos_who.has_seat(seated, standing[c.id].clan)
            else m.represented_by,
            waiting=(c.id, "home_troupe_change") in pending,
            disciplines_waiting=sum(1 for p in pending if p == (c.id, "discipline")),
            backstory_waiting=c.id in backstories_waiting,
            joined_at=m.joined_at,
            lines_veils=lines_veils_of(player)
            if shows_lines_veils and c.kind == "pc" and c.status == "active"
            else None,
            assigned_to=assigned.get(c.id, []),
            archived=c.archived_at is not None,
        )
        for m, c, player in rows
    ]
    return sorted(entries, key=lambda e: (not e.home, e.character_name.lower()))


class EquipmentMatch(BaseModel):
    """What an equipment condition asks of an item; empty fields match anything."""

    model_config = ConfigDict(extra="forbid")

    kind: str | None = None
    quality: str | None = None
    # Words in the quality's detail.
    detail: str | None = None
    # Special items only.
    special: bool | None = None
    # Words in its name.
    name: str | None = None


class FilterCondition(BaseModel):
    """One condition of a character filter; see horatio.character_filter."""

    model_config = ConfigDict(extra="forbid")

    what: str
    which: str | None = None
    op: str
    value: int | str | list[str] | EquipmentMatch | None = None


class FilterGroup(BaseModel):
    """Conditions and groups, all or any of which must hold."""

    model_config = ConfigDict(extra="forbid")

    match: Literal["all", "any"] = "all"
    items: list["FilterGroup | FilterCondition"]


class FilterMatch(BaseModel):
    character_id: uuid.UUID
    # The number each condition compared, keyed "trait:skills/Occult", "xp:earned"…
    values: dict[str, int]
    # With an equipment condition, the items it holds that the filter asks about:
    # those a "has" matches, or with only "lacks", all it holds.
    equipment: list[str]


def troupe_catalogue(db: DbSession, troupe_id: uuid.UUID) -> RuleSetData:
    """Every category and trait a character in the troupe can have, for a filter to
    name: the Vampire rule set's, with those only another splat has, such as a
    ghoul's Domitor's In-Clan Disciplines. Any splat counts, as an NPC can be a
    ghoul whatever splats the troupe's player characters may be."""
    rules = read_troupe_rules(db, "vampire", troupe_id).rule_set
    categories, traits = dict(rules.categories), dict(rules.traits)
    for splat in sorted(set(db.scalars(select(RuleSet.splat))) - {"vampire"}):
        other = read_troupe_rules(db, splat, troupe_id).rule_set
        categories = {**other.categories, **categories}
        traits = {**other.traits, **traits}
    return replace(rules, categories=categories, traits=traits)


@router.post("/characters/search")
def search_characters(
    troupe_id: uuid.UUID,
    body: FilterGroup,
    db: DbSession,
    user: CurrentUser,
    archived: bool = False,
) -> list[FilterMatch]:
    """The troupe's characters whose sheets match the filter, in the roster's order:
    its archived NPCs among them if `archived` asks for them."""
    staff_troupe(db, user, troupe_id, TroupeAction.VIEW_MEMBER_CHARACTERS)
    characters = [
        db.get_one(Character, e.character_id) for e in roster(troupe_id, db, user, archived)
    ]
    rules = troupe_catalogue(db, troupe_id)
    try:
        found = character_filter.search(db, troupe_id, characters, body.model_dump(), rules)
    except character_filter.FilterError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from None
    return [
        FilterMatch(character_id=f.character_id, values=f.values, equipment=f.equipment)
        for f in found
    ]


@router.get("/print")
def print_characters(
    troupe_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
    characters: Annotated[list[uuid.UUID] | None, Query()] = None,
) -> list[PrintedSheet]:
    """Printed sheets, headed for this troupe: the characters named, in that order, or
    every character in the troupe now, in the roster's order. An archived NPC only when
    named."""
    staff_troupe(db, user, troupe_id, TroupeAction.VIEW_MEMBER_CHARACTERS)
    members = [e.character_id for e in roster(troupe_id, db, user, archived=bool(characters))]
    wanted = characters or members
    if not set(wanted) <= set(members):
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "Not all of those characters are in this troupe."
        )
    return [print_sheet(db, db.get_one(Character, c), troupe_id) for c in wanted]


# What each logged action reads as. `{character}` and `{actor}` are filled in.
MESSAGES: dict[str, str] = {
    "troupe.join": "{character} started visiting the troupe.",
    "troupe.leave": "{character} left the troupe.",
    "troupe.leave.home": "{character} left {troupe} as its home troupe, and has no home troupe"
    " now.",
    "troupe.leave.visit": "{character} stopped visiting {troupe}.",
    "character.deleted": "{actor} deleted {character}.",
    "character.imported": "{actor} imported {character} from a backup file {whence}; parts"
    " left out: {left_out}.",
    "approval.request": "{actor} asked for {character} to be approved.",
    "approval.request.discipline": "{actor} bought {name} {rating} for {character}; pending.",
    "approval.request.review": "{actor} bought {name} {rating} for {character}; for review.",
    "approval.approved.review": "{actor} approved {character}'s {name} {rating}.",
    "approval.declined.review": "{actor} declined {character}'s {name} {rating}; refunded.",
    "approval.withdrawn.review": "{actor} withdrew {character}'s {name} {rating}; refunded.",
    "approval.approved.discipline": "{actor} approved {character}'s {name} {rating}.",
    "approval.declined.discipline": "{actor} declined {character}'s {name} {rating}; refunded.",
    "approval.withdrawn.discipline": "{actor} withdrew {character}'s {name} {rating}; refunded.",
    "approval.request.exception": "{actor} asked for {name} {rating} for {character} by"
    " exception: {reason}",
    "approval.approved.exception": "{actor} approved {character}'s {name} {rating} by exception.",
    "approval.declined.exception": "{actor} declined {character}'s {name} {rating} by exception;"
    " refunded.",
    "approval.withdrawn.exception": "{actor} withdrew {character}'s {name} {rating}; refunded.",
    "approval.request.diablerie": "{actor} says {character} committed diablerie on {committed_on}.",
    "approval.approved.diablerie": "{actor} approved {character}'s diablerie.",
    "approval.declined.diablerie": "{actor} declined {character}'s diablerie.",
    "approval.withdrawn.diablerie": "{actor} withdrew {character}'s diablerie.",
    "approval.request.merit_flaw": "{actor} asked to {change} for {character}; pending.",
    "approval.approved.merit_flaw": "{actor} approved: {change} for {character}.",
    "approval.declined.merit_flaw": "{actor} declined: {change} for {character}; any XP"
    " held refunded.",
    "approval.withdrawn.merit_flaw": "{actor} withdrew: {change} for {character}; any XP"
    " held refunded.",
    "approval.quest.merit_flaw": "{actor} answered the request to {change} for {character}"
    " with the quest {quest}.",
    "approval.request.home_troupe_change": "{actor} asked for {troupe} to be {character}'s home"
    " troupe{and_visiting}.",
    "approval.approved.home_troupe_change": "{actor} accepted {character}; this is its home.",
    "approval.approved": "{actor} approved {character}.",
    "approval.declined": "{actor} declined {character}'s request.",
    "approval.withdrawn": "{actor} withdrew {character}'s request.",
    # From before characters had one home troupe; kept so old log entries read.
    "standing.draft": "{actor} sent {character} back to draft: {reason}",
    "home_troupe.moved_away": "{character} moved its home troupe elsewhere.",
    "xp.award": "{actor} awarded {character} {amount} XP: {reason}",
    "xp.self_entered": "{actor} added {amount} XP to {character} themselves: {reason}",
    "xp.joining": "{actor} settled {character}'s XP on joining: {topped_up} topped up,"
    " {extra} extra, {self_entered_removed} self-entered and {above_ceiling_removed} above"
    " the ceiling taken away.",
    "troupe.starting_xp": "{actor} set the troupe's starting XP to {starting_xp}.",
    "troupe.new_character_incentive": "{actor} {state} the New Character Incentive.",
    "troupe.xp_catch_up": "{actor} set the troupe's catch-up XP: {setting}.",
    "troupe.xp_defaults": "{actor} set the troupe's XP to {session_xp} for a game and"
    " {downtime_xp} for a downtime.",
    "troupe.xp_range_game": "{actor} added a game's {amount} XP to the floor and ceiling.",
    "xp.game_award": "{actor} awarded the game on {game}: {amount} XP to each of the"
    " {characters} characters there who call this troupe home.",
    "xp.game_award_chart": "{actor} awarded the game on {game} by the troupe's chart:"
    " {total} XP in all to the {characters} characters who call this troupe home.",
    "troupe.xp_game_settings": "{actor} set the troupe's game XP: {chart}; adjustments:"
    " {adjustments}; monthly XP {cap}; absentee games {absentee}.",
    "troupe.xp_range_downtime": "{actor} added a downtime's {amount} XP to the ceiling.",
    "troupe.xp_range_set": "{actor} set the XP floor to {floor} and the ceiling to {ceiling}:"
    " {reason}",
    "staff.assigned": "{actor} made {member} {role}.",
    "staff.removed": "{actor} removed {member} from the staff.",
    "troupe.lead_appointed": "{actor} appointed {member} lead storyteller.",
    "troupe.lead_appointed.replacing": "{actor} appointed {member} lead storyteller in place of"
    " {former}, who has left the staff.",
    "troupe.renamed": "{actor} renamed the troupe to {name}.",
    "troupe.abbreviation_set": "{actor} set the troupe's abbreviation to {abbreviation}.",
    "troupe.time_zone_set": "{actor} set the troupe's time zone to {zone}.",
    "troupe.time_zone_cleared": "{actor} cleared the troupe's time zone: it uses the lead"
    " storyteller's, {zone}.",
    "troupe.abbreviation_cleared": "{actor} cleared the troupe's abbreviation: it goes by"
    " {abbreviation} now.",
    "troupe.archived": "{actor} archived the troupe{because}.",
    "troupe.settled.home": "{character} left {troupe} as it was archived, and has no home troupe"
    " now{because}.",
    "troupe.settled.visit": "{character}'s visit to {troupe} ended as it was archived{because}.",
    "troupe.settled_later": "{actor} settled what the archived troupe still held{because}.",
    "troupe.reopened": "{actor} reopened the troupe{because}.",
    "troupe_request.made": "{actor} asked the custodian for a new troupe, {name}.",
    "troupe_request.approved": "{actor} made the troupe {name} that {member} asked for.",
    "troupe_request.declined": "{actor} declined the request for the troupe {name}.",
    "troupe_request.withdrawn": "{actor} withdrew the request for the troupe {name}.",
    "downtime.cycle_ended": "{actor} ended the downtime cycle {name} unanswered, as the troupe"
    " was archived.",
    "troupe.profile_changed": "{actor} changed the troupe's profile.",
    "troupe.setting_text": "{actor} changed the setting's {parts}.",
    "troupe.setting_entry_added": "{actor} added the {kind} {name} to the setting.",
    "troupe.setting_public": "{actor} set the troupe's profile so it {state}.",
    "troupe.setting_entry_changed": "{actor} changed the setting's {kind} {name}.",
    "troupe.setting_entry_removed": "{actor} removed the {kind} {name} from the setting.",
    "troupe.setting_entries_ordered": "{actor} put the setting's {kind} in order: {names}.",
    "troupe.public": "{actor} made the troupe's profile {state}.",
    "troupe.game_added": "{actor} added a game to the troupe's schedule.",
    "troupe.game_removed": "{actor} took a game off the troupe's schedule.",
    "troupe.game_venue": "{actor} set where a game is held: {venue}.",
    "troupe.game_warnings": "{actor} set a game's content warnings: {warnings}.",
    "troupe.portrait_uploaded": "{actor} gave the troupe a portrait.",
    "troupe.portrait_replaced": "{actor} gave the troupe a new portrait.",
    "troupe.portrait_cropped": "{actor} moved the crop of the troupe's portrait.",
    "troupe.portrait_removed": "{actor} removed the troupe's portrait.",
    "troupe.banner_uploaded": "{actor} gave the troupe a banner.",
    "troupe.banner_removed": "{actor} removed the troupe's banner.",
    "troupe.throw_image_uploaded": "{actor} gave the troupe a picture for {throw}.",
    "troupe.throw_image_replaced": "{actor} gave the troupe a new picture for {throw}.",
    "troupe.throw_images_named": "{actor} named the troupe's throw pictures: {name}.",
    "troupe.throw_images_removed": "{actor} removed the troupe's throw pictures.",
    "troupe.story_bible_added": "{actor} added the note {title} to the story bible.",
    "troupe.story_bible_changed": "{actor} changed the story bible's note {title}.",
    "troupe.story_bible_removed": "{actor} removed the note {title} from the story bible.",
    "troupe.story_bible_ordered": "{actor} put the story bible's notes in order: {titles}.",
    "downtime.cycle_created": "{actor} created a downtime cycle.",
    "downtime.cycle_opened": "{actor} opened a downtime cycle ({participants} taking part).",
    "downtime.cycle_closed": "{actor} closed a downtime cycle.",
    "downtime.cycle_completed": "{actor} marked a downtime cycle complete.",
    "downtime.form_changed": "{actor} changed the downtime form ({questions} questions).",
    "downtime.completion_xp_set": "{actor} set the XP for submitting a downtime to {amount}.",
    "downtime.late_accepted": "{actor} accepted {character}'s late downtime.",
    "downtime.submitted": "{character} submitted a downtime.",
    "downtime.aimed": "{character}'s action “{question}” is aimed at {targets}{how}.",
    "downtime.not_against": "{actor} said {character}'s action “{question}” isn't against"
    " those it's aimed at.",
    "downtime.against": "{actor} said {character}'s action “{question}” is against those"
    " it's aimed at.",
    "downtime.paired": "{actor} paired {character}'s {how} with {target}'s action “{question}”.",
    "downtime.unpaired": "{actor} took {character}'s {how} off the action it was paired with.",
    "downtime.named_linked": "{actor} linked “{words}”, whom {character}'s action “{question}”"
    " is aimed at, to {target}.",
    "downtime.named_unlinked": "{actor} took the link off “{words}”, whom {character}'s action"
    " “{question}” is aimed at.",
    "downtime.identity_counted": "{actor} counted {character}'s action “{question}” toward"
    " investigating {target} ({identity}; it counts for {actions}).",
    "downtime.identity_uncounted": "{actor} said {character}'s action “{question}” doesn't count"
    " toward investigating {target} after all.",
    "downtime.identity_tested": "{actor} tested {character}'s investigation of {target}"
    " ({identity}): {result}, after {actions} actions.",
    "downtime.identity_test_undone": "{actor} undid the test of {character}'s investigation of"
    " {target} ({identity}).",
    "project.started": "{actor} started the project {name} for {character}.",
    "project.proposed": "{actor} proposed the project {name} for {character}.",
    "project.confirmed": "{actor} confirmed {character}'s project {name}.",
    "project.dropped": "{actor} stopped {character}'s project {name}.",
    "project.made_quest_request": "{actor} made {character}'s proposed project {name} a quest"
    " request.",
    "project.started_over": "{character}'s project {name} started over: too few actions on it"
    " in {cycle_name}.",
    "project.finished": "{character} finished the project {name}.",
    "project.sheet_changed": "{actor} put {character}'s change to {path} on the sheet.",
    "xp.downtime_completed": "{character} earned {amount} XP for submitting a downtime.",
    "xp.catch_up": "{character} got {amount} catch-up XP with an award: {award}",
    "response.written": "{actor} wrote a downtime response for {character}.",
    "response.assigned": "{actor} assigned {character}'s downtime response.",
    "response.accepted": "{actor} took on {character}'s downtime response.",
    "response.declined": "{actor} handed back {character}'s downtime response.",
    "response.item_added": "{actor} added {what} to {character}'s downtime response, to give"
    " with the results.",
    "response.item_changed": "{actor} changed what {character}'s downtime response gives: {what}.",
    "response.item_removed": "{actor} took {what} off {character}'s downtime response.",
    "response.production_approved": "{actor} approved {character}'s Produce action: {what},"
    " to give with the results.",
    "response.production_refused": "{actor} refused {character}'s Produce action: {what}.",
    "downtime.delivered": "{actor} delivered {count} downtime results.",
    "downtime.exported": "{actor} exported the downtime cycle {name} as {format}{leaving}.",
    "downtime.sent_after_test": "{actor} sent players {count} results tried in test mode.",
    "connector.changed": "{actor} turned the {connector} connector {state}.",
    "connector.discord_connected": "{actor} connected the Discord server {server}.",
    "connector.discord_disconnected": "{actor} disconnected the Discord server {server}.",
    "connector.google_connected": "{actor} connected the Google account {account} for the"
    " troupe's archives, in the Drive folder {folder}.",
    "connector.google_folder": "{actor} started the Drive folder {folder} for the troupe's"
    " archives.",
    "connector.google_disconnected": "{actor} disconnected the Google account {account}.",
    "connector.discord_permissions": "{actor} updated the Horatio bot's permissions on the"
    " Discord server {server}.",
    "connector.discord_server_added": "{actor} added the Discord server {server} as one of the"
    " troupe's overflow servers.",
    "connector.discord_server_removed": "{actor} removed the Discord server {server} from the"
    " troupe's overflow servers.",
    "connector.discord_servers_ordered": "{actor} put the troupe's overflow Discord servers in"
    " this order: {servers}.",
    "connector.discord_managed": "{actor} turned Horatio making the troupe's Discord character"
    " channels {state}.",
    "connector.discord_staff_roles": "{actor} chose the Discord roles let into every character"
    " channel Horatio makes: {roles}.",
    "connector.discord_channel_made": "{actor} had Horatio make {character}'s Discord channel"
    " #{channel}.",
    "connector.discord_channels_queued": "{actor} asked Horatio to make Discord channels for"
    " {count} characters.",
    "connector.discord_invited": "{actor} had Horatio invite {character}'s player to the troupe's"
    " Discord server.",
    "connector.discord_invited_to": "{actor} had Horatio invite {character}'s player to the"
    " troupe's Discord server {server}.",
    "connector.discord_match_confirmed": "{actor} confirmed that the Discord user @{username} is"
    " {character}'s player.",
    "connector.discord_match_rejected": "{actor} said the Discord user @{username} isn't"
    " {character}'s player.",
    "connector.discord_channel_kept": "Horatio kept {character}'s Discord channel in step: it"
    " {changes}.",
    "connector.discord_channels_checked": "{actor} asked Horatio to check the troupe's Discord"
    " character channels.",
    "connector.discord_channel_fixed": "{actor} asked Horatio to fix {character}'s Discord"
    " channel, and it {what}.",
    "connector.discord_emoji": "{actor} turned Horatio adding the clan and discipline symbols to"
    " the troupe's Discord server as emoji {state} ({style}).",
    "connector.discord_emoji_queued": "{actor} asked Horatio to add {adding} emoji to the troupe's"
    " Discord server and remove {removing}.",
    "connector.discord_emoji_added": "{actor} had Horatio add {names} to the troupe's Discord"
    " server.",
    "connector.discord_emoji_removed": "{actor} had Horatio remove {names} from the troupe's"
    " Discord server.",
    # Private conversations between characters on Discord (#1465).
    "conversation.asked": "{actor} asked for a private Discord conversation between {names},"
    " {how}.",
    "conversation.reopened": "{actor} asked again for the private Discord conversation between"
    " {names}, which reopens it.",
    "conversation.approved": "{actor} approved the private Discord conversation between {names}.",
    "conversation.refused": "{actor} refused the private Discord conversation between"
    " {names}{because}.",
    "conversation.made": "Horatio made the private Discord conversation {conversation} on"
    " {server}.",
    "conversation.kept": "Horatio kept the private Discord conversation {conversation} in step:"
    " it {changes}.",
    "conversation.character_added": "{actor} added {character} to the private Discord"
    " conversation {conversation}.",
    "conversation.character_taken_out": "{actor} took {character} out of the private Discord"
    " conversation {conversation}.",
    "conversation.renamed": "{actor} renamed the private Discord conversation {was} to {name}.",
    "conversation.closing": "The private Discord conversation {conversation} is to close: {why}.",
    "conversation.closed": "The private Discord conversation {conversation} closed.",
    "conversation.fixed": "{actor} asked Horatio to fix the private Discord conversation"
    " {conversation}, and it {what}.",
    "conversation.settings": "{actor} set the troupe's private Discord conversations to {mode},"
    " with at most {most_characters} characters in one and {most_open} open for each"
    " character{holding}{closing_idle}{cooling}.",
    # A character's own limits over the troupe's (#1509): in the troupe's log alone.
    "conversation.character_limit": "{actor} set {who}'s limit of {limit} to {value},"
    " where the troupe's is {troupe_value}.",
    "conversation.limit_cleared": "{actor} set {who}'s limit of {limit} back to the"
    " troupe's ({troupe_value}).",
    "conversation.stays_open_idle": "The private Discord conversation {conversation} stays"
    " open: someone wrote in it after Horatio said it was idle.",
    "conversation.kept_open": "{actor} kept the private Discord conversation {conversation} open.",
    # Conversations held in Horatio (#1510).
    "conversation.place": "{actor} had the troupe's private conversations held {place} from"
    " now on; {still} still open stay where they are.",
    "conversation.message_hidden": "{actor} hid {writer}'s message in the private"
    " conversation {conversation}.",
    "conversation.message_shown": "{actor} showed {writer}'s message in the private"
    " conversation {conversation} again.",
    # A member ending one, with a summary (#1507).
    "conversation.ended": "{actor} ended the private conversation {conversation}, as"
    " {characters}: “{summary}”",
    # Asking a busy character, and holding a conversation (#1508).
    "conversation.waiting": "{actor} asked for a private conversation between {names}, as"
    " {character}: it waits for {busy}, who {busy_are} busy, to join it.",
    "conversation.joined": "{actor} joined the request for the private conversation"
    " {conversation} as {character}{held}.",
    "conversation.kept_waiting": "{actor} kept {asker}'s request for the private conversation"
    " {conversation} waiting, as {character}.",
    "conversation.turned_away": "{actor} turned away {asker}'s request for the private"
    " conversation {conversation}, as {character}.",
    "conversation.withdrawn": "{actor} withdrew the request for the private conversation"
    " {conversation}.",
    "conversation.word_left": "{actor} left word with the request for the private conversation"
    " {conversation}, which was turned away.",
    "conversation.lapsed": "The request for the private conversation {conversation} lapsed:"
    " {busy} didn't join in time.",
    "conversation.held": "{actor} put the private conversation {conversation} on hold, as"
    " {character}.",
    "conversation.unheld": "{actor} took the private conversation {conversation} off hold.",
    "conversation.histories_exported": "{actor} downloaded the histories of the troupe's"
    " {count} closed private Discord conversations, {how}.",
    "troupe.contact_stopped": "{actor} stopped {player} asking for private Discord conversations"
    " and sending letters{because}.",
    "troupe.contact_allowed": "{actor} let {player} ask for private Discord conversations and"
    " send letters again.",
    # Letters between characters (#1473).
    "letter.settings": "{actor} set the troupe's letters to {mode}, with {allowance}, delivered"
    " {delivery}, to at most {most_recipients} characters each. In-world touches:"
    " {touches}.{may_burn} Awarded from a downtime: {awards}.{packages_words}",
    "letter.sent_on_behalf": "{actor} sent {letter} on the character's behalf.",
    "letter.approved": "{actor} approved {letter}.",
    "letter.refused": "{actor} refused {letter}{because}.",
    "letter.held": "{actor} held {letter}{because}.",
    "letter.released": "{actor} released {letter}.",
    "letter.stopped": "{actor} stopped {letter}, returning it to its sender{because}.",
    "letter.delivered_by_hand": "{actor} delivered {letter}.",
    "letter.delivered_now": "{actor} delivered the {count} letters waiting to go out.",
    "letter.extra": "{actor} gave {character} {count} extra letters{because}.",
    "letter.signet": "{actor} changed {character_name}'s signet to {initial}, {style}, in {wax}"
    " wax.",
    # Letters' in-world touches (#1474).
    "letter.seal_broken": "{actor} broke the seal of {letter}{because}.",
    "letter.waylaid": "{actor} waylaid the courier of {letter}: {fate}.",
    # Hidden letters (#1494).
    "letter.hidden_changed": "{actor} set {letter}, hidden, to go {trigger}.",
    "letter.hidden_ended": "{actor} ended {letter}, hidden: it will never be delivered{because}.",
    # Secret writing (#1496).
    "letter.secret_read": "{actor} let {reader} read the secret writing in {letter}, {how}.",
    "letter.secret_unread": "{actor} took back {reader}'s reading of the secret writing in"
    " {letter}.",
    # Burning letters (#1498).
    "letter.burned": "{actor} burned {letter}, as {character}.",
    # Packages (#1497).
    "letter.package_accepted": "{actor} accepted the package {letter}, enclosing {enclosed}.",
    "letter.package_refused": "{actor} refused the package “{subject}”, enclosing {enclosed},"
    " from {character}.",
    "conversation.requests_stopped": "{actor} stopped {player} asking for private Discord"
    " conversations{because}.",
    "conversation.requests_allowed": "{actor} let {player} ask for private Discord conversations"
    " again.",
    "conversation.character_left": "{character} left the private Discord conversation"
    " {conversation}: they {why}.",
    "conversation.stays_open": "The private Discord conversation {conversation} stays open:"
    " {character} is back.",
    "conversation.kept_going": "{actor} chose to keep the private Discord conversation"
    " {conversation} going, after {name} left.",
    "conversation.archive_chosen": "{actor} chose to archive the private Discord conversation"
    " {conversation}, after {name} left.",
    "conversation.archive_undone": "{actor} undid archiving the private Discord conversation"
    " {conversation}.",
    "delivery.retried": "{actor} retried {character}'s {channel} delivery.",
    "delivery.marked_sent": "{actor} marked {character}'s {channel} delivery as sent by hand.",
    "delivery.cancelled": "{character}'s {what} was cancelled, not sent to its own Discord"
    " channel: its player turned the channel off.",
    "post.published": "{actor} published {what} “{title}”.",
    "post.scheduled": "{actor} scheduled {what} “{title}”.",
    "post.unscheduled": "{actor} cancelled {what} “{title}”, which was scheduled.",
    "post.missed": "{actor} reopened the troupe after {what} “{title}” was due: it went back"
    " to the drafts unsent.",
    "post.edited": "{actor} edited {what} “{title}”, which is published.",
    "post.unpublished": "{actor} unpublished {what} “{title}”.",
    "post.declined": "{actor} declined {what} “{title}”, which a narrator proposed.",
    "post.pinned": "{actor} pinned {what} “{title}” to the front page.",
    "post.unpinned": "{actor} unpinned {what} “{title}”.",
    "post.important": "{actor} sent {what} “{title}” as important, emailing everyone in the"
    " troupe.",
    "post.delivery_retried": "{actor} retried sending {what} “{title}” to Discord.",
    "post.delivery_marked_sent": "{actor} marked {what} “{title}” as sent to Discord by hand.",
    "post.placed": "{actor} put {what} “{title}” on the map.",
    "post.place_changed": "{actor} changed how {what} “{title}” is on the map.",
    "post.place_removed": "{actor} took {what} “{title}” off the map.",
    "post.channel_chosen": "{actor} changed the troupe's Discord {what} ({state}).",
    "blog.created": "{actor} started writing {what} “{title}”.",
    "blog.submitted": "{actor} sent {what} “{title}” to the custodian to publish.",
    "blog.withdrawn": "{actor} withdrew {what} “{title}” from the custodian's queue.",
    "blog.changes_discarded": "{actor} threw away their changes to the blog article “{title}”,"
    " which stays as it was published.",
    "blog.deleted": "{actor} deleted {what} “{title}”, never published.",
    "blog.published": "{actor} published {what} “{title}”.",
    "blog.returned": "{actor} returned {what} “{title}” to its author: {note}",
    "blog.unpublished": "{actor} unpublished {what} “{title}”: {reason}",
    "blog.featured": "{actor} featured {what} “{title}”.",
    "blog.unfeatured": "{actor} stopped featuring {what} “{title}”.",
    "blog.tagged": "{actor} tagged {what} “{title}”: {tags}.",
    "blog.slug_changed": "{actor} changed the address of {what} “{title}” from {was} to {slug}.",
    "blog.tag_added": "{actor} added the blog tag {name}.",
    "blog.tag_renamed": "{actor} renamed the blog tag {was} to {name}.",
    "blog.tag_retired": "{actor} retired the blog tag {name}. It stays on the articles that"
    " have it.",
    "blog.tag_restored": "{actor} brought back the blog tag {name}.",
    "blog.tag_merged": "{actor} merged the blog tag {name} into {into}, on {articles}.{leads_on}",
    "blog.tags_reordered": "{actor} put the blog's tags in a new order: {names}.",
    "agency.created": "{actor} made the news agency {name}.",
    "agency.changed": "{actor} changed the news agency {name}.",
    "agency.retired": "{actor} retired the news agency {name}.",
    "agency.restored": "{actor} brought back the news agency {name}.",
    "agency.masthead_changed": "{actor} changed the masthead of the news agency {name}.",
    "agency.portrait_changed": "{actor} changed the portrait of the news agency {name}.",
    "agency.portrait_removed": "{actor} removed the portrait of the news agency {name}.",
    "downtime.participant_added": "{actor} added {character} to a downtime cycle.",
    "downtime.participant_removed": "{actor} removed {character} from a downtime cycle.",
    "downtime.reminded": "{actor} reminded the players of {characters} downtimes not yet"
    " submitted.",
    "downtime.allowance_adjusted": "{actor} adjusted {character}'s actions: {reason}",
    "downtime.effect_applied": "{actor} applied {what} to {character}.",
    "downtime.effect_removed": "{actor} took {what} off {character}.",
    "background.lowered": "{actor} lowered {character}'s {what}.",
    "background.given_back": "{actor} gave {character}'s {what} back.",
    "downtime.feeding_difficulty_set": "{actor} set {clan} feeding to {amount} this cycle:"
    " {reason}",
    "downtime.feeding_adjusted": "{actor} adjusted {character}'s feeding by {delta}: {reason}",
    "downtime.feeding_answered": "{actor} answered {character}'s feeding: {result}.",
    "downtime.upkeep_waived": "{actor} waived {character}'s {flaw} upkeep this cycle.",
    "downtime.upkeep_unwaived": "{actor} took back the waiver of {character}'s {flaw} upkeep.",
    "downtime.upkeep_unpaid": "{character} left {flaw}'s upkeep unpaid: {follows}.",
    "house.quests": "{actor} turned quests {state} ({per_cycle} requests a cycle).",
    "house.backstories": "{actor} set backstories to {mode}, an approved one {required}.",
    "house.backstory_set": "{actor} {change} the backstory questions {name}.",
    "house.backstory_question": "{actor} {change} the backstory question “{question}”.",
    "house.backstory_template": "{actor} added the starting template's backstory questions.",
    "backstory.changed.saved": "{actor} changed {character}'s backstory.",
    "backstory.changed.built": "{actor} built {character}'s backstory from the troupe's questions.",
    "backstory.changed.imported": "{actor}, the custodian, imported {character}'s backstory.",
    "backstory.returned": "{actor} sent {character}'s backstory back with feedback.",
    "backstory.resubmitted": "{actor} resubmitted {character}'s backstory.",
    "backstory.approved": "{actor} approved {character}'s backstory.",
    "quest.requested": "{actor} asked for a quest for {character}.",
    "quest.request_withdrawn": "{actor} withdrew {character}'s quest request.",
    "quest.request_answered": "{actor} answered {character}'s quest request: {outcome}.",
    "quest.built": "{actor} built the quest {quest}.",
    "quest.sent": "{actor} sent the requirements of the quest {quest}.",
    "quest.result": "{actor} sent scenario {scenario} of the quest {quest}: {result}.",
    "quest.result_recorded": "{actor} recorded scenario {scenario} of the quest {quest} in"
    " {cycle}: {result}.",
    "quest.result_delivered": "{actor} sent scenario {scenario} of the quest {quest} with"
    " {cycle}'s delivery.",
    "quest.run": "{actor} ran scenario {scenario} of the quest {quest}{on_attempt}: {result}.",
    "quest.closed": "{actor} closed the quest {quest}: {note}",
    "quest.joined": "{character} joined the quest {quest}.",
    "npc.created": "{actor} made an NPC, {character}.",
    "npc.made_sheeted": "{actor} made the Stock NPC {character} a full sheet (a {npc_kind}"
    " rated {rating}; specializations: {specializations}; left off the sheet: {left_out})."
    " Its notes: {notes}",
    "npc.deleted": "{actor} deleted the NPC {character}.",
    "npc.archived": "{actor} archived the NPC {character}.",
    "npc.unarchived": "{actor} unarchived the NPC {character}.",
    "npc.ic_posted": "{actor} posted in IC chat as {character}: “{text}”",
    "npc.ic_edited": "{actor} edited a message {character} posted in IC chat: “{text}”",
    "npc.ic_deleted": "{actor} deleted a message {character} posted in IC chat: “{text}”",
    "npc.imported": "{actor} imported the NPC {character} from Yorick (its id there: {legacy_id};"
    " label: {label}; printed lines left to staff: {unmatched}).",
    "npc.reimported": "{actor} imported the NPC {character} from Yorick again (its id there:"
    " {legacy_id}; label: {label}; printed lines left to staff: {unmatched}).",
    "npc.imported_over": "{actor} imported {character} from Yorick over the NPC already under"
    " its name (its id there: {legacy_id}; label: {label}; printed lines left to staff:"
    " {unmatched}).",
    "npc.yorick_xp": "From Yorick's XP history, {when}: {text}.",
    "npc.yorick_change": "From Yorick's change log, {when}: {text}.",
    "npc.imported_from_backup": "{actor} imported {character} as an NPC from a backup file"
    " {whence}; parts left out: {left_out}; XP unspent in the file: {unspent}.",
    "npc.replaced_from_backup": "{actor} replaced the NPC {character}'s sheet from a backup"
    " file {whence}; parts left out: {left_out}; XP unspent in the file: {unspent}.",
    "npc.copied_from_character": "{actor} made the NPC {character}, a copy of @{from_handle}'s"
    " retired character {original} as it stood; parts left out: {left_out}.",
    "character.copied_as_npc": "{actor} made the NPC {npc} from a copy of {character}, which"
    " stays as it was.",
    "npc.copied_from_character.carrying": "{actor} made the NPC {character}, a copy of"
    " @{from_handle}'s retired character {original} as it stood, which took its {carried};"
    " parts left out: {left_out}.",
    "character.copied_as_npc.carrying": "{actor} made the NPC {npc} from a copy of {character},"
    " which took its {carried}.",
    "npc.stock_changed": "{actor} changed the Stock NPC {character}.",
    "npc.numbers_changed": "{actor} set the NPC {character}'s own numbers: {what}.",
    "npc.stock_item_member": "{actor} set who carries {item} in the Stock NPC group"
    " {character}: {member}.",
    "npc.pick_placed": "{actor} placed a creation pick of {pick} on {name} for the NPC"
    " {character}.",
    "npc.pick_taken_off": "{actor} took the creation pick off {name} for the NPC {character}.",
    "npc.place_placed": "{actor} placed {merit}'s free dots on {name} for the NPC {character}.",
    "npc.place_taken_off": "{actor} took a merit's free dots off {name} for the NPC {character}.",
    "npc.picks_refitted": "{actor} fitted the NPC {character}'s creation picks again.",
    "npc.troupe_picks_fitted": "{actor} fitted the creation picks of the troupe's NPCs built"
    " without the wizard: {changed} of {count} changed.",
    "npc.given": "{actor} gave the NPC {character} to @{to_handle}, at home here and accepted,"
    " with {xp} XP for its sheet{carried}.",
    "npc.claimed": "{actor} claimed the NPC {character} with a claim link, at home here and"
    " accepted, with {xp} XP for its sheet{carried}.",
    # One that was a player's character before (horatio.npc_moves).
    "npc.given.own_xp": "{actor} gave the NPC {character} to @{to_handle}, at home here and"
    " accepted, going on from its own XP history{carried}.",
    "npc.claimed.own_xp": "{actor} claimed the NPC {character} with a claim link, at home here"
    " and accepted, going on from its own XP history{carried}.",
    "npc.claim_link_made": "{actor} made a claim link for the NPC {character}.",
    "npc.claim_link_remade": "{actor} made a new claim link for the NPC {character}, replacing"
    " the old one.",
    "npc.claim_link_cancelled": "{actor} cancelled the claim link for the NPC {character}.",
    # NPCs assigned to narrators and players to view and play (horatio.npc_assignments).
    "npc.assigned": "{actor} assigned the NPC {character} to @{handle}, to view and play.",
    "npc.assigned.narrator": "{actor} assigned the NPC {character} to the narrator @{handle},"
    " to view and play.",
    "npc.assigned.player": "{actor} assigned the NPC {character} to the player @{handle}, to"
    " view and play.",
    "npc.unassigned": "The NPC {character} is no longer assigned to @{handle}.",
    "npc.unassigned.taken_back": "{actor} took back the NPC {character} from @{handle}.",
    "npc.unassigned.role": "The NPC {character} is no longer assigned to @{handle}, who is no"
    " longer a narrator here.",
    "npc.unassigned.member": "The NPC {character} is no longer assigned to @{handle}, who is no"
    " longer a member of the troupe.",
    "npc.unassigned.suspended": "The NPC {character} is no longer assigned to @{handle}, whose"
    " account is suspended.",
    "npc.unassigned.merged": "The NPC {character} is no longer assigned to @{handle}, whose"
    " account was merged into another.",
    "npc.unassigned.retired": "The NPC {character} is no longer assigned to @{handle}, as it was"
    " retired.",
    "npc.unassigned.deleted": "The NPC {character} is no longer assigned to @{handle}, as it was"
    " deleted.",
    "npc.unassigned.given": "The NPC {character} is no longer assigned to @{handle}, as it was"
    " given to a player.",
    "npc.unassigned.archived": "The NPC {character} is no longer assigned to @{handle}, as the"
    " troupe was archived.",
    "title.given": "{actor} gave {character} the title {title}.",
    "title.taken": "{actor} took the title {title} from {character}.",
    "title.chosen": "{actor} chose the title {title} for {character} ({what}).",
    "title.made_active": "{actor} made {title} {character}'s active title ({what}).",
    "title.given_up": "{actor} gave up {character}'s title {title} ({what}).",
    "title.given_up.retiring": "{character} gave up {titles} on retiring.",
    "title.given_up.retired": "{character}, retired, gave up {titles}: a retired character"
    " holds no titles.",
    "title.added": "{actor} added the title {title} to the troupe.",
    "title.changed": "{actor} changed the title {title}: now {what}.",
    "title.removed_from_troupe": "{actor} removed the title {title} from the troupe.",
    "title.one_holder": "{actor} switched One holder at a time {what} for the title {title}.",
    "title.court_order": "{actor} set the court order of the troupe's own titles: {order}.",
    "title.dated": "{actor} set the in-game dates of {character}'s {title}: {what}.",
    "troupe.seats": "{actor} gave seats at court to {clans}.",
    "character.represented_by": "{actor} set who represents {character} at court: {by}.",
    "status.added": "{actor} gave {character} the {type} status {status}, from {patron}"
    "{at_game}{because}.",
    "status.removed": "{actor} removed {character}'s {status} (from {patron}){because}.",
    "status.spent": "{actor} spent {character}'s {status} (from {patron}){because}.",
    "status.given_back": "{actor} undid spending {character}'s {status} (from {patron}): it is"
    " back.",
    "status.suppressed": "{actor} suppressed {character}'s fleeting status {why}{because}.",
    "status.suppression_lifted": "{actor} gave {character} back its fleeting status, suppressed"
    " {why}{because}.",
    "status.suppression_ended": "{character}'s fleeting status, suppressed {why}, is back.",
    "status.given_up": "{actor} gave up {character}'s {status} (from {patron}) unspent, to take"
    " {instead}.",
    "status.expired": "{character}'s {status} (from {patron}) ended.",
    "condition.added": "{actor} put the condition {condition} on {character}, lasting {lasts}.",
    "condition.added_hidden": "{actor} put the hidden condition {condition} on {character},"
    " lasting {lasts}.",
    "condition.ended": "{character}'s condition {condition} ended: {how}.",
    "condition.ended_hidden": "{character}'s hidden condition {condition} ended: {how}.",
    "status.lost": "{actor} gave {character} {by}, so it lost its fleeting status for good:"
    " {statuses}.",
    "status.cleared": "{actor} made {character} {sect}, so it lost the status it held: {statuses}.",
    "status.resolved": "{actor} took {status} off {character}: nothing gives it now{because}.",
    "status.ban_marked": "{actor} marked the status ban “{ban}” for {character}: {mark}{because}.",
    "status.sect_dates": "{actor} recorded {character}'s sect dates: {dates}{because}.",
    "troupe.status_by": "{actor} set Status on sheets: {setting}.",
    "troupe.titles_by": "{actor} set Titles on sheets: {setting}.",
    "troupe.status_at_checkin": "{actor} set the night's status source: {setting}.",
    "troupe.badges": "{actor} set what badges print: {titles}, {status}.",
    "troupe.badge_pronouns": "{actor} set badges to print {pronouns}.",
    "troupe.whos_who": "{actor} set the Who's Who to show {status}.",
    "troupe.sire_lines": "{actor} set the troupe's sire lines to show {shown}.",
    "troupe.court_history": "{actor} set the court over time to show to {who}.",
    "troupe.chronicle": "{actor} set the chronicle to show to {who}.",
    "troupe.map_news": "{actor} set the troupe's news stories on its maps: {setting}.",
    "troupe.map_past": "{actor} set looking back through the troupe's maps to be for {who}.",
    "troupe.play_tabs": "{actor} set the Play View's tabs for players: {tabs}.",
    "troupe.getting_ready": "{actor} {what} Getting your troupe ready on the Overview.",
    "npc.whos_who": "{actor} {listed} {character} on the Who's Who.",
    "scene.created": "{actor} made the scene {name}.",
    "scene.renamed": "{actor} renamed the scene {old} to {name}.",
    "scene.removed": "{actor} removed the scene {name}.",
    "npc.quick_made": "{actor} made the Quick NPC {character} in the scene {scene}.",
    "npc.kept": "{actor} kept the Quick NPC {character} as one of the troupe's NPCs.",
    "npc.stat_block_changed": "{actor} changed a line of {character}'s stat block.",
    "npc.stat_block_pasted": "{actor} set lines of {character}'s stat block from a pasted one.",
    "npc.stat_block_put_back": "{actor} put a line of {character}'s stat block back.",
    "scene.tagged": "{actor} tagged the scene {name}: {tags}.",
    "scene.cleared": "{actor} removed the scenes not used since {since}: {count}.",
    "troupe.sects_limited": "{actor} set which sects may join: {sects}.",
    "troupe.splats_limited": "{actor} set which splats may join: {splats}.",
    "house.settings_imported": "{actor} imported settings from {source}: {what}.",
    "house.check": "{actor} set the rule {check} to {strength}.",
    "house.check_added": "{actor} added a house check: {text} ({breaking})",
    "house.check_changed": "{actor} changed a house check: {text} ({breaking})",
    "house.check_removed": "{actor} removed a house check: {text}",
    "house.teacher_added": "{actor} added a teacher rule: {text}",
    "house.teacher_changed": "{actor} changed a teacher rule: {text}",
    "house.teacher_removed": "{actor} removed a teacher rule: {text}",
    "house.discipline_teachers": "{actor} set teachers for out-of-clan disciplines: {setting}.",
    "house.keyword_added": "{actor} added the downtime keyword {keyword}.",
    "house.keyword_changed": "{actor} changed the downtime keyword {keyword}.",
    "house.keyword_retired": "{actor} retired the downtime keyword {keyword}.",
    "house.keyword_restored": "{actor} brought back the downtime keyword {keyword}.",
    "house.keywords_reordered": "{actor} reordered the downtime keywords.",
    "house.keywords_reset": "{actor} put the downtime keywords back to Horatio's.",
    "sheet.teacher": "{actor} named {teacher} to teach {character} {name} {rating}.",
    "sheet.teacher_confirmed": "{actor} agreed for {character} to spend Willpower: {what}.",
    "sheet.teacher_refused": "{actor} said no for {character}: {what}.",
    "sheet.teaching_recorded": (
        "{actor} recorded {character} {what}, spending {willpower} Willpower."
    ),
    "sheet.teaching_ended": "{actor} gave {character} {willpower} Willpower back early: {what}.",
    "house.cost_added": "{actor} priced {what} at {price}.",
    "house.cost_changed": "{actor} changed the price of {what} to {price}.",
    "house.creation_set": "{actor} set the troupe's starting {category}: {text}.",
    "house.creation_reset": "{actor} put the starting {category} back to the rule set's: {text}.",
    "house.allowance_added": "{actor} set the troupe's downtime actions for {who}: {amount}.",
    "house.allowance_changed": "{actor} set the troupe's downtime actions for {who}: {amount}.",
    "house.allowance_removed": "{actor} removed the troupe's actions for {who} ({amount}).",
    "house.cost_removed": "{actor} removed the troupe's price for {what} ({price}).",
    "house.trait_added": "{actor} made a {what}, {name} ({points} points, {availability}).",
    "house.trait_changed": "{actor} changed the {what} {name} ({fields}) for the {holders}"
    " characters holding it.",
    "house.trait_archived": "{actor} archived the {what} {name}; those who hold it keep it.",
    "house.trait_restored": "{actor} brought back the {what} {name}.",
    "house.trait_deleted": "{actor} deleted the {what} {name}.",
    "house.trait_applied": "{actor} gave {character} the {what} {name} ({how}): {reason}",
    "house.trait_removed": "{actor} took the {what} {name} off {character}: {reason}",
    "house.trait_banned": "{actor} banned {what} in the troupe (reason: {reason}).",
    "house.trait_unbanned": "{actor} lifted the troupe's ban on {what}.",
    "house.trait_worded": "{actor} set the troupe's wording for {what}, {how}.",
    "house.trait_wording_removed": "{actor} removed the troupe's wording for {what}.",
    "house.trait_recategorised": "{actor} made {what} {kind} in the troupe (by the book: {book}).",
    "house.trait_category_restored": "{actor} put {what} back in its book category, {book}.",
    "troupe.specializations": "{actor} set the troupe's {kind}: {count} options.",
    "sheet.primary_path": "{actor} named {path} {character}'s primary path of {discipline}.",
    "sheet.detail": "{actor} set {character}'s {name} detail to {detail}.",
    "sheet.weakness_detail": "{actor} named {character}'s {what} for the {weakness}: {detail}.",
    "sheet.choose": "{actor} chose {name} as {character}'s {category}.",
    "sheet.free_choices": "{actor} chose {picks} free traits for {name} on {character}.",
    "sheet.change": "{actor} changed {character}'s {category}: {from_name} → {name} ({cost} XP).",
    "sheet.diablerie": "{actor} recorded {character}'s diablerie of {committed_on}: Generation"
    " background {generation}, techniques lost: {techniques}, Humanity lowered {humanity},"
    " Beast traits {beast}, flaw: {flaw}.",
    "house.golconda": "{actor} set the house option: Golconda Seekers {setting}.",
    "house.rare_disciplines": "{actor} set the house option: rare disciplines take {setting}.",
    "house.npc_specializations": "{actor} set the house option: NPCs choose specialisations"
    " {setting}.",
    "house.stock_npcs": "{actor} set the Stock NPC options: Epic Stock NPCs {epic}; kinds"
    " played by Volume 2: {vol2}.",
    "house.languages": "{actor} set how many languages Linguistics gives: {setting}.",
    "house.clan_names": "{actor} chose to call the Assamites {name}.",
    "house.feeding": "{actor} set feeding to {feeding}, with optional rules: {rules}.",
    "house.retainer_rules": "{actor} set the house rules for Retainers: upkeep {upkeep};"
    " growth {growth}.",
    "house.territory_saved": "{actor} added the feeding territory {name} ({size}): {holders}.",
    "house.territory_changed": "{actor} changed the feeding territory {name} ({size}): {holders}.",
    "house.territory_archived": "{actor} took the feeding territory {name} off the list.",
    "house.territory_restored": "{actor} put the feeding territory {name} back on the list.",
    "house.territory_past_changed": "{actor} changed who has held the feeding territory {name}:"
    " {change}.",
    "downtime.rack_dealt": "{actor} laid out {count} cards on the Rack ({all} in all).",
    "downtime.feeding_numbers": "{actor} set {character}'s feeding restriction: {rule}.",
    "house.diablerie_flaws": "{actor} set what diablerie does to Lesser Generation and Thin"
    " Blooded: it {setting}.",
    "house.clan_rarity": "{actor} set how rare clans are here: {rarities}.",
    "house.default_bloodlines": "{actor} set the clans' default bloodlines here: {defaults}.",
    "house.clan_weaknesses": "{actor} set the clan weaknesses played here: {setting}.",
    "house.status_ban_clans": "{actor} set the clans of the {sect} status ban “{ban}”: {clans}.",
    "house.written_rule_added": "{actor} added the written rule {title} ({section}).",
    "house.written_rule_changed": "{actor} changed the written rule {title}.",
    "house.written_rule_moved": "{actor} moved the written rule {title} {direction}.",
    "house.written_rule_deleted": "{actor} deleted the written rule {title}.",
    "house.written_rules_public": "{actor} set the troupe's profile so it {state}.",
    "house.free_changes": "{actor} set free changes for new characters: {setting}; never"
    " refunded: {excluded}.",
    "sheet.free_change": "{actor} made a free change to {character}: {name} {from_rating} →"
    " {to_rating}, {refund} XP back.",
    "character.free_changes_ended": "{character}'s free changes as a new character ended: {why}.",
    "sheet.give": "{actor} gave {character} {name} {rating} by exception ({cost} XP): {reason}",
    "sheet.power_choices": "{actor} changed {character}'s choices for {power}.",
    "creation.pick": "{actor} picked {name} {rating} for {character}.",
    "creation.unpick": "{actor} took back {character}'s creation pick of {name}.",
    "creation.set_category": "{actor} set {character}'s starting {category}: {picks}.",
    "creation.complete": "{actor} finished creating {character}.",
    "creation.haven": "{actor} named {character}'s Haven, for the troupe that accepts them.",
    "account.reset_link": "{actor} made a password reset link for {member}.",
    "account.reset_sent": "{actor} emailed {member} their reset link.",
    "account.reset_sent.self": "Horatio emailed {member} the reset link they asked for.",
    "account.reset_email_failed": "Horatio could not email {member} a reset link: {error}",
    "account.reset_requested": "{actor} asked for a password reset link.",
    "account.reset_requested.unknown": "Someone asked for a reset link for {email}; "
    "no account uses it.",
    "account.reset_cancelled": "{actor} cancelled {member}'s reset link.",
    "account.password_reset": "{actor} set a new password with a reset link.",
    "account.password_changed": "{actor} changed their password.",
    "account.password_change_throttled": "{actor} was turned away from changing their"
    " password: too many tries at the account.",
    "account.password_change_throttled_again": "{actor} was turned away again from changing"
    " their password: too many tries at the account.",
    "account.password_change_throttled.two_step": "{actor} was turned away from giving their"
    " password for two-step sign-in: too many tries at the account.",
    "account.password_change_throttled_again.two_step": "{actor} was turned away again from"
    " giving their password for two-step sign-in: too many tries at the account.",
    "account.password_change_throttled.discord_confirm": "{actor} was turned away from"
    " confirming it's them with Discord: too many tries at the account.",
    "account.password_change_throttled_again.discord_confirm": "{actor} was turned away again"
    " from confirming it's them with Discord: too many tries at the account.",
    "account.signed_up": "{actor} signed up.",
    "account.signed_up.discord": "{actor} signed up with Discord.",
    "account.signed_in": "{actor} signed in.",
    "account.signed_in.app": "{actor} signed in, with their authenticator app.",
    "account.signed_in.recovery_code": "{actor} signed in, with a recovery code.",
    "account.signed_in.passkey": "{actor} signed in, with a passkey.",
    "account.signed_in.passkey_alone": "{actor} signed in with a passkey alone, no password.",
    "account.signed_in.discord": "{actor} signed in with Discord.",
    "account.second_step_asked": "{actor} gave their password, and was asked for their"
    " second step.",
    "account.second_step_asked.discord": "{actor} signed in with Discord, and was asked"
    " for their second step.",
    "account.second_step_failed": "Someone signing in as {member} gave a wrong second step.",
    "account.second_step_failed.app": "Someone signing in as {member} gave a wrong code"
    " from an authenticator app.",
    "account.second_step_failed.recovery_code": "Someone signing in as {member} gave a"
    " recovery code that was wrong or used.",
    "account.second_step_failed.passkey": "Someone signing in as {member} gave a passkey"
    " that isn't theirs.",
    "account.second_step_throttled": "Someone signing in as {member} was turned away:"
    " {too_many_codes}.",
    "account.second_step_throttled_again": "Someone signing in as {member} was turned"
    " away again: {too_many_codes}.",
    "account.two_step_added.app": "{actor} set up an authenticator app for two-step sign-in.",
    "account.two_step_added.passkey": "{actor} added a passkey, {name}, for two-step sign-in.",
    "account.two_step_removed.app": "{actor} turned off their authenticator app.",
    "account.two_step_removed.passkey": "{actor} removed their passkey {name}.",
    "account.two_step_replaced.passkey": "{actor} replaced their passkey {name} with a new one"
    " that signs in alone, with no password.",
    "account.recovery_codes_made": "{actor} made new recovery codes.",
    "account.recovery_code_used": "{actor} signed in with a recovery code: {left} left.",
    "troupe.staff_two_step": "{actor} set two-step sign-in for the troupe's staff: {setting}.",
    "account.two_step_reset": "{actor} reset {member}'s two-step sign-in{because}.",
    "account.two_step_reset.server": "{member}'s two-step sign-in was reset on the server.",
    "account.two_step_email_failed.reset": "Horatio could not email {member} that their"
    " two-step sign-in was reset: {error}",
    "account.two_step_email_failed.recovery_code": "Horatio could not email {member} that a"
    " recovery code was used to sign in as them: {error}",
    "account.signed_out": "{actor} signed out.",
    # Light mode's sunrise (#1340), named as they were then.
    "account.met_the_sun": "{member} tried light mode and met the sun.",
    "account.session_ended": "{actor} signed out their sign-in on {device}.",
    "account.other_sessions_ended": "{actor} signed out everywhere else, ending {ended}.",
    "account.sign_in_failed": "Someone failed to sign in as {member}: wrong password.",
    "account.sign_in_failed.unknown": "Someone failed to sign in to an account that doesn't exist.",
    "account.sign_in_failed.passkey": "Someone failed to sign in as {member} with a"
    " passkey: it didn't check out.",
    "account.sign_in_failed.passkey_unknown": "Someone failed to sign in with a passkey"
    " no account here has.",
    "account.sign_in_failed.discord": "Someone failed to sign in with Discord: Discord"
    " didn't say who they are.",
    "account.sign_in_failed.discord_no_email": "Someone failed to sign in with Discord:"
    " Discord has no verified email for them, so no account was made.",
    "account.sign_in_failed.discord_email": "Someone failed to sign in as {member} with a"
    " Discord account not linked to theirs, though it has their email. Nothing was linked.",
    "account.sign_in_failed.discord_merged": "Someone failed to sign in with the Discord"
    " account of {member}, which is merged into another account.",
    "account.sign_in_failed.discord_suspended": "{member} was turned away from signing in with"
    " Discord: they are suspended.",
    "account.sign_in_throttled": "Someone was turned away from signing in as {member}:"
    " {too_many} from where they were.",
    "account.sign_in_throttled.unknown": "Someone was turned away from signing in to an"
    " account that doesn't exist: {too_many} from where they were.",
    "account.sign_in_throttled_again": "Someone was turned away again from signing in as"
    " {member}: {too_many} from where they were.",
    "account.sign_in_throttled_again.unknown": "Someone was turned away again from signing"
    " in to an account that doesn't exist: {too_many} from where they were.",
    "account.sign_in_throttled.passkey": "Someone was turned away from signing in with a"
    " passkey: {too_many} from where they were.",
    "account.sign_in_throttled_again.passkey": "Someone was turned away again from signing in"
    " with a passkey: {too_many} from where they were.",
    "account.sign_in_throttled.discord": "Someone was turned away from signing in with"
    " Discord: {too_many} from where they were.",
    "account.sign_in_throttled_again.discord": "Someone was turned away again from signing in"
    " with Discord: {too_many} from where they were.",
    "account.sign_up_throttled": "Someone was turned away from signing up: too many"
    " sign-ups from where they were.",
    "account.sign_up_throttled_again": "Someone was turned away again from signing up:"
    " too many sign-ups from where they were.",
    "account.sign_up_throttled.discord": "Someone was turned away from signing up with"
    " Discord: too many sign-ups from where they were.",
    "account.sign_up_throttled_again.discord": "Someone was turned away again from signing up"
    " with Discord: too many sign-ups from where they were.",
    "account.throttle_lifted": "{actor} unblocked sign-ins: over the limit of {rule}.",
    "account.throttle_lifted.login": "{actor} unblocked sign-ins at {login}: over the"
    " limit of {rule}.",
    "account.throttle_lifted.second_step": "{actor} unblocked second steps: over the"
    " limit of {rule}.",
    "account.throttle_lifted.second_step_account": "{actor} unblocked second steps at {login}:"
    " over the limit of {rule}.",
    "account.throttle_lifted.password_change": "{actor} unblocked password tries at {login}:"
    " over the limit of {rule}.",
    "account.throttle_lifted.sign_up": "{actor} unblocked sign-ups: over the limit of {rule}.",
    "account.blog_author_cleared": "{actor} cleared the {cleared} of {member}'s author profile"
    " on the blog, @{handle}{because}.",
    "account.suspended": "{actor} suspended {member}{because}.",
    "account.suspended.until": "{actor} suspended {member} until {until}{because}.",
    "account.suspension_lifted": "{actor} lifted {member}'s suspension{because}.",
    "account.suspension_lifted.ended": "{member}'s suspension ended.",
    "account.suspended.merged": "{actor} merged @{merged_handle}, which was suspended, into"
    " {member}, who is suspended in its place.",
    "account.suspension_lifted.merged": "{actor} lifted {member}'s suspension, merging the"
    " account into @{kept_handle}, which is suspended already.",
    "account.suspension_email_failed": "Horatio could not email {member} about their "
    "suspension: {error}",
    "account.handle_changed": "{actor} changed their handle from {from_handle} to {handle}.",
    "account.discord_linked": "{actor} linked their Discord account, @{discord}.",
    "account.discord_unlinked": "{actor} unlinked their Discord account.",
    "account.discord_link_refused": "{actor} tried to link a Discord account already linked to"
    " another Horatio account.",
    "account.discord_confirmed": "{actor} confirmed it's them with Discord, as they"
    " have no password.",
    "account.discord_confirm_failed": "{actor} failed to confirm it's them with"
    " Discord: Discord didn't say who they are.",
    "account.discord_confirm_failed.other_account": "{actor} failed to confirm it's them with"
    " Discord: it was a Discord account not linked to theirs.",
    "account.custodian_access_on": "{actor} switched on custodian access{because}.",
    "account.custodian_access_off": "{actor} switched off custodian access.",
    "account.custodian_access_off.signed_out": "{actor} signed out, which switched off"
    " custodian access.",
    "account.custodian_access_off.timed_out": "{actor}'s custodian access switched off, an"
    " hour after they last used it.",
    "account.custodian_access_off.not_custodian": "{actor}'s custodian access switched off:"
    " they are no longer custodian.",
    "account.custodian_access_refused": "{actor} gave a wrong second step switching on"
    " custodian access.",
    "account.custodian_access_refused.app": "{actor} gave a wrong code from an authenticator"
    " app switching on custodian access.",
    "account.custodian_access_refused.recovery_code": "{actor} gave a recovery code that was"
    " wrong or used, switching on custodian access.",
    "account.custodian_access_refused.passkey": "{actor} gave a passkey that isn't theirs"
    " switching on custodian access.",
    "troupe.custodian_access_used": "{actor}, the custodian, who plays in the troupe, used"
    " custodian access here{because}.",
    "account.view_as": "{actor} viewed Horatio as {member}, read-only{because}.",
    "account.view_as_ended": "{actor} stopped viewing as {member}.",
    "account.view_as_ended.signed_out": "{actor} signed out, which ended viewing as {member}.",
    "account.view_as_ended.timed_out": "{actor}'s viewing as {member} ended after 30 minutes.",
    "account.view_as_ended.not_custodian": "{actor}'s viewing as {member} ended: they are"
    " no longer custodian.",
    "account.view_as_ended.merged": "{actor}'s viewing as {member} ended: the account was"
    " merged into another.",
    "account.email_change_started": "{actor} started changing {member}'s email from "
    "{from_email} to {to_email}{because}.",
    "account.email_change_started.self": "{actor} asked to change their email from "
    "{from_email} to {to_email}.",
    "account.email_change_resent": "{actor} made a new link for {member} to confirm {to_email}.",
    "account.email_change_resent.self": "{actor} asked for a new link to confirm {to_email}.",
    "account.email_change_email_failed": "Horatio could not email {to_email} the link to "
    "confirm {member}'s new email: {error}",
    "account.email_change_cancelled": "{actor} cancelled changing {member}'s email to {to_email}.",
    "account.email_change_cancelled.self": "{actor} cancelled changing their email to {to_email}.",
    "account.email_change_cancelled.merged": "{actor} cancelled changing {member}'s email to"
    " {to_email}, merging the account into @{kept_handle}.",
    "account.email_changed": "{member} confirmed their new email, {to_email}, changed by "
    "{made_by} from {from_email}{because}.",
    "account.email_changed.self": "{member} confirmed their new email, {to_email}, changed "
    "from {from_email}.",
    "account.email_change_notice_failed": "Horatio could not tell {from_email} that "
    "{member}'s email changed: {error}",
    "character.renamed": "{actor} renamed {from_name} to {character}.",
    "character.retired": "{actor} retired {character}: {why}, {listing}. {note}",
    "character.leaving": "{actor} changed why {character} left: {why}, {listing}. {note}",
    "account.merged": "The custodian, {actor}, merged @{merged_handle} into @{kept_handle},"
    " the same person, moving {moved}: {reason}",
    "account.merge_email_failed": "Horatio could not email @{kept_handle} at {to} about"
    " their merged accounts: {error}",
    "character.moved": "The custodian, {actor}, moved {character} from @{from_handle} to"
    " @{to_handle}: {reason}",
    "character.moved_to_troupe": "The custodian, {actor}, moved {character} from"
    " @{from_handle} to {troupe}, as an NPC of the troupe: {reason}",
    "character.domitor": "{actor} made {domitor} {character}'s domitor, of {clan}; discipline"
    " dots {disciplines}.",
    "embrace.step": "{actor} Embraced {character}, {step}: {summary} ({xp} XP).",
    "embrace.vampire": "{actor} Embraced {character}: {sire}'s childe, a vampire of {clan},"
    " {generation} generation, with {debt} XP of debt.",
    "embrace.died": "{actor} recorded that {character} died in the Embrace; it is retired. {note}",
    "xp.debt_added": "{actor} added {amount} XP of debt to {character}, now owing {debt}: {reason}",
    "xp.debt_forgiven": "{actor} forgave {amount} XP of {character}'s debt, now owing {debt}:"
    " {reason}",
    "xp.corrected": "{actor} corrected {character}'s XP for {award} from {was} to {now}{because}.",
    "picture.uploaded": "{actor} gave {character} a picture.",
    "picture.replaced": "{actor} gave {character} a new picture.",
    "picture.cropped": "{actor} moved the crop of {character}'s picture.",
    "picture.removed": "{actor} removed {character}'s picture.",
    "retainer.added": "{actor} listed {name} ({dots}) as one of {character}'s Retainers.",
    "retainer.changed": "{actor} changed {was} to {name} ({dots}) among {character}'s Retainers.",
    "retainer.removed": "{actor} took {name} off {character}'s Retainers.",
    "retainer.lost": "{actor} marked {name}, one of {character}'s Retainers, as {how}.",
    "retainer.restored": "{actor} marked {name}, one of {character}'s Retainers, as serving again.",
    "retainer.linked": "{actor} linked {name}, one of {character}'s Retainers, to an NPC.",
    "retainer.unlinked": "{actor} unlinked {name}, one of {character}'s Retainers, from its NPC.",
    "retainer.follower_lost": "{actor} marked one of the followers of {name}, one of"
    " {character}'s Retainers, as lost: {here} of {most} left.",
    "retainer.follower_back": "{actor} marked one of the followers of {name}, one of"
    " {character}'s Retainers, as back: {here} of {most}.",
    "retainer.npc_given": "{name}, one of {character}'s Retainers, is no longer linked to the"
    " NPC {npc}: {actor} gave it to @{to_handle}.",
    "retainer.neglected": "{name}, one of {character}'s Retainers, is neglected: its {cost}"
    " upkeep wasn't paid.",
    "retainer.neglect_cleared": "{actor} cleared the neglect of {name}, one of {character}'s"
    " Retainers.",
    "retainer.upkeep_charged": "{actor} closed {cycle}, charging {character} {amount} of"
    " Retainer upkeep for the next game.",
    "retainer.grew": "{name}, one of {character}'s Retainers, gained {xp} XP ({where}).",
    "identity.accepted": "{actor} noted {character}'s identity {name} as Accepted by {by}.",
    "identity.unaccepted": "{actor} noted {character}'s identity {name} as Accepted by no one.",
    "character.visible_note": "{actor} set what others see on {character}'s badge: {note}",
    "character.pronouns": "{actor} set {character}'s pronouns: {pronouns}.",
    "character.sire": "{actor} set {character}'s sire: {sire}.",
    "clan_logo.uploaded": "{actor} uploaded a logo for {clan}.",
    "clan_logo.removed": "{actor} removed the logo for {clan}.",
    "appearance.loading_animation": "{actor} chose the {animation} loading animation.",
    "site.invite_players_days": "{actor} set Invite players to leave Getting your troupe ready"
    " once a troupe is {days} days old (was {before}).",
    "mail.sender_set": "{actor} set who Horatio's emails come from: {sends_from}, replies to"
    " {reply_to}.",
    "mail.test_sent": "{actor} sent a test email to {to}.",
    "mail.test_failed": "{actor}'s test email failed: {error}",
    "mail.design_set": "{actor} changed how Horatio's emails look: {changed}.",
    "mail.header_uploaded": "{actor} put a picture ({size}) at the top of Horatio's emails.",
    "mail.header_removed": "{actor} took the picture off the top of Horatio's emails.",
    "mail.design_test_sent": "{actor} sent a test email in the email design to {to}.",
    "mail.design_test_failed": "{actor}'s test email in the email design failed: {error}",
    "mail.gave_up": "Horatio gave up emailing {count} notifications to {member}: {error}",
    "audit.exported": "{actor} exported {count} events from the audit log.",
    "audit.settings_changed": "{actor} changed the audit log's settings: {changes}.",
    "dark_pack.fetched": "{actor} fetched the Dark Pack resources from {address}: {clans} clan"
    " symbols and {logo}.",
    "dark_pack.fetch_failed": "{actor}'s fetch of the Dark Pack resources failed, so what was"
    " here stays: {error}",
    "dark_pack.uploaded": "{actor} uploaded Dark Pack resources imported elsewhere: {clans} clan"
    " symbols and {logo}.",
    "dark_pack.removed": "{actor} removed the Dark Pack resources from the server.",
    "vtes_symbols.fetched": "{actor} fetched the VTES symbols from {address}: {symbols} symbols"
    " and {fonts} fonts.",
    "vtes_symbols.fetch_failed": "{actor}'s fetch of the VTES symbols failed, so what was here"
    " stays: {error}",
    "vtes_symbols.removed": "{actor} removed the VTES symbols from the server.",
    "crypt_templates.uploaded": "{actor} uploaded {count} Jyhad card templates: {templates}.",
    "crypt_templates.removed": "{actor} removed the Jyhad card templates from the server.",
    "yorick_import.uploaded": "{actor} uploaded a Print Characters page from Yorick for import"
    " ({characters} characters, {portraits} portraits).",
    "yorick_import.bundle_uploaded": "{actor} uploaded a bundle exported from Yorick's database"
    " for import ({characters} characters).",
    "yorick_import.deleted": "{actor} deleted the Yorick page uploaded for import, and its report.",
    "yorick_import.expired": "The Yorick page or report kept for import was deleted, 30 days on.",
    "yorick_import.imported": "{actor} imported characters from Yorick: {made} made, {updated}"
    " updated, {skipped} not imported (backup first: {backup}).",
    "yorick_import.failed": "{actor}'s import from Yorick saved nothing: a character could not be"
    " imported.",
    "yorick_import.downloaded": "{actor} downloaded the Yorick import's {file}.",
    "yorick_import.staff": "{actor} chose @{handle} to make the NPCs imported from Yorick.",
    "yorick_import.named": '{actor} matched Yorick\'s "{yorick}" to {horatio} for import.',
    "yorick_import.unnamed": "{actor} took Yorick's \"{yorick}\" out of the troupe's names for"
    " import.",
    "yorick_import.table_added": "{actor} added {count} names for import from Yorick from a table.",
    "yorick_import.decided": "{actor} chose what to do with {name}, imported from Yorick under a"
    " name already here: {choice}.",
    "play.venue_gave": "{actor} gave {character} {what} for the game at {venue}, a {quality}"
    " Elysium.",
    "play.reset": "{actor} reset {character} for the next game (game {game} kept).",
    "play.request_answered": "{actor} answered {character}'s request at the game ({what}):"
    " “{question}” — {answer}",
    "play.request_closed": "{actor} closed {character}'s request at the game ({what}) with no"
    " answer: “{question}”.",
    "play.effect_started": "{actor} used {power} on {character}, kept until undone.",
    "play.effect_ended": "{actor} ended {power} on {character} ({how}).",
    "play.effect_acknowledged": "{actor} acknowledged {power} on {character}.",
    "play.effect_disputed": "{actor} disputed {power} on {character}: {note}",
    "play.used_on_other": "{actor} used {power} on {character}: {did}.",
    "play.checkin_opened": "{actor} opened check-in for the game on {game}, with a new code.",
    "play.checkin_closed": "{actor} closed check-in for the game on {game}.",
    "play.checked_in": "{actor} checked {character} in to the game on {game}.",
    "play.checked_out": "{actor} checked {character} out of the game on {game}.",
    "play.absentee_marked": "{actor} marked {character} absentee for the game on {game}.",
    "play.absentee_unmarked": "{actor} took back {character}'s absentee game on {game}.",
    "play.modifier_added": "{actor} added the modifier {label} to {character}.",
    "play.modifier_changed": "{actor} changed {character}'s modifier {label}.",
    "play.modifier_removed": "{actor} removed {character}'s modifier {label}.",
    "play.notepad_changed": "{actor} wrote in {character}'s notepad on the Play View.",
    "play.status_chosen": "{actor} chose {character}'s status for game {game}: {choice}.",
    "play.troupe_reset": "{actor} reset {count} characters for the next game.",
    "play.counter_added": "{actor} added a counter to {character}'s Play View: {name} ({uses}).",
    "play.counter_removed": "{actor} removed the counter {name} from {character}'s Play View.",
    "house.starting_blood": "{actor} set the blood characters start a game with: {blood}.",
    "influence.blocked": "{actor} blocked {entry} in the influence log: {who}, {what} "
    "(now {blocks}).",
    "influence.unblocked": "{actor} took a block off {entry} in the influence log: {who}, "
    "{what} (now {blocks}).",
    "house.influence_lookback": "{actor} set how far back influence lookups look: {days} days.",
    "influence.logged": "{actor} logged {entry} in the influence log: {who}, {what}.",
    "influence.repeated": "{actor} logged {who}'s {what} again in {entry} ({times} times).",
    "influence.unrepeated": "{actor} took one of {who}'s {what} off {entry} ({times} left).",
    "influence.changed": "{actor} changed {entry} in the influence log: {fields}.",
    "influence.deleted": "{actor} deleted {entry} from the influence log: {who}, {what}.",
    "influence.merged": "{actor} merged {merged} into {entry} in the influence log"
    " ({times} times).",
    "influence.resolved": "{actor} resolved {entry}: {who}, {what}.",
    "influence.block_recorded": "{actor} recorded an influence block: {what}.",
    "influence.effect_removed": "{actor} took back an influence effect: {what}.",
    "influence.detailed_at_game": "{actor} gave the details of {entry} at a game: {who}, {what}.",
    "shared_background.created": "{actor} set up {shared}, a shared {background}.",
    "shared_background.changed": "{actor} changed the shared background {shared}: {fields}.",
    "shared_background.deleted": "{actor} deleted the shared background {shared} and its log.",
    "shared_background.logged.contribution": "{actor} logged {character} putting {dots} into"
    " {shared}.",
    "shared_background.logged.withdrawal": "{actor} logged {character} taking {dots} out of"
    " {shared}.",
    "shared_background.logged.use": "{actor} logged {character} drawing on {shared}.",
    "shared_background.unlogged.contribution": "{actor} took {character} putting {dots} into"
    " {shared} off its log.",
    "shared_background.unlogged.withdrawal": "{actor} took {character} taking {dots} out of"
    " {shared} off its log.",
    "shared_background.unlogged.use": "{actor} took {character}'s use of {shared} off its log.",
    "equipment.given": "{actor} gave {character} {item} ({what}).",
    "equipment.changed": "{actor} changed {character}'s {item}: {changes}{because}.",
    "equipment.taken_back": "{actor} took {item} back from {character}: {reason}",
    "equipment.expired": "{item} expired, and was taken back from {character}.",
    "equipment.passed": "{actor} gave {character}'s {item} to {to}{because}.",
    "equipment.received": "{actor} gave {character} {item}, from {source}{because}.",
    "equipment.discarded": "{actor} discarded {character}'s {item}{because}.",
    "equipment.restored": "{actor} gave {character} {item} back{because}.",
    "equipment.template_saved": "{actor} saved {item} ({what}) as one of the troupe's templates.",
    "equipment.template_deleted": "{actor} deleted the troupe's template {item}.",
    "map.added": "{actor} added the map {map}.",
    "map.changed": "{actor} changed the map {map}: {fields}.",
    "map.main": "{actor} made {map} the troupe's main map.",
    "map.image": "{actor} gave the map {map} a new picture.",
    "map.removed": "{actor} removed the map {map}.",
    "map.claim_added": "{actor} drew a domain claim on {map}: {claim}.",
    "map.claim_changed": "{actor} changed a domain claim on {map}: {claim}.",
    "map.claim_ended": "{actor} ended a domain claim on {map} on {ends_on}: {claim}.",
    "map.claim_removed": "{actor} rubbed out a domain claim on {map}: {claim}.",
    "map.claim_past_changed": "{actor} changed the past borders of a domain claim on {map},"
    " {claim}: {change}.",
    "map.editor_granted": "{actor} let {character} edit {domain} on {map}: {level}.",
    "map.editor_changed": "{actor} changed what {character} edits of {domain} on {map}: {level}.",
    "map.editor_removed": "{actor} took {character}'s tools for {domain} on {map} away.",
    "map.editor_ended": "{character} no longer edits {domain} on {map}: {why}.",
    "map.domain_edited": "{actor}, as {character}, changed {domain} on {map}: {change}.",
    "map.clan_colour": "{actor} changed the colour of {clan} territories on the troupe's maps to"
    " {colour}.",
    "map.sect_colour": "{actor} changed the colour of {sect} domains on the troupe's maps to"
    " {colour}.",
    "location.added": "{actor} added the location {location}.",
    "location.changed": "{actor} changed {location}: {fields}.",
    "location.removed": "{actor} removed the location {location}.",
    "location.past_changed": "{actor} changed who has held {location}: {change}.",
    "location.imported": "{actor}, the custodian, imported the troupe's locations from its"
    " spreadsheet: {added} added, {changed} changed, {failed} refused.",
    "location.over_limit": "{actor} went over a control limit with {location}: {why}",
    "location.quest_built": "{actor} built the quest {quest} for {location}: {change}.",
    "location.quest_completed": "The quest {quest} was completed for {location}: {change}.",
    "location.negative_removed": "{actor} removed {negative} from {location}: {spent}.",
    "location.forfeit": "{actor} confirmed {location} forfeit; nobody controls it now.",
    "location.breached": "{actor} recorded a breach of Elysium at {location} by {violator}, on"
    " {happened_on}: it is never an Elysium again.",
    "location.breach_punished": "{actor} said the breach of Elysium at {location} by {violator}"
    " was punished: the domain is spared.",
    "location.breach_spared": "{actor} spared the domain's residents for the breach of Elysium at"
    " {location} by {violator}, unpunished.",
    "location.breach_unpunished": "{actor} gave the domain's residents Disgraced for {months}"
    " months, as the breach of Elysium at {location} went unpunished: {residents}.",
    "location.out_of_code": "{said}",
    "house.location_option": "{actor} switched the location house option {option} {setting}.",
    "house.items_expire": "{actor} switched Items can expire {setting}.",
    "house.production": "{actor} switched Characters produce items in downtime {setting}.",
    "house.at_game_requests": "{actor} switched Players can ask the storytellers at game"
    " {setting}.",
    "house.player_nominations": "{actor} switched Player Nominations {setting}.",
    "nomination.removed": '{actor} removed a Player Nomination from {cycle}{because}: "{text}"',
    "nomination.restored": '{actor} put back a Player Nomination in {cycle}: "{text}"',
    "nomination.starred": '{actor} starred a Player Nomination from {cycle}: "{text}"',
    "nomination.unstarred": '{actor} unstarred a Player Nomination from {cycle}: "{text}"',
    "nomination.edited": '{actor} edited a Player Nomination in {cycle}: "{text}"',
    "nomination.published": "{actor} published {cycle}'s Player Nominations ({count}).",
    "nomination.published_more": "{actor} published {count} more of {cycle}'s Player Nominations.",
    "house.remembrances": "{actor} switched Remembrances {setting}.",
    "house.blood_bonds": "{actor} set Blood bonds to {setting}.",
    "house.boons": "{actor} switched the boon ledger {setting}.",
    "house.boon_players": "{actor} set what players see of the boon ledger in the Play View:"
    " {see}; they {settle} mark a boon owed to them settled.",
    "house.boons_judge_ban": "{actor} switched judging the ban on no boons registered from"
    " the boon ledger {setting}.",
    "boon.weights": "{actor} set what boons weigh in the standings: {changed}.",
    "boon.exported": "{actor}{acting} exported {what} as {format} ({shown}).",
    "boon.registered": "{actor} registered {what}: {debtor} owes {creditor}{because}.",
    "boon.edited": "{actor} edited {debtor}'s {kind} boon to {creditor}{because}.",
    "boon.traded": "{actor} recorded {debtor}'s {kind} boon traded by {before} to {creditor}"
    "{because}.",
    "boon.passed_on": "{actor} passed on {before}'s side ({side}) of a {kind} boon to {after}"
    "{because}.",
    "boon.settled": "{actor} marked {debtor}'s {kind} boon to {creditor} settled, {how}{because}.",
    "boon.voided": "{actor} made {debtor}'s {kind} boon to {creditor} void{because}.",
    "boon.reopened": "{actor} reopened {debtor}'s {kind} boon to {creditor}{because}.",
    "house.boon_review": "{actor} set boons players report to {setting}.",
    "house.boon_auto_accept": "{actor}{acting} set which boons players report go straight into"
    " the ledger: {kinds}.",
    "boon.auto_accepted": "Accepted automatically: {debtor} owes {creditor} {what}.",
    "house.boon_harpy": "{actor} gave the Harpy {setting}.",
    "house.boon_harpy_standings": "{actor} {setting} the boon standings and statistics.",
    "house.boon_harpy_export": "{actor} {setting} the boon ledger.",
    "house.boon_talons": "{actor} set the Harpy {setting}.",
    "house.boon_harpy_sees_talons": "{actor} set the Harpy {setting} what their {word} change.",
    "boon.talon_given": "{actor}{acting} made {character_name} a {word}, to {can}.",
    "boon.talon_changed": "{actor}{acting} let {character_name}, a {word}, {can}.",
    "boon.talon_removed": "{actor}{acting} took away {character_name}'s access as a {word}.",
    "boon.audited": "{actor}{acting} audited {character_name}'s boons.",
    "boon.audit_given": "{actor}{acting} gave {character_name} an audit of {audited}'s boons.",
    "boon.submitted": "{actor} reported {what} for review: {debtor} owes {creditor}{because}.",
    "boon.accepted": "{actor} accepted {debtor}'s {kind} boon to {creditor}{because}.",
    "boon.rejected": "{actor} didn't accept {debtor}'s {kind} boon to {creditor}{because}.",
    "boon.flagged": "{actor} flagged {debtor}'s {kind} boon to {creditor} for review{because}.",
    "boon.flag_cleared": "{actor} cleared a flag ({what}) on {debtor}'s {kind} boon to"
    " {creditor}{because}.",
    "boon.linked": "{actor} linked the name {name} to {linked_to} on {what}{because}.",
    "boon.imported": "{actor} imported the boon ledger from the spreadsheet: {added} added,"
    " {updated} updated, {unchanged} unchanged, {skipped} rows skipped.",
    # Boonbreakers (#717): on the character's log too, as the mark is public at court.
    "boon.boonbreaker": "{actor} declared {character} a Boonbreaker{as_harpy}: {voided} of their"
    " boons made void{disgraced}{because}.",
    "boon.boonbreaker_appeal": "{actor} recorded {character}'s appeal to {to}: {outcome}{because}.",
    "boon.boonbreaker_lifted": "{actor} lifted {character}'s Boonbreaker mark, restoring {restored}"
    " of {of} voided boons{because}.",
    "boon.status_loss": "{actor} recorded {debtor}'s ignored {kind} boon to {creditor}: {outcome}"
    "{as_harpy}{because}.",
    "bond.vaulderie": "{actor} recorded a Vaulderie on {night}, {source}: {who}.",
    "bond.vaulderie_reported": "{actor} reported {character}'s Vaulderie on {night}: {who}.",
    "bond.vaulderie_approved": "{actor} approved the Vaulderie reported for {night}.",
    "bond.vaulderie_declined": "{actor} declined the Vaulderie reported for {night}: {reason}",
    "bond.vaulderie_withdrawn": "{actor} withdrew the Vaulderie they reported for {night}.",
    "bond.vaulderie_removed": "{actor} took the Vaulderie of {night} out: {reason}",
    "bond.vaulderie_lowered": "{thrall}'s bond to {regnant} was lowered to {level} by the"
    " Vaulderie on {night}.",
    "bond.vaulderie_ended": "{thrall}'s bond to {regnant} ended, lowered to nothing by the"
    " Vaulderie on {night}.",
    "bond.vinculum_tie": "{actor} entered a background tie between {one} and {other}, a Vinculum"
    " of {rating} on {night}: {reason}",
    "bond.vinculum_tie_removed": "{actor} took out the background tie between {one} and"
    " {other}: {reason}",
    "boon.gallant_given": "{actor} gave {debtor} Gallant for repaying their {kind} boon to"
    " {creditor}{because}.",
    "boon.gallant_declined": "{actor} gave {debtor} no Gallant for repaying their {kind} boon"
    " to {creditor}{because}.",
    "bond.drink": "{actor} recorded {character} drinking {regnant}'s blood on {night}, {source}:"
    " {level}{again}{weakness}.",
    "bond.entered": "{actor} entered {character}'s bond to {regnant}, at {level} from {night}:"
    " {reason}",
    "bond.wiped": "{character}'s lesser bond to {regnant} was wiped away by the full bond to"
    " {full}.",
    "bond.broken": "{actor} broke {character}'s bond to {regnant}: {reason}",
    # Bonds Horatio knows by rule (#663), as {actor}'s change made them.
    "bond.automatic": "{character}'s bond to {regnant} was added at {level} from {night}: {reason}",
    "bond.domitor_moved": "{character}'s bond to {regnant} ended: {reason}",
    "bond.retainer_linked": "{character}'s bond to {regnant} moved from the Retainer {retainer}"
    " to the NPC linked to it.",
    "bond.known": "{actor} marked {character}'s bond to {regnant} {known} to the regnant.",
    # Fading (#662): in the troupe's log only, but for the thrall's death and the word
    # that a bond faded, which go in the thrall's own log too.
    "bond.fading": "{thrall}'s bond to {regnant} began to fade, as {why}: it ends on {ends}.",
    "bond.fading_stopped": "{thrall}'s bond to {regnant} stopped fading: {regnant} no longer"
    " met Final Death.",
    "bond.fade_changed": "{actor} moved the end of {thrall}'s fading bond to {regnant} from"
    " {was} to {ends}: {reason}",
    "bond.faded": "{thrall}'s bond to {regnant} has faded.",
    "bond.faded_told": "{character}'s bond to {regnant} has faded.",
    "bond.thrall_died": "{character}'s bond to {regnant} ended: {character} met Final Death.",
    "bond.kept_cleared": "{actor} stopped showing {regnant}'s player the bond of {thrall}, who"
    " met Final Death.",
    # Fading with time (#665): the drop goes in the troupe's log only, until the thrall's
    # player is told it weakened, with the troupe's next downtime results.
    "bond.dropped": "{thrall}'s full bond to {regnant} dropped to two drinks on {night}, after"
    " three months without drinking.",
    # A bond deeper than one drink to a Tremere regnant, under Volume 2's weakness (#1145).
    "bond.tremere_dropped": "{thrall}'s bond to {regnant} dropped to {level} on {night}: in"
    " this troupe a Tremere's blood binds another vampire only to the first drink, and a"
    " deeper bond drops a stage a month (Vol. 2, p. 22).",
    "bond.dropped_told": "{character}'s bond to {regnant} has weakened.",
    "bond.meeting": "{actor} recorded {character} and {regnant} meeting on {night}, {source}.",
    "bond.meeting_reported": "{actor} reported {character} and {regnant} meeting on {night},"
    " {source}.",
    "bond.immunity_overridden": "{actor} recorded {character}'s bond to {regnant} though a full"
    " bond made them immune: {reason}",
    "bond.entry_changed": "{actor} changed a night in {character}'s bond to {regnant} from {was}"
    " to {night}: now {level}.",
    "bond.entry_removed": "{actor} took the night of {night} out of {character}'s bond to"
    " {regnant}: {reason} Now {level}.",
    "bond.reported": "{actor} reported {character} drinking {regnant}'s blood on {night},"
    " {source}.",
    "bond.report_withdrawn": "{actor} withdrew the drink of {regnant}'s blood reported for"
    " {character} on {night}.",
    "bond.report_confirmed": "{actor} confirmed {character} drinking {regnant}'s blood on {night}.",
    "bond.report_approved": "{actor} approved {character} drinking {regnant}'s blood on {night}.",
    "bond.report_declined": "{actor} declined {character} drinking {regnant}'s blood on {night}:"
    " {reason}",
    "approval.approved.bond_drink": "{actor} approved a drink of vampire blood reported for"
    " {character}.",
    "approval.declined.bond_drink": "{actor} declined a drink of vampire blood reported for"
    " {character}.",
    "approval.withdrawn.bond_drink": "{actor} withdrew a drink of vampire blood reported for"
    " {character}.",
    "remembrance.opened": "{actor} opened remembrances for {character}, asked in {cycle}.",
    "remembrance.asked": "{actor} asked for remembrances of {character}.",
    "remembrance.removed": "{actor} removed a memory of {remembered} from {cycle}{because}:"
    ' "{text}"',
    "remembrance.restored": '{actor} put back a memory of {remembered} in {cycle}: "{text}"',
    "remembrance.edited": '{actor} edited a memory of {remembered} in {cycle}: "{text}"',
    "house.location_limit": "{actor} set going over a character's control limit to {setting}.",
    "house.location_quality_added": "{actor} added the location quality {name} ({kind}).",
    "house.location_quality_changed": "{actor} changed the location quality {name}.",
    "house.location_quality_archived": "{actor} archived the location quality {name}; locations"
    " that have it keep it.",
    "house.location_quality_restored": "{actor} brought back the location quality {name}.",
}


def purchase_message(data: dict[str, Any]) -> str:
    name = data["name"] + (f": {data['detail']}" if data.get("detail") else "")
    name = name.replace("{", "{{").replace("}", "}}")
    before, after, cost = data["from_rating"] or 0, data["to_rating"], data["cost"]
    if after == 0:
        change = f"removed {{character}}'s {name}"
    elif before == 0:
        change = f"bought {name} {after} for {{character}}"
    else:
        verb = "raised" if after > before else "lowered"
        change = f"{verb} {{character}}'s {name} from {before} to {after}"
    price = f" ({cost} XP)" if cost > 0 else f" ({-cost} XP back)" if cost < 0 else ""
    if data.get("free"):
        price = " (free by exception)"
    return f"{{actor}} {change}{price}."


def message(
    action: str,
    actor: str | None,
    character: str | None,
    data: dict[str, Any],
    *,
    player: str | None = None,
    by_player: bool = False,
    categories: Mapping[str, str] | None = None,
) -> str:
    """The event as a sentence. A PC is followed by its player, "Agnes (Jane)", unless
    the player is named already as the one who did it. A category is named as the
    rules data names it (`categories`, by key), "social focus" for focus_socials."""
    values = {**data, "actor": actor or "Someone", "character": character or "A character"}
    category = values.get("category")
    if isinstance(category, str):
        named = (categories or {}).get(category)
        values["category"] = named.lower() if named else category.replace("_", " ")
    # A reason given, as the end of a sentence: " (the Prince's order)".
    values["because"] = f" ({data['reason']})" if data.get("reason") else ""
    # A request for a new home troupe that started the character visiting it.
    values["and_visiting"] = ", and it started visiting" if data.get("joined") else ""
    # What a Tremere weakness did to a drink (#1145); none before it was kept.
    values.setdefault("weakness", "")
    # Entries from before the troupe's name was kept with them.
    values.setdefault("troupe", "this troupe")
    # Letter settings from before letter awards (#1494).
    values.setdefault("awards", "none")
    # Entries from before the character it was done as was kept with them (#987).
    values.setdefault("acting", "")
    # Which limit turned a sign-in away (#1074); before it was kept, a limit on failed ones.
    values["too_many"] = (
        "too many sign-ins" if data.get("limit") == "sign_ins" else "too many failed sign-ins"
    )
    # Which limit turned a second step away (#1057).
    values["too_many_codes"] = (
        "too many wrong codes at the account"
        if data.get("limit") == "wrong_codes_at_account"
        else "too many wrong codes from where they were"
    )
    # A merged blog tag's addresses, which lead on to the tag it was merged into (#1184).
    aliases = data.get("aliases")
    values["leads_on"] = (
        f" {'Its address' if len(aliases) == 1 else 'Its addresses'}"
        f" {and_list([f'/blog/tags/{a}' for a in aliases])}"
        f" {'leads' if len(aliases) == 1 else 'lead'} there now."
        if isinstance(aliases, list) and aliases
        else ""
    )
    # A scenario tried again: " (attempt 2)"; the first attempt says nothing (#1378).
    attempt = data.get("attempt")
    values["on_attempt"] = (
        f" (attempt {attempt})" if isinstance(attempt, int) and attempt > 1 else ""
    )
    # A conversation idle for this many days closes (#1466).
    values["closing_idle"] = (
        f", closing one nobody writes in for {data['idle_days']} days"
        if data.get("idle_days")
        else ""
    )
    # The most on hold and the hours a request for a busy character lasts (#1508);
    # entries from before say nothing.
    most_held, lapse_hours = data.get("most_held"), data.get("lapse_hours")
    values["holding"] = (
        f", {most_held} on hold for each, and a request for a busy one lapsing after"
        f" {lapse_hours} {'hour' if lapse_hours == 1 else 'hours'}"
        if isinstance(most_held, int) and isinstance(lapse_hours, int)
        else ""
    )
    # The wait after a conversation ends (#1507); entries from before say nothing.
    hours = data.get("cooldown_hours")
    values["cooling"] = (
        f", and a wait of {hours} {'hour' if hours == 1 else 'hours'} after one ends"
        if isinstance(hours, int) and hours
        else ""
    )
    # Letters their characters may burn (#1498); entries from before say nothing.
    values["may_burn"] = (
        " Characters may destroy the letters they receive." if data.get("burning") else ""
    )
    # Packages (#1497); entries from before, or with them off, say nothing.
    packages = data.get("packages")
    values["packages_words"] = (
        f" Packages: {packages}." if isinstance(packages, str) and packages != "off" else ""
    )
    # Given at a Play View game: " at game 3".
    values["at_game"] = f" at game {data['game']}" if data.get("game") else ""
    if isinstance(values.get("picks"), dict):
        picks: dict[str, Any] = values["picks"]
        # A focus is held or not; its rating of 1 says nothing.
        focus = isinstance(category, str) and category.startswith("focus_")
        values["picks"] = ", ".join(n if focus else f"{n} {r}" for n, r in picks.items()) or "none"
    try:
        if action == "sheet.purchase":
            template = purchase_message(data)
        else:
            template = MESSAGES.get(
                f"{action}.{data.get('kind')}",
                MESSAGES.get(action, action.replace("_", " ").replace(".", ": ")),
            )
        if player is not None and not (by_player and "{actor}" in template):
            values["character"] = f"{values['character']} ({player})"
        return template.format(**values)
    except (KeyError, IndexError, TypeError):
        return action.replace("_", " ").replace(".", ": ")


@router.get("/log")
def log(
    troupe_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
    before: datetime | None = None,
    limit: int = 100,
) -> list[LogEntry]:
    """What has happened in the troupe, newest first. Never debug events
    (horatio.audit): those are for the custodian's search alone."""
    staff_troupe(db, user, troupe_id, TroupeAction.VIEW_LOG)
    query = (
        select(AuditEvent, User.display_name)
        .outerjoin(User, AuditEvent.actor_id == User.id)
        .where(
            AuditEvent.troupe_id == troupe_id,
            AuditEvent.level != "debug",
            ~bonds.hidden_events(),
            ~boons.hidden_events(),
        )
        .order_by(AuditEvent.created_at.desc(), AuditEvent.id.desc())
        .limit(min(max(limit, 1), 500))
    )
    if before is not None:
        query = query.where(AuditEvent.created_at < before)
    return log_entries(db, query)


def log_entries(db: DbSession, query: Select[AuditEvent, str]) -> list[LogEntry]:
    """Read the events `query` selects, with their actors' names, as log entries."""
    events = [(event, actor) for event, actor in db.execute(query)]
    # Every rule set names a category alike, so any of their names will do.
    categories = (
        {key: name for key, name in db.execute(select(TraitCategory.key, TraitCategory.name))}
        if any(isinstance(e.data.get("category"), str) for e, _ in events)
        else {}
    )
    character_ids = {e.character_id for e, _ in events} - {None}
    # Each PC's player as they are named now, not when the event happened.
    players: dict[uuid.UUID | None, tuple[uuid.UUID, str]] = {
        c: (p, name)
        for c, p, name in db.execute(
            select(Character.id, User.id, User.display_name)
            .join(User, Character.player_id == User.id)
            .where(Character.id.in_(character_ids), Character.kind == "pc")
        )
    }
    entries: list[LogEntry] = []
    for event, actor in events:
        name = event.data.get("character_name")
        player_id, player = players.get(event.character_id, (None, None))
        entries.append(
            LogEntry(
                id=event.id,
                at=event.created_at,
                action=event.action,
                message=message(
                    event.action,
                    actor,
                    name,
                    event.data,
                    player=player,
                    by_player=player_id is not None and event.actor_id == player_id,
                    categories=categories,
                ),
                actor_id=event.actor_id,
                actor_name=actor,
                character_id=event.character_id,
                character_name=name,
                player_id=player_id,
                player_name=player,
                data=event.data,
            )
        )
    return entries
