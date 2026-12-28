"""Who may do what. Every route asks here; nothing checks roles ad hoc (ADR 0002).

Roles come from CONTEXT.md:

- the custodian runs the whole system, above every troupe;
- a troupe's lead storyteller is a storyteller who can also rename, describe
  and archive it;
- storytellers and the lead are the only ones who manage staff, house rules and
  connectors, and edit the troupe's profile;
- assistant storytellers can do everything else a storyteller can;
- narrators can do whatever a player in the troupe can, and answer downtime
  actions assigned to them or to any narrator, but never see character sheets;
- players see only their own characters' sheets.

A player's character is changed by its player alone (`can_edit_character`), but for its
sheet (#1677): the running staff of the troupe it is being built for change that too,
until it asks to join (`builds_sheet`), and so does the custodian with custodian access
on. `can_change_sheet` is the one place that says so. It opens the sheet and nothing
else: finishing creation, joining and leaving troupes, retiring, the backstory,
downtimes and the rest stay the player's.

The one exception to the last two is an NPC a storyteller assigns to a narrator or a
player (#1341, horatio.npc_assignments): `plays_npc` is the one place that says so, and
`playable_character` the one way an endpoint lets them in, for its sheet as a player
sees one and its Play View. Nothing else opens to them: not its log, notes, backstory
or any change to it. The check asks again that they are still a narrator, or still a
member, as a backstop to the assignment being deleted the moment they stop.

`TROUPE_POLICY` is the whole of that as data, so it can be read and tested in
one place.

**The custodian's powers are switched on, not always on (#1213).** A custodian is
also often a player, so until they switch custodian access on
(horatio.auth.custodian_access) they have only what their troupe roles give them.
`acting_as_custodian` is the one place that asks, for every check that needs it, as
`custodian_upkeep` is for the rest (below): `user.is_custodian` itself says only that
the account may switch it on (tests/test_custodian_checks.py keeps it so). Each use
of the powers is noted for the request: it moves the end of the access on, and tells
the lead storyteller of a troupe the custodian plays in, once, that they used it there.
So a check asks it last, only when the person's own roles have not already let them
through.

**The site's upkeep needs no switching on (#1320).** Custodian access guards what could
give the custodian an edge as a player: in-game material, seen or changed, and changes
to a troupe that could help a player. The rest of the custodian's work, such as people's
accounts, the blog, backups and reading a troupe's settings, asks `custodian_upkeep`
instead: the account is the custodian's, access on or not. It isn't a use of the
powers, so it neither keeps the access on nor tells any lead.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Literal

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, and_, exists, or_, select, true
from sqlalchemy.orm import Session

from horatio.builds import built_for
from horatio.models import (
    Approval,
    Character,
    NpcAssignment,
    Troupe,
    TroupeMembership,
    TroupeStaff,
    User,
)


class Role(StrEnum):
    LEAD_STORYTELLER = "lead_storyteller"
    STORYTELLER = "storyteller"
    ASSISTANT_STORYTELLER = "assistant_storyteller"
    NARRATOR = "narrator"


class TroupeAction(StrEnum):
    RENAME = "rename"
    EDIT_DESCRIPTION = "edit_description"
    ARCHIVE = "archive"
    MANAGE_STAFF = "manage_staff"
    MANAGE_HOUSE_RULES = "manage_house_rules"
    MANAGE_CONNECTORS = "manage_connectors"
    EDIT_PROFILE = "edit_profile"
    VIEW_STAFF = "view_staff"
    VIEW_MEMBER_CHARACTERS = "view_member_characters"
    APPROVE_CHANGES = "approve_changes"
    AWARD_XP = "award_xp"
    MANAGE_CYCLES = "manage_cycles"
    ASSIGN_RESPONSES = "assign_responses"
    ADJUST_ALLOWANCES = "adjust_allowances"
    DELIVER_RESPONSES = "deliver_responses"
    ANSWER_ASSIGNED_RESPONSES = "answer_assigned_responses"
    MANAGE_RANDOM_TABLES = "manage_random_tables"
    VIEW_LOG = "view_log"
    MANAGE_NPCS = "manage_npcs"
    DELETE_NPCS = "delete_npcs"
    GIVE_NPCS = "give_npcs"
    ASSIGN_NPCS = "assign_npcs"
    MANAGE_TITLES = "manage_titles"
    CHANGE_STATUS = "change_status"
    RESET_GAMES = "reset_games"
    MANAGE_INFLUENCE_LOG = "manage_influence_log"
    MANAGE_SHARED_BACKGROUNDS = "manage_shared_backgrounds"
    RUN_SCENES = "run_scenes"
    CHANGE_ANY_SCENE = "change_any_scene"
    VIEW_LINES_VEILS = "view_lines_veils"
    MANAGE_EQUIPMENT = "manage_equipment"
    MANAGE_LOCATIONS = "manage_locations"
    MANAGE_MAPS = "manage_maps"
    MANAGE_QUESTS = "manage_quests"
    VIEW_RSVPS = "view_rsvps"
    RUN_CHECKIN = "run_checkin"
    WRITE_POSTS = "write_posts"
    PROPOSE_NEWS = "propose_news"
    MANAGE_BONDS = "manage_bonds"
    MANAGE_BOONS = "manage_boons"
    WRITE_SETTING = "write_setting"
    WRITE_BLOG = "write_blog"
    READ_SETTINGS = "read_settings"
    MANAGE_CONDITIONS = "manage_conditions"
    ANSWER_REQUESTS = "answer_requests"
    HAND_ON_REQUESTS = "hand_on_requests"
    MANAGE_CONVERSATIONS = "manage_conversations"
    EDIT_BUILDS = "edit_builds"


_LEAD = {Role.LEAD_STORYTELLER}
_STORYTELLERS = _LEAD | {Role.STORYTELLER}
_RUNNING = _STORYTELLERS | {Role.ASSISTANT_STORYTELLER}
_ALL_STAFF = _RUNNING | {Role.NARRATOR}

TROUPE_POLICY: dict[TroupeAction, frozenset[Role]] = {
    TroupeAction.RENAME: frozenset(_LEAD),
    TroupeAction.EDIT_DESCRIPTION: frozenset(_LEAD),
    TroupeAction.ARCHIVE: frozenset(_LEAD),
    TroupeAction.MANAGE_STAFF: frozenset(_STORYTELLERS),
    TroupeAction.MANAGE_HOUSE_RULES: frozenset(_STORYTELLERS),
    TroupeAction.MANAGE_CONNECTORS: frozenset(_STORYTELLERS),
    # The troupe's profile: its portrait, links, schedule, venue and the rest.
    TroupeAction.EDIT_PROFILE: frozenset(_STORYTELLERS),
    TroupeAction.VIEW_STAFF: frozenset(_ALL_STAFF),
    TroupeAction.VIEW_MEMBER_CHARACTERS: frozenset(_RUNNING),
    TroupeAction.APPROVE_CHANGES: frozenset(_RUNNING),
    TroupeAction.AWARD_XP: frozenset(_RUNNING),
    TroupeAction.MANAGE_CYCLES: frozenset(_RUNNING),
    TroupeAction.ASSIGN_RESPONSES: frozenset(_RUNNING),
    TroupeAction.ADJUST_ALLOWANCES: frozenset(_RUNNING),
    TroupeAction.DELIVER_RESPONSES: frozenset(_RUNNING),
    TroupeAction.ANSWER_ASSIGNED_RESPONSES: frozenset(_ALL_STAFF),
    TroupeAction.MANAGE_RANDOM_TABLES: frozenset(_RUNNING),
    TroupeAction.VIEW_LOG: frozenset(_RUNNING),
    # Making, changing, retiring, archiving and unarchiving the troupe's NPCs
    # (horatio.npc_archive).
    TroupeAction.MANAGE_NPCS: frozenset(_RUNNING),
    # Deleting one of its NPCs for good (horatio.deletion, #1457): assistant storytellers
    # archive one instead.
    TroupeAction.DELETE_NPCS: frozenset(_STORYTELLERS),
    # Giving a sheeted NPC to a player, directly or by a claim link (horatio.npc_gifts).
    TroupeAction.GIVE_NPCS: frozenset(_STORYTELLERS),
    # Assigning an NPC to a narrator or a player to view and play, and taking it back
    # (horatio.npc_assignments): running staff, who see every NPC themselves.
    TroupeAction.ASSIGN_NPCS: frozenset(_RUNNING),
    TroupeAction.MANAGE_TITLES: frozenset(_RUNNING),
    # Adding and removing a character's fleeting and negative status, and marking
    # its status bans, whatever the troupe's Status on sheets setting says
    # (horatio.sect_status).
    TroupeAction.CHANGE_STATUS: frozenset(_RUNNING),
    # Resetting every character's Play View after a game.
    TroupeAction.RESET_GAMES: frozenset(_RUNNING),
    # Reading and keeping the troupe's influence log. Players never see it.
    TroupeAction.MANAGE_INFLUENCE_LOG: frozenset(_RUNNING),
    # Setting up shared backgrounds and keeping their logs. The players of the
    # characters sharing one also see it (horatio.shared_backgrounds).
    TroupeAction.MANAGE_SHARED_BACKGROUNDS: frozenset(_RUNNING),
    # Opening the troupe's scenes, making them, and pinning in any of them. Its
    # maker renames or removes a scene (horatio.api.scenes).
    TroupeAction.RUN_SCENES: frozenset(_RUNNING),
    # Renaming or removing a scene someone else made, and clearing old ones.
    TroupeAction.CHANGE_ANY_SCENE: frozenset(_LEAD),
    # The lines and veils of the troupe's players, each and all together, since staff
    # need them to run games. Other players see a player's only if that player
    # shares them (horatio.lines_veils).
    TroupeAction.VIEW_LINES_VEILS: frozenset(_ALL_STAFF),
    # Giving the troupe's home characters equipment, making it special, changing it
    # and taking it back, and keeping the troupe's own templates (horatio.equipment).
    TroupeAction.MANAGE_EQUIPMENT: frozenset(_RUNNING),
    # Seeing and keeping the troupe's locations, and their log. Narrators and players
    # never see the record (horatio.locations). Also keeping the feeding territories
    # (horatio.territories): who holds which changes in play, as the Authority
    # proclaims it, so it isn't one of the storytellers' settings.
    TroupeAction.MANAGE_LOCATIONS: frozenset(_RUNNING),
    # Keeping the troupe's maps, and drawing their districts, domain claims, territories'
    # shapes and pins; and seeing all of every map, secret claims and every location's
    # pin among it. Every member reads a map, seeing only their part (horatio.maps).
    TroupeAction.MANAGE_MAPS: frozenset(_RUNNING),
    # The troupe's quest requests and quests: building, checking and sending them
    # (horatio.quests). Narrators work on those assigned to them, as for downtimes.
    TroupeAction.MANAGE_QUESTS: frozenset(_RUNNING),
    # Who says they are coming to each scheduled game, by name: every member of staff
    # plans for a game. Players see only how many (horatio.api.games).
    TroupeAction.VIEW_RSVPS: frozenset(_ALL_STAFF),
    # Opening a game's check-in at the door, checking characters in and out by hand,
    # and seeing who came. Checking in starts a character's night on its Play View,
    # as resetting games does (horatio.checkin).
    TroupeAction.RUN_CHECKIN: frozenset(_RUNNING),
    # Writing the troupe's news and announcements: its agencies, and every post, to
    # save, schedule, publish, edit, pin, unpublish or decline (horatio.posts).
    # Choosing Discord channels for them is managing connectors. Narrators neither
    # write nor propose announcements.
    TroupeAction.WRITE_POSTS: frozenset(_RUNNING),
    # Proposing a news story for the storytellers to publish or decline: a narrator
    # sees and edits only their own proposals (horatio.posts).
    TroupeAction.PROPOSE_NEWS: frozenset(_ALL_STAFF),
    # Seeing every blood bond the troupe keeps, recording drinks, entering and
    # breaking bonds, and saying which are known to their regnants (horatio.bonds).
    # Narrators, and players but for their own characters', never see them.
    TroupeAction.MANAGE_BONDS: frozenset(_RUNNING),
    # Keeping the troupe's boon ledger: registering, editing, trading, passing on,
    # settling and voiding boons, and reading every edit's changes (horatio.boons).
    TroupeAction.MANAGE_BOONS: frozenset(_RUNNING),
    # Writing the chronicle's Setting Style Document: its subtitle, teaser, scope,
    # themes, moods and storyteller notes (horatio.setting_style).
    TroupeAction.WRITE_SETTING: frozenset(_RUNNING),
    # Writing articles for the site-wide blog, naming the troupe (horatio.blog): any
    # member of staff of a troupe that isn't archived, narrators too. The custodian
    # publishes them.
    TroupeAction.WRITE_BLOG: frozenset(_ALL_STAFF),
    # Reading the troupe's settings and house rules as its staff keep them, on its
    # Settings and House rules tabs. The custodian reads them without custodian access
    # (`CUSTODIAN_UPKEEP`): its players read the most of them in its ruleset anyway.
    TroupeAction.READ_SETTINGS: frozenset(_RUNNING),
    # Putting a lasting condition on a character, and ending it; and seeing the hidden
    # ones, which narrators and players never do (horatio.lasting_conditions).
    TroupeAction.MANAGE_CONDITIONS: frozenset(_RUNNING),
    # Reading what players ask the storytellers at a game, claiming a request and
    # answering it, where the troupe has it on (horatio.game_requests): every member of
    # staff at the game, narrators too.
    TroupeAction.ANSWER_REQUESTS: frozenset(_ALL_STAFF),
    # Handing a player's request to another member of staff, such as a narrator: the
    # lead assigns the night's work, as the book's request form does (core p. 331).
    TroupeAction.HAND_ON_REQUESTS: frozenset(_LEAD),
    # Whether players can ask for private Discord conversations between characters, and
    # the limits; approving and refusing their requests; and stopping one player from
    # asking (horatio.conversations, #1465). Running staff ask on behalf of anyone.
    TroupeAction.MANAGE_CONVERSATIONS: frozenset(_STORYTELLERS),
    # Changing the sheet of a character being built for the troupe, as its player does,
    # until it asks to join (horatio.builds, #1677): never the rest of the character.
    TroupeAction.EDIT_BUILDS: frozenset(_RUNNING),
}

# What the custodian may do in any troupe that isn't archived without custodian access
# (#1320), as it gives no edge as a player.
CUSTODIAN_UPKEEP: frozenset[TroupeAction] = frozenset({TroupeAction.READ_SETTINGS})


def allows(role: Role | None, action: TroupeAction, *, is_custodian: bool = False) -> bool:
    """The policy itself, without the database. `is_custodian` is whether the custodian's
    powers count; for someone signed in, `may` asks `acting_as_custodian` for it."""
    return is_custodian or (role is not None and role in TROUPE_POLICY[action])


# --- acting as the custodian (#1213) --------------------------------------------------------

SWITCH_ON = "Switch on custodian access to do that."
_ACTING = "_horatio_acting"


@dataclass
class Acting:
    """How one request stands as the custodian's, kept on the signed-in custodian's User
    for the request (horatio.auth.deps): whether custodian access is on, and what used
    it, for horatio.auth.custodian_access to keep once the request is answered."""

    access_id: uuid.UUID | None
    # Whether a check let them through on the custodian's powers alone.
    used: bool = False
    # Where: the troupes, and the characters (whose troupes are worked out after).
    troupe_ids: set[uuid.UUID] = field(default_factory=set[uuid.UUID])
    character_ids: set[uuid.UUID] = field(default_factory=set[uuid.UUID])
    # Whether a check would have let them through had it been on.
    wanted: bool = False
    # Whether this is whoever the custodian views Horatio as (horatio.auth.viewing),
    # who never has the custodian's powers, upkeep included.
    viewed: bool = False


def set_acting(user: User, acting: Acting | None) -> None:
    setattr(user, _ACTING, acting)


def acting_of(user: User) -> Acting | None:
    found = getattr(user, _ACTING, None)
    return found if isinstance(found, Acting) else None


def acting_as_custodian(
    user: User | None, *where: Troupe | uuid.UUID | None, character: Character | None = None
) -> bool:
    """Whether this request has the custodian's powers: the account is the custodian's
    and they have custodian access switched on. Asked only once the person's own roles
    have not let them through, so a yes is a use of the powers: in the troupes `where`,
    or those `character` belongs to, if any."""
    if user is None or not user.is_custodian:
        return False
    acting = acting_of(user)
    if acting is None or acting.access_id is None:
        if acting is not None:
            acting.wanted = True
        return False
    acting.used = True
    for place in where:
        if place is not None:
            acting.troupe_ids.add(place.id if isinstance(place, Troupe) else place)
    if character is not None:
        acting.character_ids.add(character.id)
    return True


def custodian_upkeep(user: User | None) -> bool:
    """Whether this request has the custodian's upkeep powers (#1320): the account is the
    custodian's, with custodian access on or not, and isn't someone the custodian views
    Horatio as. For what gives no edge as a player, so it isn't a use of the powers."""
    if user is None or not user.is_custodian:
        return False
    acting = acting_of(user)
    return acting is None or not acting.viewed


def may(user: User, role: Role | None, action: TroupeAction, troupe: Troupe | None = None) -> bool:
    """Whether `user`, with `role` in `troupe`, may take `action`: as the policy says,
    or on the custodian's powers (their upkeep, for `CUSTODIAN_UPKEEP`)."""
    return (
        allows(role, action)
        or (action in CUSTODIAN_UPKEEP and custodian_upkeep(user))
        or acting_as_custodian(user, troupe)
    )


def open_to(user: User | None, troupe: Troupe) -> bool:
    """A troupe that isn't archived; an archived one only on the custodian's powers."""
    return troupe.archived_at is None or acting_as_custodian(user, troupe)


def troupe_role(db: Session, user: User, troupe: Troupe) -> Role | None:
    if troupe.lead_user_id == user.id:
        return Role.LEAD_STORYTELLER
    role = db.scalar(
        select(TroupeStaff.role).where(
            TroupeStaff.troupe_id == troupe.id, TroupeStaff.user_id == user.id
        )
    )
    return Role(role) if role else None


def require_troupe_action(db: Session, user: User, troupe: Troupe, action: TroupeAction) -> None:
    """Refuse with 403 unless `user` may take `action` in `troupe`. An archived
    troupe is closed to everything except the custodian."""
    if not open_to(user, troupe):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This troupe is archived.")
    if not may(user, troupe_role(db, user, troupe), action, troupe):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You cannot do that in this troupe.")


def require_custodian(user: User) -> None:
    """Refuse with 403 unless the custodian has custodian access on: for the site-wide
    work only they do that could give them an edge as a player."""
    if not acting_as_custodian(user):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            SWITCH_ON if user.is_custodian else "Only the custodian can do that.",
        )


def require_custodian_upkeep(user: User) -> None:
    """Refuse with 403 unless `user` is the custodian: for the site's upkeep, which needs
    no custodian access (`custodian_upkeep`)."""
    if not custodian_upkeep(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the custodian can do that.")


def can_view_character(db: Session, user: User, character: Character) -> bool:
    """A PC's player, the custodian, and the running staff of any troupe it currently
    belongs to (for an NPC, the troupe that keeps it)."""
    if character.kind == "pc" and character.player_id == user.id:
        return True
    running = [r.value for r in TROUPE_POLICY[TroupeAction.VIEW_MEMBER_CHARACTERS]]
    member_troupes = select(TroupeMembership.troupe_id).where(
        TroupeMembership.character_id == character.id, TroupeMembership.left_at.is_(None)
    )
    is_lead = exists().where(
        Troupe.id.in_(member_troupes), Troupe.lead_user_id == user.id, Troupe.archived_at.is_(None)
    )
    is_staff = exists().where(
        TroupeStaff.troupe_id.in_(member_troupes),
        TroupeStaff.user_id == user.id,
        TroupeStaff.role.in_(running),
    )
    return bool(db.scalar(select(is_lead | is_staff))) or acting_as_custodian(
        user, character=character
    )


def viewable_characters(user: User, *where: Troupe | uuid.UUID | None) -> ColumnElement[bool]:
    """The characters `user` can see, as `can_view_character` says, as a condition on
    Character: to list them, in the troupes `where` if the list is theirs."""
    if acting_as_custodian(user, *where):
        return true()
    running = [r.value for r in TROUPE_POLICY[TroupeAction.VIEW_MEMBER_CHARACTERS]]
    led = select(Troupe.id).where(Troupe.lead_user_id == user.id, Troupe.archived_at.is_(None))
    staffed = select(TroupeStaff.troupe_id).where(
        TroupeStaff.user_id == user.id, TroupeStaff.role.in_(running)
    )
    in_their_troupes = select(TroupeMembership.character_id).where(
        TroupeMembership.left_at.is_(None),
        or_(TroupeMembership.troupe_id.in_(led), TroupeMembership.troupe_id.in_(staffed)),
    )
    return or_(
        and_(Character.kind == "pc", Character.player_id == user.id),
        Character.id.in_(in_their_troupes),
    )


# --- NPCs assigned to narrators and players (#1341) ------------------------------------------

# What an NPC can be assigned to someone as (NpcAssignment.as_role).
AS_NARRATOR = "narrator"
AS_PLAYER = "player"


def still_assignable(db: Session, user: User, troupe: Troupe, as_role: str) -> bool:
    """Whether `user` is still what an NPC of `troupe` was assigned to them as: a narrator
    there, or, for a player, a member of it (`is_member`). Never in an archived troupe."""
    if troupe.archived_at is not None:
        return False
    role = troupe_role(db, user, troupe)
    if as_role == AS_NARRATOR:
        return role == Role.NARRATOR
    return role is not None or troupe.id in _plays_in(db, user.id)


def plays_npc(db: Session, user: User, character: Character) -> bool:
    """Whether the character is an NPC assigned to `user` (horatio.npc_assignments) who is
    still what it was assigned to them as: the one place the assignment opens anything."""
    if character.kind != "npc" or character.owner_troupe_id is None:
        return False
    as_role = db.scalar(
        select(NpcAssignment.as_role).where(
            NpcAssignment.character_id == character.id, NpcAssignment.user_id == user.id
        )
    )
    if as_role is None:
        return False
    troupe = db.get(Troupe, character.owner_troupe_id)
    return troupe is not None and still_assignable(db, user, troupe, as_role)


def can_play_character(db: Session, user: User, character: Character) -> bool:
    """Whoever sees the character (`can_view_character`), and the person an NPC is
    assigned to (`plays_npc`): to see its sheet and play it."""
    return can_view_character(db, user, character) or plays_npc(db, user, character)


def playable_character(db: Session, user: User, character_id: uuid.UUID) -> Character:
    """As `visible_character`, letting in the person the NPC is assigned to as well: for
    its sheet as a player sees one, and its Play View. 404 for anyone else."""
    character = db.get(Character, character_id)
    if character is None or not can_play_character(db, user, character):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such character.")
    return character


def assigned_only(db: Session, user: User, character: Character) -> bool:
    """Whether `user` sees the character only as the person it is assigned to, not as
    its player, staff or the custodian: they're shown what a player is, no more."""
    return not can_view_character(db, user, character) and plays_npc(db, user, character)


def is_staff_for(db: Session, user: User, character: Character) -> bool:
    """The custodian, and the running staff of a troupe the character belongs to
    now: those who see its sheet without being its player."""
    if character.kind == "pc" and character.player_id == user.id:
        # Its player may also be staff where it plays; check as if they were not.
        return _running_staff_of(db, user, character) or acting_as_custodian(
            user, character=character
        )
    return can_view_character(db, user, character)


def sees_home_court(db: Session, user: User, character: Character) -> bool:
    """Whether `user` sees, through the character, its home troupe's court: who holds
    the troupe's titles, who could be a patron there, who else is at its games. Its
    player and the home troupe's running staff do (for an NPC, the troupe that keeps
    it); the staff of a troupe it only visits see the character, not its home troupe
    (#1289)."""
    if character.kind == "pc" and character.player_id == user.id:
        return True
    home_id = character.home_troupe_id or character.owner_troupe_id
    home = db.get(Troupe, home_id) if home_id else None
    if home is None:
        return False
    return may(user, troupe_role(db, user, home), TroupeAction.VIEW_MEMBER_CHARACTERS, home)


def _running_staff_of(db: Session, user: User, character: Character) -> bool:
    troupe_ids = select(TroupeMembership.troupe_id).where(
        TroupeMembership.character_id == character.id, TroupeMembership.left_at.is_(None)
    )
    for troupe in db.scalars(select(Troupe).where(Troupe.id.in_(troupe_ids))):
        if troupe.archived_at is None and allows(
            troupe_role(db, user, troupe), TroupeAction.VIEW_MEMBER_CHARACTERS
        ):
            return True
    return False


def troupe_roles(
    db: Session, user: User, troupes: Sequence[Troupe]
) -> dict[uuid.UUID, Role | None]:
    """`troupe_role` for each of the troupes, asked of the database once."""
    staff = {
        troupe_id: Role(role)
        for troupe_id, role in db.execute(
            select(TroupeStaff.troupe_id, TroupeStaff.role).where(
                TroupeStaff.user_id == user.id,
                TroupeStaff.troupe_id.in_([t.id for t in troupes]),
            )
        )
    }
    return {
        t.id: Role.LEAD_STORYTELLER if t.lead_user_id == user.id else staff.get(t.id)
        for t in troupes
    }


def can_see_whos_who(db: Session, user: User, troupe: Troupe) -> bool:
    """A troupe's Who's Who is for its staff, and for every player with an active
    character in it, home or visiting (horatio.whos_who). It is never public."""
    return troupe.id in whos_who_troupes(db, user, [troupe])


def whos_who_troupes(
    db: Session,
    user: User,
    troupes: Sequence[Troupe],
    roles: dict[uuid.UUID, Role | None] | None = None,
) -> set[uuid.UUID]:
    """Those of the troupes whose Who's Who the user may see (`can_see_whos_who`),
    asked of the database at most twice, whatever their number. `roles` are their
    `troupe_roles`, if already known."""
    found = _whos_who_troupes(db, user, troupes, roles)
    if len(found) < len(troupes) and acting_as_custodian(
        user, *(t for t in troupes if t.id not in found)
    ):
        return {t.id for t in troupes}
    return found


def _whos_who_troupes(
    db: Session,
    user: User,
    troupes: Sequence[Troupe],
    roles: dict[uuid.UUID, Role | None] | None,
) -> set[uuid.UUID]:
    running = [t for t in troupes if t.archived_at is None]
    if not running:
        return set()
    if roles is None:
        roles = troupe_roles(db, user, running)
    staffed = {t.id for t in running if roles[t.id] is not None}
    others = [t.id for t in running if t.id not in staffed]
    if not others:
        return staffed
    playing = db.scalars(
        select(TroupeMembership.troupe_id)
        .join(Character, TroupeMembership.character_id == Character.id)
        .where(
            TroupeMembership.troupe_id.in_(others),
            TroupeMembership.left_at.is_(None),
            Character.kind == "pc",
            Character.player_id == user.id,
            Character.status == "active",
        )
    )
    return staffed | set(playing)


def is_member(db: Session, user: User, troupe: Troupe) -> bool:
    """A member of a troupe: on its staff, or the player of an active character in
    it, home or visiting; the same people as see its Who's Who. Never an archived
    troupe's, but for the custodian."""
    return troupe.id in whos_who_troupes(db, user, [troupe])


def member_troupe_ids(db: Session, user: User) -> set[uuid.UUID]:
    """The troupes, not archived, `user` is a member of. The custodian's are only
    the ones they lead, staff or play in, not every troupe."""
    staffed = db.scalars(
        select(Troupe.id).where(
            Troupe.archived_at.is_(None),
            or_(
                Troupe.lead_user_id == user.id,
                exists().where(TroupeStaff.troupe_id == Troupe.id, TroupeStaff.user_id == user.id),
            ),
        )
    )
    return set(staffed) | _plays_in(db, user.id)


def can_edit_character(db: Session, user: User, character: Character) -> bool:
    """A PC is edited only by its player; staff approve, they do not edit. An NPC is
    edited by the running staff of the troupe it belongs to (CONTEXT.md: NPC)."""
    if character.kind == "pc":
        return character.player_id == user.id
    troupe = db.get(Troupe, character.owner_troupe_id)
    return troupe is not None and may(
        user, troupe_role(db, user, troupe), TroupeAction.MANAGE_NPCS, troupe
    )


def builds_sheet(db: Session, user: User, character: Character) -> bool:
    """Whether `user` is running staff of the troupe the character is being built for
    (horatio.builds.built_for): they see and change its sheet, and nothing else of it.
    Not once it asks to join a troupe, is accepted or retired, is built for another, or
    the troupe is archived. Asks nothing of the custodian's powers."""
    if character.kind != "pc" or character.building_troupe_id is None:
        return False
    if character.home_troupe_id is not None or character.status != "active":
        return False
    troupe = db.get(Troupe, character.building_troupe_id)
    return (
        troupe is not None
        and troupe.archived_at is None
        and allows(troupe_role(db, user, troupe), TroupeAction.EDIT_BUILDS)
        and built_for(db, character) == troupe.id
    )


def can_change_sheet(db: Session, user: User, character: Character) -> bool:
    """Who changes a character's sheet (#1677): whoever edits the character
    (`can_edit_character`), and for a player's active character the running staff of the
    troupe it is being built for (`builds_sheet`) and the custodian with custodian access
    on. All by the same rules as its player. For the sheet alone: anything else asks
    `can_edit_character`."""
    if can_edit_character(db, user, character):
        return True
    if character.kind != "pc" or character.status != "active":
        return False
    return builds_sheet(db, user, character) or acting_as_custodian(
        user,
        character.building_troupe_id if character.home_troupe_id is None else None,
        character=character,
    )


SheetAccess = Literal["player", "build", "custodian"]


def sheet_access(db: Session, user: User, character: Character) -> SheetAccess | None:
    """As what `user` may change a player's character's sheet, for its page to say so and
    offer it: `can_change_sheet`, but looking only, so not a use of the custodian's
    powers. None if they may not, and for an NPC."""
    if character.kind != "pc":
        return None
    if character.player_id == user.id:
        return "player"
    if builds_sheet(db, user, character):
        return "build"
    acting = acting_of(user)
    if character.status == "active" and acting is not None and acting.access_id is not None:
        return "custodian"
    return None


def sheet_only(db: Session, user: User, character: Character) -> bool:
    """Whether `user` sees the character only as staff of the troupe it is being built
    for: its sheet, to change it, and nothing else (its other troupes, log, notes...).
    Looking only, as `sheet_access`."""
    if character.player_id == user.id or not builds_sheet(db, user, character):
        return False
    acting = acting_of(user)
    if acting is not None and acting.access_id is not None:
        return False
    return not _running_staff_of(db, user, character)


def sheet_character(db: Session, user: User, character_id: uuid.UUID) -> Character:
    """As `visible_character`, letting in the staff of the troupe it is being built for as
    well (`builds_sheet`): only for what changing a sheet reads."""
    character = db.get(Character, character_id)
    if character is not None and builds_sheet(db, user, character):
        return character
    return visible_character(db, user, character_id)


def can_delete_character(db: Session, user: User, character: Character) -> bool:
    """A PC is deleted only by its player. An NPC by its troupe's lead and storytellers,
    and the custodian with custodian access on (#1457); its assistant storytellers can
    only archive it."""
    if character.kind == "pc":
        return character.player_id == user.id
    troupe = db.get(Troupe, character.owner_troupe_id)
    return troupe is not None and may(
        user, troupe_role(db, user, troupe), TroupeAction.DELETE_NPCS, troupe
    )


def can_fill_in_detail(db: Session, user: User, character: Character) -> bool:
    """Who may fill in a trait held without its detail: a Crafts without its field, an
    unnamed Retainer, a Haunted from before it asked whom (#1433). Whoever edits the
    character (its player; an NPC's running staff), and the running staff of a player's
    character's home troupe, who give it traits by exception (horatio.trait_exceptions);
    before it has one, whoever changes its sheet (`can_change_sheet`). A detail already
    set changes only before acceptance (horatio.sheets.set_detail)."""
    if can_edit_character(db, user, character):
        return True
    if character.kind != "pc":
        return False
    if character.home_troupe_id is None:
        return can_change_sheet(db, user, character)
    home = db.get_one(Troupe, character.home_troupe_id)
    return open_to(user, home) and may(
        user, troupe_role(db, user, home), TroupeAction.APPROVE_CHANGES, home
    )


def can_change_leaving(db: Session, user: User, character: Character) -> bool:
    """Why a retired character left, and whether the Who's Who lists it, are its
    player's to say, and its home troupe's running staff's (horatio.leaving)."""
    if can_edit_character(db, user, character):
        return True
    home = db.get(Troupe, character.home_troupe_id) if character.home_troupe_id else None
    if home is not None and allows(troupe_role(db, user, home), TroupeAction.APPROVE_CHANGES):
        return True
    return acting_as_custodian(user, character=character)


def visible_character(db: Session, user: User, character_id: uuid.UUID) -> Character:
    """The character, or 404 if it does not exist or `user` may not see it, so
    that the API does not reveal which characters exist."""
    character = db.get(Character, character_id)
    if character is None or not can_view_character(db, user, character):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such character.")
    return character


def _plays_in(db: Session, player_id: uuid.UUID) -> set[uuid.UUID]:
    """The troupes, not archived, where `player_id` has an active character now, home
    or visiting."""
    return set(
        db.scalars(
            select(TroupeMembership.troupe_id)
            .join(Character, TroupeMembership.character_id == Character.id)
            .join(Troupe, TroupeMembership.troupe_id == Troupe.id)
            .where(
                TroupeMembership.left_at.is_(None),
                Character.kind == "pc",
                Character.player_id == player_id,
                Character.status == "active",
                Troupe.archived_at.is_(None),
            )
        )
    )


def can_see_lines_veils(db: Session, user: User, player: User) -> bool:
    """A player's lines and veils are never public. They see them themself, as do
    the custodian and the staff of every troupe they play in. Other players in those
    troupes see them only if the player shares them (horatio.lines_veils)."""
    if user.id == player.id:
        return True
    theirs = _plays_in(db, player.id)
    if not theirs:
        return acting_as_custodian(user)
    roles = [r.value for r in TROUPE_POLICY[TroupeAction.VIEW_LINES_VEILS]]
    staffs = exists().where(
        TroupeStaff.troupe_id.in_(theirs),
        TroupeStaff.user_id == user.id,
        TroupeStaff.role.in_(roles),
    )
    leads = exists().where(Troupe.id.in_(theirs), Troupe.lead_user_id == user.id)
    if db.scalar(select(staffs | leads)):
        return True
    if player.share_lines_veils and theirs & _plays_in(db, user.id):
        return True
    return acting_as_custodian(user, *theirs)


def lines_veils_shown_here(user: User, role: Role | None, player: User, troupe: Troupe) -> bool:
    """On the Who's Who of `troupe`, which `player` plays in, as someone who may see it
    with `role` there: staff always see their lines and veils, others only if they share."""
    return (
        user.id == player.id
        or player.share_lines_veils
        or may(user, role, TroupeAction.VIEW_LINES_VEILS, troupe)
    )


def can_read_backstory(db: Session, user: User, character: Character) -> bool:
    """A character's backstory: its player, the custodian, and the storytellers and
    assistant storytellers of its home troupe and of a troupe it asks to make its
    home; an NPC's, its troupe's. Never narrators, a visiting troupe's staff or other
    players (horatio.backstories)."""
    if character.kind == "pc" and character.player_id == user.id:
        return True
    if character.kind == "npc":
        troupe_ids = [character.owner_troupe_id]
    else:
        asking = select(Approval.troupe_id).where(
            Approval.character_id == character.id,
            Approval.kind == "home_troupe_change",
            Approval.status == "pending",
        )
        troupe_ids = [character.home_troupe_id, *db.scalars(asking)]
    for troupe in db.scalars(select(Troupe).where(Troupe.id.in_([t for t in troupe_ids if t]))):
        if troupe.archived_at is None and allows(
            troupe_role(db, user, troupe), TroupeAction.APPROVE_CHANGES
        ):
            return True
    return acting_as_custodian(user, character=character)
