import uuid
from collections.abc import Sequence
from datetime import datetime
from typing import Any, Literal

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from horatio import (
    audit,
    boons,
    catch_up_xp,
    closing,
    game_requests,
    handles,
    npc_assignments,
    pictures,
    play_status,
    play_tabs,
    preferences,
    sect_status,
    setting_notices,
    titles,
    troupe_abbreviations,
    troupe_renames,
    troupe_settings,
    troupe_zones,
    xp_range,
)
from horatio.api.routing import APIRouter
from horatio.api.troupe_profiles import Profile
from horatio.auth.deps import CurrentUser, DbSession
from horatio.map_dates import MOST_FADE
from horatio.models import (
    Character,
    NpcAssignment,
    Troupe,
    TroupeStaff,
    User,
)
from horatio.permissions import (
    Role,
    TroupeAction,
    acting_as_custodian,
    open_to,
    require_custodian,
    require_custodian_upkeep,
    require_troupe_action,
    troupe_roles,
    whos_who_troupes,
)

router = APIRouter(prefix="/troupes", tags=["troupes"])

STAFF_ROLES = (Role.STORYTELLER, Role.ASSISTANT_STORYTELLER, Role.NARRATOR)
# How the log says what status a troupe's badges print.
BADGE_STATUS_TEXT = {"all": "all status", "negative": "negative status only", "none": "no status"}


class TroupeOut(BaseModel):
    id: uuid.UUID
    name: str
    # What it goes by where its name won't fit (horatio.troupe_abbreviations): the
    # abbreviation its lead set, else the one made from its name, else its name; the
    # one its lead set, None for none; and what it goes by with none set.
    abbreviation: str
    abbreviation_set: str | None
    abbreviation_default: str
    # The names it went by before it was renamed, the latest first, for a search to
    # find it by (#1405); and the latest while its Overview says "Formerly …"
    # (horatio.troupe_renames), else None.
    former_names: list[str] = []
    formerly: str | None = None
    # Its time zone (horatio.troupe_zones), such as "America/New_York": the one its
    # staff chose, else its lead storyteller's, else UTC; the one they chose, None for
    # none; and its zone with none chosen.
    time_zone: str
    time_zone_set: str | None
    time_zone_default: str
    description: str
    lead_user_id: uuid.UUID
    archived: bool
    # Sects whose player characters may join; empty means any.
    allowed_sects: list[str]
    # Splats whose player characters may join and be built for it ("vampire",
    # "ghoul"); never empty.
    allowed_splats: list[str]
    # The usual XP for a game session and for completing a downtime.
    session_xp: int
    downtime_xp: int
    # The XP a character had when the chronicle began, and the troupe's XP floor
    # and ceiling now (horatio.xp_range).
    starting_xp: int
    xp_floor: int
    xp_ceiling: int
    # The optional New Character Incentive (MET: VTM p. 349), and what a new character
    # built for it starts with: the floor, or with the incentive on, the starting XP and
    # a quarter of the XP a character could have earned here (horatio.xp_range).
    new_character_incentive: bool = False
    new_character_xp: int = 0
    # Catch-up XP (horatio.catch_up_xp): extra XP on each award for a character well
    # below the XP ceiling. Off by default.
    catch_up: catch_up_xp.CatchUp = catch_up_xp.CatchUp()
    # House rule: the blood characters start a game with; None for full.
    starting_blood: int | None
    # House rule: how many days back influence lookups look, from their cycle's close.
    influence_lookback_days: int
    # House rule: what a diablerie does to a Lesser Generation or Thin Blooded flaw:
    # leave | remove | keep_xp (horatio.diablerie).
    diablerie_flaws: str
    # House option: Golconda Seekers hold the innate status Enlightened (Vol. 2, p. 267).
    golconda_enlightened: bool = False
    # House option: a dot of a rare discipline from a teacher takes two downtime actions
    # (MET: VtM core p. 113).
    rare_disciplines_two_actions: bool = False
    # Out-of-clan discipline dots need a teacher, who spends Willpower (MET: VtM core
    # p. 112); and the games and months before each returns.
    discipline_teachers: bool = True
    discipline_teacher_games: int = 2
    discipline_teacher_months: int = 1
    # House option: the troupe's NPCs choose specialisations from its lists, as its
    # player characters do (#1360).
    npcs_choose_from_lists: bool = False
    # Optional rule: Epic Stock NPCs, rated up to 10 (Vol. 2 p. 315); and the NPC kinds
    # played by Volume 2's rewrite of them, by key (#1382).
    stock_epic: bool = False
    vol2_npc_kinds: list[str] = []
    # Feeding (horatio.feeding): "book", tracked in downtimes, or "off", left out of
    # Horatio; and the optional rule Blood Resonance, played while it is tracked.
    feeding: Literal["off", "book"] = "book"
    feeding_resonance: bool = False
    # Feeding territories, and the Rack (which needs Blood Resonance), played while
    # feeding is tracked.
    feeding_territories: bool = False
    feeding_rack: bool = False
    # What the clan stored as "Assamite" is called here (horatio.clan_names): only
    # what is shown changes.
    assamite_name: Literal["Banu Haqim", "Assamite"] = "Banu Haqim"
    # Status on sheets (horatio.sect_status): "players" keep their own fleeting and
    # negative status, naming the patron, or only "staff" add and remove it.
    status_by: str
    # Titles on sheets (horatio.titles): "players" choose their characters' titles
    # from their sect's, or only "staff" give them.
    titles_by: str
    # House rule: each character's source of abiding status is chosen as it checks in
    # to a game, and fixed for the game (horatio.play_status).
    status_at_checkin: bool = False
    # What its game badges print (horatio.badges): the titles held here or not, and
    # the status carried into a game here: "all", "negative" only, or "none".
    badge_titles: bool
    badge_status: str
    # Its badges print each character's pronouns (never the player's).
    badge_pronouns: bool
    # Its Who's Who (horatio.whos_who) shows the negative status each character
    # carries into a game here.
    whos_who_negative: bool
    # Its players see its sire lines on the Who's Who (horatio.sire_lines).
    sire_lines_players: bool
    # Quests (horatio.quests): on or off, and the requests each character may make in
    # a downtime cycle.
    quests_enabled: bool
    quest_requests_per_cycle: int
    # Its staff can give items that expire (horatio.item_expiry).
    items_expire: bool = False
    # Downtime production (horatio.production): characters make items in downtime
    # through a Produce action, which staff approve.
    downtime_production: bool = False
    # Its players can ask the storytellers at a game, from the Play View
    # (horatio.game_requests, #1371).
    at_game_requests: bool = False
    # The Play View's tabs its players don't see (horatio.play_tabs); with all of
    # them off, it doesn't use the Play View.
    play_tabs_off: list[play_tabs.PlayTab] = []
    # A character's backstory must be approved here before it is accepted
    # (horatio.backstories).
    backstory_required: bool = False
    # Player Nominations (horatio.nominations): whether the troupe uses them, and
    # whether the caller reads its published ones (its staff and its players).
    player_nominations: bool = False
    nominations: bool = False
    # Remembrances (horatio.remembrances): whether the troupe uses them. The caller
    # reads its published months (above) while it uses either.
    remembrances: bool = False
    # Blood bonds (horatio.bonds): "off", not tracked; "staff", who record them; or
    # one of the player modes (#661), which work as "staff" until then.
    blood_bonds: Literal["off", "staff", "players_report", "players_manage"] = "off"
    # Boons (horatio.boons): whether the troupe keeps a boon ledger.
    boons: bool = False
    # What its players see of the ledger in the Play View (#686), and whether a boon's
    # creditor's player may mark it settled there.
    boon_players_see: Literal["intake", "owes", "owed"] = "intake"
    boon_players_settle: bool = False
    # The ledger judges the ban on no boons registered with the Harpy (#692).
    boons_judge_ban: bool = False
    # Boons its players report wait for review before they stand (#687).
    boon_review: bool = False
    # The kinds a player reports that go straight into the ledger all the same (#993).
    boon_auto_accept: list[Literal["trivial", "minor", "major", "blood", "life"]] = []
    # The Harpy's access to the ledger (#688): none, the review queue, or all of it.
    boon_harpy: Literal["none", "submissions", "full"] = "none"
    # The Harpy with the full ledger also reads its boon standings and statistics (#749).
    boon_harpy_standings: bool = False
    # The Harpy may give others access to the ledger (#689), and what the troupe calls
    # them.
    boon_talons: bool = False
    boon_talon_word: Literal["Lesser Harpies", "Talons"] = "Lesser Harpies"
    # The Harpy sees, in a boon's log, what their Lesser Harpies change (#992).
    boon_harpy_sees_talons: bool = True
    # The Harpy with the full ledger may export it (#987).
    boon_harpy_export: bool = False
    # The court over time (horatio.title_history): whether its players see it.
    court_history_players: bool = False
    # The chronicle timeline (horatio.chronicle): whether its players see it.
    chronicle_players: bool = False
    # Its news stories show on its maps where they happened (#1639; horatio.map_news),
    # each fading over so many days.
    map_news: bool = False
    map_news_days: int = 90
    # Its players may look back through its maps (#1640; horatio.map_past).
    map_past: bool = False
    # The caller may see its Who's Who: its staff, and the players of its characters.
    whos_who: bool
    # Its portrait (add "/48.webp", "/128.webp" or "/512.webp"), or None.
    portrait: str | None
    # Its banner, across the top of its page (add "/1500.webp" or "/750.webp"), or None.
    banner: str | None
    # Whether its profile shows to anyone, even people not signed in.
    public: bool
    # From its profile, for choosing a troupe: whether it is taking new players
    # (None says nothing either way), and where it plays, its venue's region or
    # else its setting's city ("" for neither).
    new_players: Literal["welcoming", "closed"] | None
    place: str
    # The caller's own role here, if any.
    my_role: Role | None
    # The caller's own active characters at home here, by name.
    my_characters: list[str]
    # How many of its NPCs are assigned to the caller to view and play (#1341): its
    # Roster shows them those alone.
    my_npcs: int = 0


class NewTroupe(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str = ""
    # The lead storyteller's handle.
    lead_handle: str
    # Its time zone to start with: the custodian's browser's, say. None for the
    # custodian's own (and with none, its lead's).
    time_zone: str | None = Field(default=None, max_length=64)


class TroupeChanges(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    # Its abbreviation (horatio.troupe_abbreviations), "" to go by the one made from its
    # name. Checked there, to say what it may be.
    abbreviation: str | None = Field(default=None, max_length=100)
    # Its time zone (horatio.troupe_zones), "" to use its lead storyteller's.
    time_zone: str | None = Field(default=None, max_length=64)
    description: str | None = None
    allowed_sects: list[str] | None = None
    allowed_splats: list[str] | None = None
    session_xp: int | None = Field(default=None, ge=0, le=100)
    downtime_xp: int | None = Field(default=None, ge=0, le=100)
    starting_xp: int | None = Field(default=None, ge=0, le=10000)
    new_character_incentive: bool | None = None
    catch_up: catch_up_xp.CatchUp | None = None
    status_by: Literal["players", "staff"] | None = None
    titles_by: Literal["players", "staff"] | None = None
    status_at_checkin: bool | None = None
    badge_titles: bool | None = None
    badge_status: Literal["all", "negative", "none"] | None = None
    badge_pronouns: bool | None = None
    whos_who_negative: bool | None = None
    sire_lines_players: bool | None = None
    court_history_players: bool | None = None
    chronicle_players: bool | None = None
    map_news: bool | None = None
    map_news_days: int | None = Field(default=None, ge=1, le=MOST_FADE)
    map_past: bool | None = None
    play_tabs_off: list[play_tabs.PlayTab] | None = None
    at_game_requests: bool | None = None


class NewLead(BaseModel):
    handle: str


class StaffMember(BaseModel):
    user_id: uuid.UUID
    display_name: str
    handle: str
    role: Role


class StaffAssignment(BaseModel):
    handle: str
    role: Role


class Reason(BaseModel):
    reason: str = Field(min_length=1, max_length=500)


class ClosingCharacter(BaseModel):
    character_id: uuid.UUID
    name: str
    # "NPC" for an NPC.
    player_name: str


class ClosingOut(BaseModel):
    """What archiving the troupe settles, or settled (horatio.closing)."""

    # Player characters it is home to, which are left with no home troupe.
    home: list[ClosingCharacter]
    # Player characters visiting it, whose visits end.
    visiting: list[ClosingCharacter]
    # Its NPCs, which stay with it.
    npcs: list[ClosingCharacter]
    # Its open downtime cycle, ended without being answered.
    cycle: str | None
    # Its own characters with a Play View game under way, which ends.
    games: list[ClosingCharacter]


class ArchivedCharacter(BaseModel):
    character_id: uuid.UUID
    name: str
    kind: str  # pc | npc
    player_id: uuid.UUID | None
    # "NPC" for an NPC.
    player_name: str
    # Its home troupe (or, for an NPC, its own troupe) was this one.
    home: bool
    # The troupe has let it go; otherwise it is still in it, waiting to be settled.
    left: bool


class ArchivedTroupeOut(BaseModel):
    id: uuid.UUID
    name: str
    archived_at: datetime
    # Who archived it, and why, from the audit log; None from before it said.
    archived_by_id: uuid.UUID | None
    archived_by_name: str | None
    reason: str | None
    lead_name: str
    # Its characters when it was archived; none without custodian access (#1320).
    characters: list[ArchivedCharacter]
    # Something is still to settle: it was archived before archiving settled it.
    unsettled: bool


def given_reason(body: Reason) -> str:
    reason = body.reason.strip()
    if not reason:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Give a reason.")
    return reason


def closing_out(db: DbSession, found: closing.Affected) -> ClosingOut:
    players = {
        u.id: u.display_name
        for u in db.scalars(
            select(User).where(User.id.in_([c.player_id for c in [*found.home, *found.visiting]]))
        )
    }

    def one(c: Character) -> ClosingCharacter:
        player = players[c.player_id] if c.kind == "pc" else "NPC"
        return ClosingCharacter(character_id=c.id, name=c.name, player_name=player)

    return ClosingOut(
        home=[one(c) for c in found.home],
        visiting=[one(c) for c in found.visiting],
        npcs=[one(c) for c in found.npcs],
        cycle=found.cycles[0].name if found.cycles else None,
        games=[one(c) for c in found.games],
    )


def troupe_out(db: DbSession, user: User, troupe: Troupe) -> TroupeOut:
    return troupes_out(db, user, [troupe])[0]


def troupes_out(db: DbSession, user: User, troupes: Sequence[Troupe]) -> list[TroupeOut]:
    """As `troupe_out` for each, asking the database a few times in all rather than
    a few times for each troupe: the list of troupes is asked for on many pages."""
    figures = xp_range.figures_of(db, troupes)
    roles = troupe_roles(db, user, troupes)
    whos_who = whos_who_troupes(db, user, troupes, roles)
    mine = home_characters(db, user, troupes)
    assigned = assigned_npcs(db, user, troupes)
    abbreviations = troupe_abbreviations.effective(db)
    zones = troupe_zones.names(db, troupes)
    former = troupe_renames.former_names(db, [t.id for t in troupes])
    return [
        one_out(
            t,
            abbreviations[t.id],
            zones[t.id],
            figures[t.id],
            roles[t.id],
            t.id in whos_who,
            mine.get(t.id, []),
            my_npcs=assigned.get(t.id, 0),
            former_names=former.get(t.id, []),
            reads_nominations=(t.player_nominations or t.remembrances)
            and (
                (t.archived_at is None and (roles[t.id] is not None or bool(mine.get(t.id))))
                or acting_as_custodian(user, t)
            ),
        )
        for t in troupes
    ]


def assigned_npcs(db: DbSession, user: User, troupes: Sequence[Troupe]) -> dict[uuid.UUID, int]:
    """How many NPCs of each troupe are assigned to the user and still theirs (#1341),
    asked of the database once but for the troupes where they hold any."""
    holding = set(
        db.scalars(
            select(NpcAssignment.troupe_id).where(
                NpcAssignment.user_id == user.id,
                NpcAssignment.troupe_id.in_([t.id for t in troupes]),
            )
        )
    )
    return {t.id: len(npc_assignments.held_in(db, user, t)) for t in troupes if t.id in holding}


def home_characters(
    db: DbSession, user: User, troupes: Sequence[Troupe]
) -> dict[uuid.UUID, list[str]]:
    """The names of the user's active player characters at home in each of the
    troupes, asked of the database once."""
    found: dict[uuid.UUID, list[str]] = {}
    for troupe_id, name in db.execute(
        select(Character.home_troupe_id, Character.name)
        .where(
            Character.player_id == user.id,
            Character.kind == "pc",
            Character.status == "active",
            Character.home_troupe_id.in_([t.id for t in troupes]),
        )
        .order_by(Character.name)
    ):
        if troupe_id is not None:
            found.setdefault(troupe_id, []).append(name)
    return found


def one_out(
    troupe: Troupe,
    goes_by: troupe_abbreviations.GoesBy,
    zones: troupe_zones.Zones,
    figures: xp_range.Figures,
    role: Role | None,
    whos_who: bool,
    my_characters: list[str],
    *,
    my_npcs: int = 0,
    former_names: Sequence[tuple[str, datetime]] = (),
    reads_nominations: bool = False,
) -> TroupeOut:
    profile = Profile.model_validate(troupe.profile)
    return TroupeOut(
        id=troupe.id,
        name=troupe.name,
        abbreviation=goes_by.abbreviation,
        abbreviation_set=troupe.abbreviation,
        abbreviation_default=goes_by.default,
        former_names=list(dict.fromkeys(n for n, _ in former_names if n != troupe.name)),
        formerly=troupe_renames.formerly(former_names),
        time_zone=zones.zone,
        time_zone_set=troupe.time_zone,
        time_zone_default=zones.default,
        description=troupe.description,
        lead_user_id=troupe.lead_user_id,
        archived=troupe.archived_at is not None,
        allowed_sects=troupe.allowed_sects,
        allowed_splats=troupe.allowed_splats,
        session_xp=troupe.session_xp,
        downtime_xp=troupe.downtime_xp,
        starting_xp=troupe.starting_xp,
        xp_floor=figures.floor,
        xp_ceiling=figures.ceiling,
        new_character_incentive=troupe.new_character_incentive,
        new_character_xp=xp_range.new_character_xp(troupe, figures),
        catch_up=catch_up_xp.setting(troupe),
        starting_blood=troupe.starting_blood,
        influence_lookback_days=troupe.influence_lookback_days,
        diablerie_flaws=troupe.diablerie_flaws,
        golconda_enlightened=troupe.golconda_enlightened,
        rare_disciplines_two_actions=troupe.rare_disciplines_two_actions,
        discipline_teachers=troupe.discipline_teachers,
        discipline_teacher_games=troupe.discipline_teacher_games,
        discipline_teacher_months=troupe.discipline_teacher_months,
        npcs_choose_from_lists=troupe.npcs_choose_from_lists,
        stock_epic=troupe.stock_epic,
        vol2_npc_kinds=list(troupe.vol2_npc_kinds),
        feeding=troupe.feeding,  # type: ignore[arg-type]  # checked by the database
        feeding_resonance=troupe.feeding_resonance,
        feeding_territories=troupe.feeding_territories,
        feeding_rack=troupe.feeding_rack,
        assamite_name=troupe.assamite_name,  # type: ignore[arg-type]  # checked by the database
        status_by=troupe.status_by,
        titles_by=troupe.titles_by,
        status_at_checkin=troupe.status_at_checkin,
        badge_titles=troupe.badge_titles,
        badge_status=troupe.badge_status,
        badge_pronouns=troupe.badge_pronouns,
        whos_who_negative=troupe.whos_who_negative,
        sire_lines_players=troupe.sire_lines_players,
        quests_enabled=troupe.quests_enabled,
        quest_requests_per_cycle=troupe.quest_requests_per_cycle,
        items_expire=troupe.items_expire,
        downtime_production=troupe.downtime_production,
        at_game_requests=troupe.at_game_requests,
        play_tabs_off=play_tabs.tabs_off(troupe.play_tabs_off),
        backstory_required=troupe.backstory_required,
        player_nominations=troupe.player_nominations,
        nominations=reads_nominations,
        remembrances=troupe.remembrances,
        blood_bonds=troupe.blood_bonds,  # type: ignore[arg-type]  # checked by the database
        boons=troupe.boons,
        boon_players_see=troupe.boon_players_see,  # type: ignore[arg-type]  # checked by the database
        boon_players_settle=troupe.boon_players_settle,
        boons_judge_ban=troupe.boons_judge_ban,
        boon_review=troupe.boon_review,
        boon_auto_accept=[k for k in boons.KINDS if k in troupe.boon_auto_accept],  # type: ignore[misc]  # one of boons.KINDS
        boon_harpy=troupe.boon_harpy,  # type: ignore[arg-type]  # checked by the database
        boon_harpy_standings=troupe.boon_harpy_standings,
        boon_talons=troupe.boon_talons,
        boon_talon_word=troupe.boon_talon_word,  # type: ignore[arg-type]  # checked by the database
        boon_harpy_sees_talons=troupe.boon_harpy_sees_talons,
        boon_harpy_export=troupe.boon_harpy_export,
        court_history_players=troupe.court_history_players,
        chronicle_players=troupe.chronicle_players,
        map_news=troupe.map_news,
        map_news_days=troupe.map_news_days,
        map_past=troupe.map_past,
        whos_who=whos_who,
        portrait=pictures.troupe_portrait_url(troupe.id, troupe.portrait_id),
        banner=pictures.banner_url(troupe.id, troupe.banner_id),
        public=troupe.public,
        new_players=profile.new_players,
        place=profile.venue.region or profile.setting.city,
        my_role=role,
        my_characters=my_characters,
        my_npcs=my_npcs,
    )


def staff_member(user: User, role: Role) -> StaffMember:
    return StaffMember(
        user_id=user.id, display_name=user.display_name, handle=user.handle, role=role
    )


def get_troupe(db: DbSession, troupe_id: uuid.UUID) -> Troupe:
    troupe = db.get(Troupe, troupe_id)
    if troupe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such troupe.")
    return troupe


def existing_user(db: DbSession, handle: str) -> User:
    """Whoever has the handle, or had it lately (horatio.handles)."""
    user = handles.holder(db, handle) if handle.strip() else None
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Nobody has the handle {handle.strip()}.")
    return user


@router.get("")
def list_troupes(db: DbSession, user: CurrentUser) -> list[TroupeOut]:
    """Every troupe still running. Players need to see them to ask to join."""
    troupes = db.scalars(select(Troupe).where(Troupe.archived_at.is_(None)).order_by(Troupe.name))
    return troupes_out(db, user, list(troupes))


@router.get("/archived")
def list_archived(db: DbSession, user: CurrentUser) -> list[ArchivedTroupeOut]:
    """The custodian's list of archived troupes, latest first: when, by whom and why. The
    characters each had are its contents, so only with custodian access on (#1320)."""
    require_custodian_upkeep(user)
    contents = acting_as_custodian(user)
    troupes = list(
        db.scalars(
            select(Troupe)
            .where(Troupe.archived_at.is_not(None))
            .order_by(Troupe.archived_at.desc())
        )
    )
    events = closing.archived_by(db, [t.id for t in troupes])
    found: list[ArchivedTroupeOut] = []
    for troupe in troupes:
        assert troupe.archived_at is not None
        event = events.get(troupe.id)
        actor = db.get(User, event.actor_id) if event and event.actor_id else None
        left = closing.affected(db, troupe)
        characters = []
        for character, home, gone in closing.at_archiving(db, troupe) if contents else []:
            player = db.get_one(User, character.player_id) if character.kind == "pc" else None
            characters.append(
                ArchivedCharacter(
                    character_id=character.id,
                    name=character.name,
                    kind=character.kind,
                    player_id=player.id if player else None,
                    player_name=player.display_name if player else "NPC",
                    home=home,
                    left=gone,
                )
            )
        found.append(
            ArchivedTroupeOut(
                id=troupe.id,
                name=troupe.name,
                archived_at=troupe.archived_at,
                archived_by_id=actor.id if actor else None,
                archived_by_name=actor.display_name if actor else None,
                reason=event.data.get("reason") if event else None,
                lead_name=db.get_one(User, troupe.lead_user_id).display_name,
                characters=characters,
                unsettled=bool(left.characters or left.cycles or left.games),
            )
        )
    return found


@router.post("", status_code=status.HTTP_201_CREATED)
def create_troupe(body: NewTroupe, db: DbSession, user: CurrentUser) -> TroupeOut:
    """The custodian sets up a troupe and names its lead storyteller."""
    require_custodian_upkeep(user)
    lead = existing_user(db, body.lead_handle)
    troupe = Troupe(
        name=body.name,
        description=body.description,
        lead_user_id=lead.id,
        # Whoever makes it, as a request keeps its requester's (#1211).
        time_zone=troupe_zones.checked(body.time_zone) or preferences.read(user).time_zone,
    )
    db.add(troupe)
    db.commit()
    return troupe_out(db, user, troupe)


def open_troupe(db: DbSession, user: CurrentUser, troupe_id: uuid.UUID) -> Troupe:
    """The troupe, or a 404 as if there were none: an archived one is the custodian's alone."""
    troupe = get_troupe(db, troupe_id)
    if not open_to(user, troupe):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such troupe.")
    return troupe


@router.get("/{troupe_id}")
def read_troupe(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> TroupeOut:
    return troupe_out(db, user, open_troupe(db, user, troupe_id))


@router.patch("/{troupe_id}")
def change_troupe(
    troupe_id: uuid.UUID, body: TroupeChanges, db: DbSession, user: CurrentUser
) -> TroupeOut:
    # Each change asks its own permission below; one that changes nothing asks none, and
    # is still answered with the troupe.
    troupe = open_troupe(db, user, troupe_id)
    if body.name is not None:
        require_troupe_action(db, user, troupe, TroupeAction.RENAME)
        troupe_renames.rename(db, user, troupe, body.name)
    if body.abbreviation is not None:
        # Whoever may rename the troupe (#1153).
        require_troupe_action(db, user, troupe, TroupeAction.RENAME)
        troupe_abbreviations.set_abbreviation(db, user, troupe, body.abbreviation)
    if body.time_zone is not None:
        # Like the troupe's other settings, its storytellers' (#1211).
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        troupe_zones.set_zone(db, user, troupe, body.time_zone)
    if body.description is not None:
        require_troupe_action(db, user, troupe, TroupeAction.EDIT_DESCRIPTION)
        troupe.description = body.description
    if body.allowed_sects is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        troupe_settings.set_sects(db, user, troupe, body.allowed_sects)
    if body.allowed_splats is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        troupe_settings.set_splats(db, user, troupe, body.allowed_splats)
    if body.session_xp is not None or body.downtime_xp is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        if body.session_xp is not None:
            troupe.session_xp = body.session_xp
        if body.downtime_xp is not None:
            troupe.downtime_xp = body.downtime_xp
        audit.record(
            db,
            user,
            "troupe.xp_defaults",
            troupe_id=troupe.id,
            session_xp=troupe.session_xp,
            downtime_xp=troupe.downtime_xp,
        )
    if body.status_by is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        troupe.status_by = body.status_by
        audit.record(
            db,
            user,
            "troupe.status_by",
            troupe_id=troupe.id,
            setting=sect_status.SETTING_TEXT[body.status_by],
        )
    if body.titles_by is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        troupe.titles_by = body.titles_by
        audit.record(
            db,
            user,
            "troupe.titles_by",
            troupe_id=troupe.id,
            setting=titles.SETTING_TEXT[body.titles_by],
        )
    if body.status_at_checkin is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        if body.status_at_checkin != troupe.status_at_checkin:
            troupe.status_at_checkin = body.status_at_checkin
            audit.record(
                db,
                user,
                "troupe.status_at_checkin",
                troupe_id=troupe.id,
                setting=play_status.CHECKIN_TEXT[body.status_at_checkin],
            )
    if body.badge_titles is not None or body.badge_status is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        if body.badge_titles is not None:
            troupe.badge_titles = body.badge_titles
        if body.badge_status is not None:
            troupe.badge_status = body.badge_status
        audit.record(
            db,
            user,
            "troupe.badges",
            troupe_id=troupe.id,
            titles="titles" if troupe.badge_titles else "no titles",
            status=BADGE_STATUS_TEXT[troupe.badge_status],
        )
    if body.badge_pronouns is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        if body.badge_pronouns != troupe.badge_pronouns:
            troupe.badge_pronouns = body.badge_pronouns
            audit.record(
                db,
                user,
                "troupe.badge_pronouns",
                troupe_id=troupe.id,
                pronouns="character pronouns" if body.badge_pronouns else "no pronouns",
            )
    if body.whos_who_negative is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        if body.whos_who_negative != troupe.whos_who_negative:
            troupe.whos_who_negative = body.whos_who_negative
            audit.record(
                db,
                user,
                "troupe.whos_who",
                troupe_id=troupe.id,
                status="negative status" if body.whos_who_negative else "no sect status",
            )
    if body.sire_lines_players is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        if body.sire_lines_players != troupe.sire_lines_players:
            troupe.sire_lines_players = body.sire_lines_players
            audit.record(
                db,
                user,
                "troupe.sire_lines",
                troupe_id=troupe.id,
                shown="its players" if body.sire_lines_players else "only its staff",
            )
    if body.court_history_players is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        if body.court_history_players != troupe.court_history_players:
            troupe.court_history_players = body.court_history_players
            audit.record(
                db,
                user,
                "troupe.court_history",
                troupe_id=troupe.id,
                who="players and staff" if body.court_history_players else "staff only",
            )
    if body.chronicle_players is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        if body.chronicle_players != troupe.chronicle_players:
            troupe.chronicle_players = body.chronicle_players
            audit.record(
                db,
                user,
                "troupe.chronicle",
                troupe_id=troupe.id,
                who="players and staff" if body.chronicle_players else "staff only",
            )
    if body.map_news is not None or body.map_news_days is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        was = (troupe.map_news, troupe.map_news_days)
        if body.map_news is not None:
            troupe.map_news = body.map_news
        if body.map_news_days is not None:
            troupe.map_news_days = body.map_news_days
        if was != (troupe.map_news, troupe.map_news_days):
            days = "1 day" if troupe.map_news_days == 1 else f"{troupe.map_news_days} days"
            audit.record(
                db,
                user,
                "troupe.map_news",
                troupe_id=troupe.id,
                setting=f"{'on' if troupe.map_news else 'off'}, fading over {days}",
            )
    if body.map_past is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        if body.map_past != troupe.map_past:
            troupe.map_past = body.map_past
            audit.record(
                db,
                user,
                "troupe.map_past",
                troupe_id=troupe.id,
                who="players and staff" if body.map_past else "staff only",
            )
    if body.at_game_requests is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        game_requests.set_on(db, user, troupe, body.at_game_requests)
    if body.play_tabs_off is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        play_tabs.set_tabs_off(db, user, troupe, body.play_tabs_off)
    if body.starting_xp is not None:
        # The floor and ceiling both start from it, so both move with it.
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        troupe.starting_xp = body.starting_xp
        audit.record(
            db, user, "troupe.starting_xp", troupe_id=troupe.id, starting_xp=troupe.starting_xp
        )
    if body.new_character_incentive is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        if body.new_character_incentive != troupe.new_character_incentive:
            troupe.new_character_incentive = body.new_character_incentive
            audit.record(
                db,
                user,
                "troupe.new_character_incentive",
                troupe_id=troupe.id,
                state="switched on" if body.new_character_incentive else "switched off",
            )
            setting_notices.changed(
                db,
                user,
                troupe,
                [
                    "the New Character Incentive "
                    + ("switched on" if body.new_character_incentive else "switched off")
                ],
            )
    if body.catch_up is not None:
        require_troupe_action(db, user, troupe, TroupeAction.MANAGE_HOUSE_RULES)
        catch_up_xp.set_setting(db, user, troupe, body.catch_up)
    db.commit()
    return troupe_out(db, user, troupe)


@router.get("/{troupe_id}/closing")
def preview_closing(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> ClosingOut:
    """What archiving the troupe would settle; for an archived one, what is left to."""
    troupe = get_troupe(db, troupe_id)
    require_troupe_action(db, user, troupe, TroupeAction.ARCHIVE)
    return closing_out(db, closing.affected(db, troupe))


@router.post("/{troupe_id}/archive")
def archive_troupe(
    troupe_id: uuid.UUID, body: Reason, db: DbSession, user: CurrentUser
) -> ClosingOut:
    """Deleting a troupe archives it: closed to use, history kept. What it held is
    settled first (horatio.closing), and everyone affected is told."""
    troupe = get_troupe(db, troupe_id)
    require_troupe_action(db, user, troupe, TroupeAction.ARCHIVE)
    reason = given_reason(body)
    found = closing.archive(db, user, troupe, reason)
    out = closing_out(db, found)
    db.commit()
    return out


@router.post("/{troupe_id}/settle")
def settle_archived(
    troupe_id: uuid.UUID, body: Reason, db: DbSession, user: CurrentUser
) -> ClosingOut:
    """The custodian settles a troupe archived before archiving settled anything."""
    require_custodian_upkeep(user)
    troupe = get_troupe(db, troupe_id)
    reason = given_reason(body)
    found = closing.settle_archived(db, user, troupe, reason)
    out = closing_out(db, found)
    db.commit()
    return out


@router.post("/{troupe_id}/reopen")
def reopen_troupe(
    troupe_id: uuid.UUID, body: Reason, db: DbSession, user: CurrentUser
) -> TroupeOut:
    """The custodian reopens an archived troupe. Its characters do not come back."""
    require_custodian_upkeep(user)
    troupe = get_troupe(db, troupe_id)
    reason = given_reason(body)
    closing.reopen(db, user, troupe, reason)
    db.commit()
    return troupe_out(db, user, troupe)


@router.put("/{troupe_id}/lead")
def appoint_lead(
    troupe_id: uuid.UUID, body: NewLead, db: DbSession, user: CurrentUser
) -> TroupeOut:
    """The custodian appoints a troupe's lead storyteller. The one they replace leaves
    the staff: a lead who is suspended or stepping down shouldn't keep a role without
    anyone choosing it, and the Staff tab can add them back."""
    require_custodian(user)
    troupe = get_troupe(db, troupe_id)
    lead = existing_user(db, body.handle)
    former = db.get_one(User, troupe.lead_user_id)
    # The lead is never also listed as ordinary staff.
    staff_row = db.scalar(
        select(TroupeStaff).where(
            TroupeStaff.troupe_id == troupe.id, TroupeStaff.user_id == lead.id
        )
    )
    if staff_row is not None:
        db.delete(staff_row)
    troupe.lead_user_id = lead.id
    replacing: dict[str, Any] = (
        {"kind": "replacing", "former": former.display_name} if former.id != lead.id else {}
    )
    audit.record(
        db,
        user,
        "troupe.lead_appointed",
        troupe_id=troupe.id,
        member=lead.display_name,
        **replacing,
    )
    # A narrator made lead holds no NPC as a narrator any longer (#1341).
    npc_assignments.settle(db, user, [lead.id, former.id], [troupe.id])
    db.commit()
    return troupe_out(db, user, troupe)


@router.get("/{troupe_id}/staff")
def list_staff(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> list[StaffMember]:
    troupe = get_troupe(db, troupe_id)
    require_troupe_action(db, user, troupe, TroupeAction.VIEW_STAFF)
    lead = db.get_one(User, troupe.lead_user_id)
    staff = db.execute(
        select(User, TroupeStaff.role)
        .join(TroupeStaff, TroupeStaff.user_id == User.id)
        .where(TroupeStaff.troupe_id == troupe.id)
        .order_by(User.display_name)
    )
    return [staff_member(lead, Role.LEAD_STORYTELLER)] + [
        staff_member(u, Role(role)) for u, role in staff
    ]


@router.put("/{troupe_id}/staff")
def assign_staff(
    troupe_id: uuid.UUID, body: StaffAssignment, db: DbSession, user: CurrentUser
) -> StaffMember:
    """Add someone to the staff, or change their role."""
    troupe = get_troupe(db, troupe_id)
    require_troupe_action(db, user, troupe, TroupeAction.MANAGE_STAFF)
    if body.role not in STAFF_ROLES:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "The lead storyteller is appointed by the custodian.",
        )
    member = existing_user(db, body.handle)
    if member.id == troupe.lead_user_id:
        raise HTTPException(status.HTTP_409_CONFLICT, "That person is the lead storyteller.")
    row = db.scalar(
        select(TroupeStaff).where(
            TroupeStaff.troupe_id == troupe.id, TroupeStaff.user_id == member.id
        )
    )
    if row is None:
        row = TroupeStaff(troupe_id=troupe.id, user_id=member.id, role=body.role)
        db.add(row)
    else:
        row.role = body.role
    audit.record(
        db,
        user,
        "staff.assigned",
        troupe_id=troupe.id,
        member=member.display_name,
        role=body.role.value.replace("_", " "),
    )
    # A narrator given another role holds no NPC as a narrator any longer (#1341).
    npc_assignments.settle(db, user, [member.id], [troupe.id])
    db.commit()
    return staff_member(member, body.role)


@router.delete("/{troupe_id}/staff/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_staff(
    troupe_id: uuid.UUID, user_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> None:
    troupe = get_troupe(db, troupe_id)
    require_troupe_action(db, user, troupe, TroupeAction.MANAGE_STAFF)
    row = db.scalar(
        select(TroupeStaff).where(
            TroupeStaff.troupe_id == troupe.id, TroupeStaff.user_id == user_id
        )
    )
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That person is not on the staff.")
    member = db.get_one(User, user_id)
    db.delete(row)
    audit.record(db, user, "staff.removed", troupe_id=troupe.id, member=member.display_name)
    # Nor one removed from the staff (#1341).
    npc_assignments.settle(db, user, [member.id], [troupe.id])
    db.commit()
