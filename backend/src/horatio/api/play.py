"""The Play View: a living sheet for a game, where blood, Willpower, health and
limited uses are spent tap by tap (horatio.play). The character's player and
the staff who can see the sheet use it alike; each tap says who made it."""

import uuid
from collections.abc import Mapping
from dataclasses import asdict
from datetime import UTC, datetime
from typing import Annotated, Any, Literal, Self

from fastapi import HTTPException, status
from pydantic import BaseModel, Field, StringConstraints, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import (
    audit,
    bond_effects,
    bonds,
    domitors,
    embrace,
    equipment,
    fights,
    flaw_upkeep,
    flaws_in_play,
    house_traits,
    influence_log,
    lasting_conditions,
    lowered_backgrounds,
    npcs,
    play,
    play_effects,
    play_influence,
    play_notepads,
    play_on_others,
    play_status,
    play_tabs,
    quest_runs,
    reference,
    request_cache,
    sect_status,
    sheets,
    teaching,
    venues,
    vinculum,
)
from horatio.api.downtime_effects import BackgroundNowOut, background_changes
from horatio.api.downtimes import staff_troupe
from horatio.api.equipment import EquipmentModifierOut, modifier_out
from horatio.api.influence import InfluenceStandingOut, standing_out
from horatio.api.lines_veils import LinesVeils, lines_veils_of
from horatio.api.npcs import NpcNumbersOut, PanelsOut, StockNpcOut, numbers_out, stock_out
from horatio.api.play_status import PlayStatusOut, StatusChoiceIn, play_status_out
from horatio.api.retainers import IdentityOut, RetainerOut, identities_out, listed
from horatio.api.roster import roster
from horatio.api.routing import APIRouter
from horatio.api.rules import WeaknessOut, weakness_of
from horatio.api.sect_status import StatusIn
from horatio.api.troupe_equipment import EquipmentItemOut, Reader
from horatio.api.venues import GameVenueOut, venue_out
from horatio.auth.deps import CurrentUser, DbSession
from horatio.auth.viewing import read_only
from horatio.influence import InfluenceType
from horatio.models import (
    Character,
    InfluenceEntry,
    PlayCounter,
    PlayEvent,
    PlayGame,
    PoolModifier,
    SceneCharacter,
    SceneFight,
    SceneFightCard,
    Troupe,
    User,
)
from horatio.permissions import (
    TroupeAction,
    assigned_only,
    can_see_lines_veils,
    can_view_character,
    playable_character,
    require_troupe_action,
    sees_home_court,
)
from horatio.pool_modifiers import ModifierOut, modifiers_out
from horatio.rules.feeding import clan_family
from horatio.rules.model import TraitChangeData
from horatio.rules.npc_kinds import kind_name
from horatio.rules.splats import own_in_clan
from horatio.vinculum import VinculumLine

router = APIRouter(tags=["play"])

# Shown in the rest of the sheet; health and Willpower are trackers, and
# specialties go in brackets after their trait. The clan, archetype and sect are
# listed for the page's subheader, which shows them instead of the Sheet tab.
NOT_LISTED = frozenset({"health_levels", "willpower_sources"})


class Tracker(BaseModel):
    value: int
    most: int
    # Where a game starts it.
    start: int


class HealthLevel(BaseModel):
    name: str
    boxes: int


class Health(BaseModel):
    levels: list[HealthLevel]
    # Boxes marked, in the order they were: "normal" or "aggravated".
    marks: list[str]
    # A Stamina focus spares a character the Incapacitated penalty (p. 285).
    stamina_focus: bool


class Morality(BaseModel):
    name: str
    value: int
    rating: int


class TemporaryDerangement(BaseModel):
    # Its tracker in taps: "derangement:<id>".
    key: str
    name: str
    source: str
    # Held now; one removed is kept for the old logs.
    held: bool


class WeaknessDerangement(BaseModel):
    """A derangement a clan weakness gives, as named with the clan (issue #1218)."""

    # "Phobia: water"; "" until it is named.
    name: str
    # "Malkavian weakness".
    source: str


class Derangements(Tracker):
    """Derangement traits and the derangements behind them, which Reset leaves as
    they are (horatio.play). The Play View shows them for a character with the
    Derangement flaw, a clan weakness's derangement or a temporary derangement held,
    and while any are marked."""

    # The fewest the character can have: 1 for a Malkavian.
    least: int
    # The Derangement flaws on the sheet, by their detail.
    flaws: list[str]
    # Those its clan weaknesses give: the Malkavian's, the Ravnos's Compulsion. Sent
    # while a switch lifts the weakness too; the Play View leaves them out then.
    weakness: list[WeaknessDerangement] = []
    # Those added on the Play View, oldest first.
    temporary: list[TemporaryDerangement]


class TemporaryDerangementIn(BaseModel):
    """A temporary derangement a tap adds."""

    name: str = Field(min_length=1, max_length=80)
    # Where it came from: "Voice of Madness", a quest's consequence.
    source: str = Field(default="", max_length=120)


class ItemTapIn(BaseModel):
    """Giving or discarding an item ("item:<id>", −1; horatio.equipment)."""

    # The character it goes to; None discards it.
    to_character_id: uuid.UUID | None = None
    # As the device's log names them until the server has the tap; the server
    # names them from its own records.
    item_name: str = Field(default="", max_length=200)
    to_name: str = Field(default="", max_length=200)


class OnOtherIn(BaseModel):
    """A power used on another character in the home troupe (a note tap, issue #823;
    horatio.play_on_others)."""

    character_id: uuid.UUID
    # The power, as the reference names it: "Fleshcraft".
    power: str = Field(min_length=1, max_length=200)
    # A switch used on them (`target` "other" or "any"), by its key, with what was picked.
    switch: str | None = Field(default=None, max_length=200)
    options: list[Annotated[str, StringConstraints(max_length=200)]] = Field(
        default=[], max_length=10
    )
    # Or a use's label, for one that changes their trackers: "Heal 1 normal".
    use: str | None = Field(default=None, max_length=200)
    # As the device's log names them until the server has the tap.
    character_name: str = Field(default="", max_length=200)

    def use_of(self) -> play_on_others.Use:
        return play_on_others.Use(
            character_id=self.character_id,
            power=self.power,
            switch=self.switch,
            options=tuple(self.options),
            use=self.use,
        )


class ExpendableOut(BaseModel):
    key: str
    name: str
    detail: str
    # The sheet's category ("Backgrounds", "Merits"), or "Counters" for the player's own.
    group: str
    uses: int
    left: int
    counter_id: uuid.UUID | None
    # Influences: its type. Spending a use logs it in the troupe's influence log.
    influence: InfluenceType | None = None
    # Influence spent at earlier games that no downtime cycle has taken off yet:
    # `uses` is already that much lower, as the month has one pool.
    owed: int = 0


class ChargeOut(reference.Counter):
    """A power's charges, points or stack at this game (issue #826)."""

    value: int


class RetainerTrackOut(BaseModel):
    """One Retainer's health levels and (a ghoul's) Blood at this game, tapped as
    "<key>/health" and "<key>/blood" (horatio.play)."""

    key: str
    name: str
    health: Tracker
    blood: Tracker | None
    # An animal (issue #854): Beast's Vigor moves damage onto animal ghouls only.
    animal: bool = False
    # The keys it had before it was named, saved or removed, for taps made under them
    # (#1585, #1592).
    was: list[str] = []


class MemberTrackOut(Tracker):
    # "track:<id>".
    key: str
    name: str


class StockMemberOut(BaseModel):
    """One member of a group of Stock NPCs at this game (issue #1056), tapped as
    "member:<n>/health", "member:<n>/blood" and "member:<n>/struck". Its health
    levels are the stat block's; with every one marked, or struck off by hand, it is
    out of the fight (MET: VTM p. 490)."""

    number: int
    # "Member 2".
    name: str
    # Its levels marked, in the order they were: "normal" or "aggravated".
    marks: list[str]
    # Its kind's resource, in Blood's place.
    blood: Tracker
    # Struck off by hand (issue #1075): fled, surrendered or gone, with levels left.
    struck: bool = False
    # Its Willpower, where staff gave the group some (#1691).
    willpower: Tracker | None = None
    # The extra tracks staff gave the group, tapped as "member:<n>/<key>".
    tracks: list[MemberTrackOut] = []


class AllyOut(BaseModel):
    """One ally a power can call up at this game (issue #827), out or not: tapped as
    "<key>" to call it up or dismiss it, "<key>/health" and "<key>/blood" while out."""

    key: str
    name: str
    out: bool
    # Its place among the allies called up, from 1; 0 while not out.
    order: int = 0
    # None for one with no health levels (Shadow Twin, immune to Physical harm).
    health: Tracker | None
    blood: Tracker | None


class SummonOut(BaseModel):
    """What a power can call up (issue #827), and the allies it can have out at once."""

    key: str
    name: str
    origin: str
    page: str
    note: str
    most: int
    allies: list[AllyOut]


class InfluenceSpendOut(BaseModel):
    """What an influence spend logged, for the game's log."""

    entry_id: uuid.UUID
    # The entry's short id in the troupe's influence log: E12, UW7.
    short_id: str
    type: InfluenceType
    specialization: str
    action_key: str | None
    # "5: No Party Crashers"; None while it needs details.
    action: str | None
    purpose: str
    times: int
    needs_details: bool
    # Staff have changed it in the troupe's log since it was spent.
    changed_by_staff: bool


class LogEntryOut(BaseModel):
    # The id the device gave the tap.
    id: uuid.UUID
    kind: str
    tracker: str
    amount: int
    damage: str | None
    before: int | None
    after: int | None
    text: str
    note: str
    happened_at: datetime
    actor_name: str
    # Made by someone other than the character's player.
    by_staff: bool
    undone: bool
    # For an undo, the tap it undid.
    undoes: uuid.UUID | None
    # Influence spent: what the troupe's influence log has for it.
    influence: InfluenceSpendOut | None = None
    # Retainer upkeep the night began with (horatio.retainer_upkeep), which the
    # Undo button leaves alone: a correction is a tap like any other.
    upkeep: bool = False


class PickOptionOut(BaseModel):
    """A quality the player can pick for a power each use (issue #599), with what it
    does to the pools while the power is on."""

    name: str
    # What it does at the table: "+3 defence against firearms, +1 against the rest".
    play: str
    page: str | None
    modifiers: list[EquipmentModifierOut]


class OptionPicksOut(BaseModel):
    """What is picked for one of a power's own options while it is picked (issue
    #876): Bonecraft's Body Weaponry, a weapon whose qualities the player chooses by
    the weapon rules (core p. 169), counted as an equipped item's while it is."""

    # The option's own switch, "Bonecraft/Body Weaponry": a pick tap names it.
    key: str
    # The option, as the power's `picked` names it.
    name: str
    count: int
    options: list[PickOptionOut]
    picked: list[str] = []


class PowerOut(reference.Switch):
    """A form or power the character has, and whether it is on in this game."""

    on: bool
    # For a power with `picks`: what can be picked, and what is, in the order picked.
    options: list[PickOptionOut] = []
    picked: list[str] = []
    # For its own options that have picks of their own (issue #876).
    option_picks: list[OptionPicksOut] = []
    # For a power with `qualities`: those it gives every time it is on (#820).
    fixed: list[PickOptionOut] = []
    # Its place in the order those on were switched on (1 for the first), so the
    # Play View knows which form goes first past the limit; 0 while off.
    turned_on: int = 0
    # A kept switch that changes the normal form only, on while a form is: what it
    # does is paused until the form ends (issue #822).
    paused: bool = False
    # For a kept switch on: when its effect began (horatio.play_effects).
    since: datetime | None = None
    # Here only for an effect another character's power left on this one (issue
    # #823): it can't be switched from here.
    foreign: bool = False


class PlayEffectOut(BaseModel):
    """An effect on the character that lasts until undone (issue #822): kept through
    Reset until it is turned off."""

    id: uuid.UUID
    key: str
    # The switch's name: "Heart of Darkness: heart removed".
    name: str
    since: datetime
    # Who used it, and from which character when it isn't this one (issue #823).
    started_by: str
    source_character_name: str | None = None
    # Paused while a form is on: it changes the normal form only.
    paused: bool = False
    # What was picked for it (issue #821).
    options: list[str] = []
    # For one from another character's power (issue #823): when its target
    # acknowledged it, or disputed it to staff, and why.
    acknowledged_at: datetime | None = None
    disputed_at: datetime | None = None
    dispute_note: str = ""


class EffectMadeOut(BaseModel):
    """An effect this character's power left on another, still on (issue #823), which
    its player can end."""

    id: uuid.UUID
    character_id: uuid.UUID
    character_name: str
    name: str
    options: list[str] = []
    since: datetime
    acknowledged_at: datetime | None = None
    disputed_at: datetime | None = None
    dispute_note: str = ""


class PlayTargetOut(BaseModel):
    """A character a power can be used on: of the user's home troupe (issue #823)."""

    id: uuid.UUID
    name: str
    kind: str


class PlayItemOut(BaseModel):
    """An item the character holds, to equip at a game (issue #306)."""

    id: uuid.UUID
    name: str
    kind: str
    # Hands it takes, for a weapon.
    hands: int | None
    # What its qualities do to the pools while it is equipped.
    modifiers: list[EquipmentModifierOut]


class GameOut(BaseModel):
    id: uuid.UUID
    number: int
    started_at: datetime
    ended_at: datetime | None
    ended_by: str | None
    taps: int
    notes: int


class PlayConditionOut(BaseModel):
    """A lasting condition on the character (horatio.lasting_conditions), for the
    Tracker: what it is and does, and when it ends."""

    id: uuid.UUID
    name: str
    effect: str
    source: str
    page: str
    flaw: str | None
    lasts: str
    standing: str


class VitaeOut(BaseModel):
    """A ghoul's Blood beside its vitae, which is `blood` (MET: VtM core p. 297): `pool`
    in all, the rest human Blood, which cannot be spent. Vitae refills only by
    drinking it ("drank" taps); without a drink for `days` days, the ghoul ages 10
    years a day."""

    pool: int
    human: int
    # Human Blood as the game started.
    human_start: int
    last_drank_at: datetime | None
    days: int


class PlayTrait(BaseModel):
    category: str
    category_name: str
    group: str
    name: str
    detail: str
    rating: int | None
    # Its specialties, from the categories that specialise it.
    specialties: list[str]
    # What it does and the book page, from the rules, as the sheet's catalogue has them.
    description: str | None = None
    page_reference: str | None = None
    # The player's note on it: what a custom archetype means for the character.
    note: str = ""
    # For a clan: its in-clan disciplines, as they are for the character; and the merit
    # that sets them in place of the clan's, with its page (Infernal Acolyte).
    in_clan: list[str] | None = None
    in_clan_from: str | None = None
    in_clan_page: str | None = None
    # For a clan: its weakness and page, as the character's troupe plays it; with no
    # troupe, for one that varies by troupe, each it may be (horatio.clan_weaknesses).
    weakness: str | None = None
    weakness_page: str | None = None
    weaknesses: list[WeaknessOut] | None = None
    # A troupe's own merit or flaw: "House merit of Night Court", shown with a ★.
    house: str | None = None
    # What its effects do, in words: shown under its description.
    house_summary: str | None = None
    # The home troupe's own wording for it (horatio.book_traits), in Markdown, added to
    # the book's summary or in its place; "" for none.
    wording: str = ""
    wording_mode: Literal["added", "replaces"] = "added"
    # The traits that give it, when it is given: a focus from Azhi Dahaka (issue #598).
    granted_by: list[str] = []


class FightLine(BaseModel):
    """A fight the character is in, in a scene its staff are running (issue #1369):
    the turn and round, and its part in the round, for its player to know when they're
    up. Not the scene, or anyone else in it."""

    # The fight's own id: a new fight is a new combat, for what is once a combat (a
    # focus's free combat maneuver, #1370).
    id: uuid.UUID
    turn: int
    round: int
    round_name: str
    # It has actions in this round.
    acts: bool
    acted: bool
    holding: bool
    # +5 initiative from a hold, for the next round it acts in: this one, if `acts`.
    bonus: bool


class NotepadOut(BaseModel):
    """A player's notepad on the Pools tab (horatio.play_notepads): text of their own,
    which never changes a pool."""

    text: str
    # Whether the reader writes it: its player. The staff who see the sheet read it.
    writes: bool
    # When it was last saved; None before its first save.
    saved_at: datetime | None = None


class NotepadIn(BaseModel):
    text: str = Field(max_length=play_notepads.MAX_LENGTH)


class BeastFromOut(BaseModel):
    """Beast traits a flaw gave as the night began (Conspicuous Consumption)."""

    name: str
    page: str | None
    traits: int


class PlayView(BaseModel):
    character_id: uuid.UUID
    character_name: str
    player_name: str
    kind: str
    # An NPC's form: "sheeted", or "stock" for a Stock NPC, whose Play View is its
    # own, simpler one (issue #215). None for a PC.
    npc_form: Literal["sheeted", "stock"] | None = None
    # A Stock NPC's stat block, with its kind's rules; None for anyone else. Staff's
    # notes are left out for the person it is assigned to.
    stock: StockNpcOut | None = None
    # The caller plays it as an NPC assigned to them (#1341), not as its staff.
    assigned_to_you: bool = False
    # What an NPC carries, each item with what it does, for its Scene card: a Stock
    # NPC's (#1043), for its Play View too, and a sheeted NPC's (#1326). Kept with the
    # Play View, so a scene kept on a phone has them with no signal. A Stock NPC's test
    # pool stays rating × 2 whatever it holds. Empty for a PC, whose items are the
    # Equipment tab's.
    stock_items: list[EquipmentItemOut] = []
    # A group of Stock NPCs' members (issue #1056), each with its own health and
    # resource, which its `health` and `blood` are not; empty for anyone else, and
    # for a single Stock NPC. Which member carries what is in `stock`.
    stock_members: list[StockMemberOut] = []
    # An NPC's numbers, with Horatio's beside those staff set, and its notes beside
    # health (#1691); None for a PC. The trackers here have them counted already; its
    # extra tracks are in `expendables`, or on each member of a group.
    numbers: NpcNumbersOut | None = None
    # A sheeted NPC's kind and its name (a custom kind's own), for the badge and
    # rules card; None for a PC.
    npc_kind: str | None = None
    npc_kind_name: str | None = None
    # The panels this character has: a mortal or a werewolf has no Beast, Humanity,
    # Generation or frenzy (horatio.rules.npc_kinds.Panels). A PC has them all.
    panels: PanelsOut = PanelsOut(
        beast=True, frenzy=True, morality=True, generation=True, feed=True
    )
    # What the character is (horatio.rules.splats.Splat).
    splat: str = "vampire"
    clan: str | None
    sect: str | None
    # The Generation background's rating, and the generation it gives: 12 for the
    # 12th (None without a dot, or thin-blooded).
    generation: int
    generation_number: int | None = None
    blood_per_turn: int
    # What `blood` is: Blood, a ghoul's Vitae, or a Stock NPC's kind's resource (Rage).
    blood_name: str = "Blood"
    # The Herd background's rating: feeding at a game takes 5 minutes for that
    # much blood, rather than 15 for 2 (MET: VtM core, p. 102).
    herd: int = 0
    blood: Tracker
    # A ghoul's human Blood; its `blood` is its vitae. None for a vampire.
    vitae: VitaeOut | None = None
    # The most Blood with nothing switched on (Blood of Potency raises it).
    blood_usual: int = 0
    # Blood started at half: the character fed short last downtime.
    half_blood: bool = False
    willpower: Tracker
    # Willpower out teaching that rest does not bring back yet (horatio.teaching), or
    # held by an Epic quest (horatio.quest_runs), in words: "1 Willpower out teaching
    # Firearms 2 to Elmer: back after 2 more games".
    willpower_lent: str | None = None
    health: Health
    morality: Morality | None
    beast: Tracker
    # The Beast traits its flaws gave as the night began, counted in `beast`.
    beast_from: list[BeastFromOut] = []
    derangements: Derangements
    expendables: list[ExpendableOut]
    # Each Retainer's health and Blood (its pool and the rest are in the reference).
    retainers: list[RetainerTrackOut] = []
    # The allies its powers can call up, and those out at this game (issue #827).
    summons: list[SummonOut] = []
    # Powers' charges, points and stacks (issue #826), tapped as their `key`.
    charges: list[ChargeOut] = []
    # Forms and powers in use (issue #200): those the sheet has, on or off. The
    # health tracker gains the wound levels of those on, after the sheet's own in
    # each category; `blood_per_turn` and `blood_usual` are without them.
    powers: list[PowerOut] = []
    # How many forms it can be in at once: one (core p. 114), two with Ravenous
    # Conglomeration (Vol. 2 p. 249, issue #597), less one while a kept effect that
    # counts as one is on.
    forms: int = 1
    # Effects that last until undone (issue #822), kept through Reset: what is on
    # the character now, oldest first.
    effects: list[PlayEffectOut] = []
    # Effects its powers have left on other characters, still on (issue #823).
    effects_made: list[EffectMadeOut] = []
    # Lasting conditions staff put on it that its player sees (horatio.lasting_conditions),
    # on now, oldest first; never a hidden one, whoever looks.
    conditions: list[PlayConditionOut] = []
    # The items it holds, and those equipped, in the order they were (issue #306):
    # like what is switched on, kept from game to game.
    equipment: list[PlayItemOut] = []
    equipped: list[uuid.UUID] = []
    # What the character can do with each type of influence it has, for the
    # details of a spend. Empty when there is no troupe to log spends in.
    influence: list[InfluenceStandingOut] = []
    # Its sect status at the game (horatio.play_status); None for a character with
    # none, as its sect has no status rules or it has no sect.
    status: PlayStatusOut | None = None
    # The fight it is in, if staff are running one in a scene it is in; the latest
    # started, if it is in more than one.
    fight: FightLine | None = None
    # What its flaws do at a game beyond a pool: damage to itself, dearer healing, the
    # retests it can't take, and reminders (horatio.flaws_in_play).
    flaws: flaws_in_play.FlawsInPlay = flaws_in_play.FlawsInPlay()
    # The game now; None before the character's first tap.
    game: GameOut | None
    # Where the scheduled game it checked in to is held, for the night's line
    # (horatio.venues, #1379); None for a game not begun by a check-in, or nowhere
    # set. And whether it has taken its Beast trait off there already, at a Soothing
    # Elysium.
    venue: GameVenueOut | None = None
    soothed: bool = False
    # The game's log, newest first.
    log: list[LogEntryOut]
    # A PC's notepad, for its player and the staff who see its sheet (#1410); None for
    # an NPC, which has none.
    notepad: NotepadOut | None = None
    # The tabs it shows (horatio.play_tabs): its troupe's, every one on an NPC, none
    # for a PC whose troupe doesn't use the Play View for players. Status shows only
    # with `status` too.
    tabs: list[play_tabs.PlayTab] = list(play_tabs.PLAY_TABS)


class InfluenceDetailsIn(BaseModel):
    """What an influence spend was for (horatio.play_influence)."""

    # The action's key in the troupe's rules, such as "no_party_crashers".
    action: str = Field(min_length=1, max_length=80)
    # One of the character's own specialisations of the type, or none.
    specialization: str = Field(default="", max_length=120)
    purpose: str = Field(default="", max_length=300)

    def details(self) -> play_influence.Details:
        return play_influence.Details(
            action=self.action, specialization=self.specialization, purpose=self.purpose
        )


class TapIn(BaseModel):
    """One tap, as the device made it."""

    # Made on the device, so a tap sent twice is recorded once.
    id: uuid.UUID
    happened_at: datetime
    # The game it was made in; by default the game now.
    game_id: uuid.UUID | None = None
    kind: Literal["change", "note", "undo"]
    tracker: str = Field(default="", max_length=200)
    amount: int = Field(default=0, ge=-50, le=50)
    damage: Literal["normal", "aggravated"] | None = None
    note: str = Field(default="", max_length=300)
    undoes: uuid.UUID | None = None
    # Spending Influences: the action's details. Left out when the player skips
    # them; the spend is logged all the same, as needing details.
    influence: InfluenceDetailsIn | None = None
    # Adding a temporary derangement ("derangement:<id>", +1) for the first time:
    # its name and where it came from.
    derangement: TemporaryDerangementIn | None = None
    # Giving or discarding an item ("item:<id>", −1).
    equipment: ItemTapIn | None = None
    # A power used on another character (a note, issue #823).
    on_other: OnOtherIn | None = None

    @model_validator(mode="after")
    def complete(self) -> Self:
        if self.kind == "change":
            if not play.known_tracker(self.tracker) or self.amount == 0:
                raise ValueError("A change names what changed and by how much.")
            if self.tracker.startswith(equipment.ITEM) and self.amount != -1:
                raise ValueError("An item is given or discarded once.")
            if self.tracker.startswith(equipment.USE) and self.amount != -1:
                raise ValueError("An item's uses are used one at a time.")
            if play.marked(self.tracker) and self.damage is None:
                raise ValueError("Health changes say whether the damage is normal or aggravated.")
        if self.kind == "note" and not self.note.strip():
            raise ValueError("A note needs some words.")
        if self.kind == "undo" and self.undoes is None:
            raise ValueError("An undo names the tap it undoes.")
        if self.on_other is not None:
            if self.kind != "note":
                raise ValueError("A power used on another character is a note.")
            if (self.on_other.switch is None) == (self.on_other.use is None):
                raise ValueError("Say whether it is a switch or a use.")
        return self


class Taps(BaseModel):
    taps: list[TapIn] = Field(max_length=500)


class ResetIn(BaseModel):
    # The game the person meant to end. If someone has already reset it, nothing
    # is reset twice.
    game_id: uuid.UUID | None = None


class CounterIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    uses: int = Field(ge=1, le=99)


# Which pools a modifier changes: every pool, every attack, every defence, the
# pools made on an attribute, or one pool by its key.
POOLS_PATTERN = r"^(all|attack|defense|Physical|Social|Mental|pool:[\w' :-]+)$"
Pools = Annotated[str, StringConstraints(pattern=POOLS_PATTERN)]


class ModifierIn(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    amount: int = Field(ge=-9, le=9)
    pools: Pools
    when: str = Field(default="", max_length=80)
    on: bool = True

    @model_validator(mode="after")
    def not_nothing(self) -> Self:
        if self.amount == 0:
            raise ValueError("A modifier needs an amount other than 0.")
        return self


class ModifierChange(BaseModel):
    """Whatever of a modifier is changing; the rest stays."""

    label: str | None = Field(default=None, min_length=1, max_length=80)
    amount: int | None = Field(default=None, ge=-9, le=9)
    pools: Pools | None = None
    when: str | None = Field(default=None, max_length=80)
    on: bool | None = None

    @model_validator(mode="after")
    def not_nothing(self) -> Self:
        if self.amount == 0:
            raise ValueError("A modifier needs an amount other than 0.")
        return self


class TroupePlayEntry(BaseModel):
    character_id: uuid.UUID
    character_name: str
    player_name: str
    kind: str
    home: bool
    game_number: int | None
    taps: int
    last_tap_at: datetime | None
    blood: Tracker
    # A ghoul's human Blood beside its vitae (`blood`); None for a vampire.
    human_blood: int | None = None
    willpower: Tracker
    health_marked: int
    health_boxes: int
    # The player's lines and veils, as the roster shows them to staff.
    lines_veils: LinesVeils | None = None
    # Whether it has a Play View: a PC's troupe may not use one for players; an NPC
    # always has one (horatio.play_tabs).
    play_view: bool = True
    # Effects on it that last until undone (issue #822): "Heart of Darkness: heart
    # removed", so staff can see them.
    effects: list[str] = []


class TroupeReset(BaseModel):
    # Characters whose game was ended; those with no taps had nothing to reset.
    reset: int


def names(db: Session, ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    if not ids:
        return {}
    rows = db.execute(select(User.id, User.display_name).where(User.id.in_(ids)))
    return {user_id: name for user_id, name in rows}


def game_out(db: Session, game: PlayGame, events: list[PlayEvent]) -> GameOut:
    return GameOut(
        id=game.id,
        number=game.number,
        started_at=game.started_at,
        ended_at=game.ended_at,
        ended_by=names(db, {game.ended_by_id}).get(game.ended_by_id) if game.ended_by_id else None,
        taps=sum(1 for e in events if e.kind == "change"),
        notes=sum(1 for e in events if e.note),
    )


def log_out(
    db: Session, character: Character, limits: play.Limits, events: list[PlayEvent]
) -> list[LogEntryOut]:
    """The taps newest first, each as it changed things when it was made."""
    by_id = {e.id: e for e in events}
    undone = {e.undoes_id for e in events if e.kind == "undo"}
    actors = names(db, {e.actor_id for e in events})
    spends = spends_out(db, play_influence.entries(db, by_id))
    # What switching a form or power also did: "out of flight form".
    said = play.replay(limits, events).said

    def target(event: PlayEvent) -> PlayEvent | None:
        return by_id.get(event.undoes_id) if event.undoes_id else None

    return [
        LogEntryOut(
            id=event.client_id,
            kind=event.kind,
            tracker=event.tracker,
            amount=event.amount,
            damage=event.damage,
            before=event.before,
            after=event.after,
            text=spend.text
            if (spend := spends.get(event.id))
            else play.describe(
                event,
                limits,
                by_id.get(event.undoes_id) if event.undoes_id else None,
                said.get(event.id, ()),
            ),
            note=event.note,
            happened_at=event.happened_at,
            actor_name=actors.get(event.actor_id, "Someone"),
            by_staff=not (character.kind == "pc" and event.actor_id == character.player_id),
            undone=event.id in undone,
            undoes=undid.client_id if (undid := target(event)) else None,
            influence=spend.out if (spend := spends.get(event.id)) else None,
            upkeep=event.upkeep is not None,
        )
        for event in reversed(play.in_order(events))
    ]


class Spend(BaseModel):
    text: str
    out: InfluenceSpendOut


def spends_out(db: Session, entries: dict[uuid.UUID, InfluenceEntry]) -> dict[uuid.UUID, Spend]:
    """Each influence spend's log entry, by its tap's id, and how the log reads it."""
    staff = play_influence.changed_by_staff(db, entries.values())
    rules = {t: influence_log.troupe_rules(db, t) for t in {e.troupe_id for e in entries.values()}}
    found: dict[uuid.UUID, Spend] = {}
    for event_id, entry in entries.items():
        action = (
            None
            if entry.action_key is None
            else influence_log.action_label(rules[entry.troupe_id], entry)
        )
        found[event_id] = Spend(
            text=play_influence.text(entry, action),
            out=InfluenceSpendOut(
                entry_id=entry.id,
                short_id=influence_log.short_id(entry),
                type=entry.type,  # type: ignore[arg-type]  # checked by the database
                specialization=entry.specialization,
                action_key=entry.action_key,
                action=action,
                purpose=entry.purpose,
                times=entry.times,
                needs_details=entry.needs_details,
                changed_by_staff=entry.id in staff,
            ),
        )
    return found


def wording_of(change: TraitChangeData | None) -> dict[str, Any]:
    """A trait's house wording as a PlayTrait carries it, if the troupe gave it some."""
    if change is None or not change.wording:
        return {}
    return {"wording": change.wording, "wording_mode": change.wording_mode}


def sheet_traits(db: Session, character: Character) -> list[PlayTrait]:
    rules = sheets.rules_for(db, character)
    rule_set = rules.rule_set
    changes = rules.trait_changes
    rows = sheets.sheet_rows(db, character)
    specialties: dict[tuple[str, str], list[str]] = {}
    for row in rows:
        parent = rule_set.categories.get(row.category.key)
        if parent is not None and parent.specializes:
            key = (parent.specializes["category"], parent.specializes["name"])
            specialties.setdefault(key, []).append(row.trait.detail or row.definition.name)
    house = house_traits.marks(db, [r.definition.id for r in rows if r.definition.troupe_id])
    granted = [r for r in rows if r.trait.granted_rating]
    granting = sheets.sheet_effects(db, character).sources if granted else {}
    own = own_in_clan(rules, [r.as_rules_trait() for r in rows])
    troupe_id = sheets.rules_troupe(character)
    troupe = db.get(Troupe, troupe_id) if troupe_id is not None else None
    return [
        PlayTrait(
            category=row.category.key,
            category_name=row.category.name,
            group=rule_set.categories[row.category.key].group,
            name=row.definition.name,
            detail=row.trait.detail,
            rating=row.trait.rating,
            specialties=specialties.get((row.category.key, row.definition.name), []),
            description=row.definition.description,
            page_reference=house[row.definition.id].page
            if row.definition.id in house
            else row.definition.page_reference,
            note=row.trait.note,
            **(
                {
                    **weakness_of(rule_set, row.definition.name, troupe),
                    "in_clan": list(own.names),
                    "in_clan_from": own.source,
                    "in_clan_page": own.page,
                }
                if row.category.key == "clan"
                else {"in_clan": row.definition.properties.get("in_clan")}
            ),
            house=house[row.definition.id].label if row.definition.id in house else None,
            house_summary=house[row.definition.id].summary or None
            if row.definition.id in house
            else None,
            **wording_of(changes.get((row.category.key, row.definition.name))),
            granted_by=granting.get(row.key, []) if row.trait.granted_rating else [],
        )
        for row in rows
        if row.category.key in rule_set.categories
        and row.category.key not in NOT_LISTED
        and not rule_set.categories[row.category.key].specializes
    ]


def held_willpower_text(db: Session, character: Character) -> str | None:
    """Willpower rest doesn't bring back, in words: out teaching, or held by an Epic
    quest (The Burden of Heroism, horatio.quest_runs)."""
    parts = (teaching.lent_text(db, character), quest_runs.willpower_held_text(db, character))
    return "; ".join(p for p in parts if p) or None


def vitae_out(
    db: Session, character: Character, limits: play.Limits, state: dict[str, Any]
) -> VitaeOut | None:
    if limits.vitae is None:
        return None
    return VitaeOut(
        pool=limits.vitae.pool,
        human=state.get("human", limits.human_start()),
        human_start=limits.human_start(),
        last_drank_at=play.last_drank(db, character),
        days=limits.vitae.days,
    )


def effects_out(
    db: Session, character: Character, limits: play.Limits, paused: set[str]
) -> list[PlayEffectOut]:
    """The effects on the character now that last until undone (issue #822)."""
    found = play_effects.on_character(db, character)
    who = names(db, {e.started_by_id for e in found})
    sources = {
        e.id: db.get_one(Character, e.source_character_id).name
        if e.source_character_id is not None
        else e.source_name
        for e in found
        if e.source_character_id != character.id
    }
    out: list[PlayEffectOut] = []
    for e in found:
        switch = limits.switch(e.key)
        out.append(
            PlayEffectOut(
                id=e.id,
                key=e.key,
                name=switch.name if switch is not None else e.key,
                since=e.started_at,
                started_by=who.get(e.started_by_id, ""),
                source_character_name=sources.get(e.id),
                paused=e.key in paused,
                options=play_effects.top(e.options),
                acknowledged_at=e.acknowledged_at,
                disputed_at=e.disputed_at,
                dispute_note=e.dispute_note,
            )
        )
    return out


def effects_made_out(db: Session, character: Character) -> list[EffectMadeOut]:
    """The effects this character's powers have left on others (issue #823)."""
    out: list[EffectMadeOut] = []
    for e in play_on_others.made_by(db, character):
        on = db.get_one(Character, e.character_id)
        switch = reference.switch_for(e.key)
        out.append(
            EffectMadeOut(
                id=e.id,
                character_id=on.id,
                character_name=on.name,
                name=switch[0].name if switch else e.key,
                options=play_effects.top(e.options),
                since=e.started_at,
                acknowledged_at=e.acknowledged_at,
                disputed_at=e.disputed_at,
                dispute_note=e.dispute_note,
            )
        )
    return out


def conditions_out(db: Session, character: Character) -> list[PlayConditionOut]:
    """The shown conditions on the character now, oldest first."""
    return [
        PlayConditionOut(
            id=row.id,
            name=row.name,
            effect=row.effect,
            source=row.source,
            page=row.page,
            flaw=row.flaw,
            lasts=lasting_conditions.lasts_text(row),
            standing=found.text,
        )
        for row, found in reversed(lasting_conditions.current(db, character, hidden=False))
    ]


def summons_out(limits: play.Limits, state: Mapping[str, Any]) -> list[SummonOut]:
    """Each summon the character has, with its allies, out or not, as the game stands."""
    out: list[str] = state.get("allies", [])
    uses: Mapping[str, int] = state["uses"]

    def track(key: str, most: int) -> Tracker | None:
        return Tracker(value=uses.get(key, most), most=most, start=most) if most else None

    slots = limits.ally_slots()
    return [
        SummonOut(
            key=s.key,
            name=s.name,
            origin=s.origin,
            page=s.page,
            note=s.note,
            most=s.most,
            allies=[
                AllyOut(
                    key=a.key,
                    name=a.name,
                    out=a.key in out,
                    order=out.index(a.key) + 1 if a.key in out else 0,
                    health=track(f"{a.key}/health", s.health),
                    blood=track(f"{a.key}/blood", s.blood),
                )
                for a in slots
                if a.summon.key == s.key
            ],
        )
        for s in limits.summons
    ]


def stock_items(db: Session, character: Character) -> list[EquipmentItemOut]:
    """An NPC's items, Stock or sheeted, weapons and the rest alike, as a printed
    sheet has them: no staff note, and no changes from here."""
    if character.kind != "npc":
        return []
    reader = Reader(db, None)
    return [reader.item(item, character) for item in equipment.items_of(db, character)]


def fight_line(db: Session, character: Character, rows: list[sheets.SheetRow]) -> FightLine | None:
    fight = db.scalar(
        select(SceneFight)
        .join(SceneCharacter, SceneCharacter.scene_id == SceneFight.scene_id)
        .where(SceneCharacter.character_id == character.id)
        .order_by(SceneFight.created_at.desc(), SceneFight.id.desc())
        .limit(1)
    )
    if fight is None:
        return None
    card = db.scalar(
        select(SceneFightCard).where(
            SceneFightCard.fight_id == fight.id, SceneFightCard.character_id == character.id
        )
    )
    rounds = (
        card.celerity_rounds
        if card is not None and card.celerity_rounds is not None
        else fights.sheet_celerity_rounds(
            (r.category.key, r.definition.name, r.trait.rating) for r in rows
        )
    )
    return FightLine(
        id=fight.id,
        turn=fight.turn,
        round=fight.round,
        round_name=fights.round_name(fight.round),
        acts=fights.acts_in(fight.round, rounds),
        acted=card is not None and card.acted,
        holding=card is not None and card.holding,
        bonus=card is not None and card.bonus,
    )


def play_view(db: Session, character: Character, viewer: User | None = None) -> PlayView:
    game = play.current_game(db, character)
    limits = play.limits(db, character, game)
    events = play.game_events(db, game) if game else []
    state = play.replay(limits, events).state
    rows = sheets.sheet_rows(db, character)
    # Herd staff have lowered feeds as its lowered rating (#1373).
    lowered = lowered_backgrounds.lowered_by(db, character)
    paused = limits.paused(state["on"])
    since = {k.key: k.since for k in limits.kept}

    def one(category: str) -> str | None:
        return next((r.definition.name for r in rows if r.category.key == category), None)

    assigned = viewer is not None and assigned_only(db, viewer, character)
    night = venues.night_of(db, character, game)
    stock = stock_out(db, character) if character.npc_form == "stock" else None
    if stock is not None and assigned:
        stock = stock.model_copy(update={"notes": ""})

    return PlayView(
        character_id=character.id,
        character_name=character.name,
        player_name=(
            db.get_one(User, character.player_id).display_name if character.kind == "pc" else "NPC"
        ),
        kind=character.kind,
        npc_form=character.npc_form,  # type: ignore[arg-type]  # checked by the database
        stock=stock,
        assigned_to_you=assigned,
        stock_items=stock_items(db, character),
        numbers=numbers_out(limits.numbers) if limits.numbers else None,
        stock_members=[
            StockMemberOut(
                number=n,
                name=limits.own.member_name(n),
                willpower=Tracker(
                    value=state["uses"].get(
                        play.member_key(n, "willpower"), limits.member_willpower
                    ),
                    most=limits.member_willpower,
                    start=limits.member_willpower,
                )
                if limits.member_willpower
                else None,
                tracks=[
                    MemberTrackOut(
                        key=npcs.track_key(t.id),
                        name=t.name,
                        value=state["uses"].get(play.member_key(n, npcs.track_key(t.id)), t.boxes),
                        most=t.boxes,
                        start=t.boxes,
                    )
                    for t in limits.tracks
                ],
                marks=state["members"].get(str(n), []),
                blood=Tracker(
                    value=state["uses"].get(play.member_key(n, "blood"), limits.starting_blood),
                    most=limits.blood,
                    start=limits.starting_blood,
                ),
                struck=state["uses"].get(play.member_key(n, "struck"), 0) > 0,
            )
            for n in range(1, limits.members + 1)
        ],
        npc_kind=character.npc_kind,
        npc_kind_name=kind_name(character.npc_kind, character.npc_custom_kind),
        panels=PanelsOut(**asdict(limits.panels)),
        splat=character.splat,
        clan=one("clan"),
        sect=one("sect"),
        generation=limits.generation,
        generation_number=embrace.generation_of(rows) if limits.generation else None,
        blood_per_turn=limits.blood_per_turn,
        blood_name=limits.blood_name,
        herd=max(
            (
                lowered_backgrounds.rating_now(
                    r.trait.rating or 0, lowered.get(("Herd", r.trait.detail or ""), 0)
                )
                for r in rows
                if r.category.key == "backgrounds" and r.definition.name == "Herd"
            ),
            default=0,
        ),
        blood=Tracker(
            value=state["blood"], most=limits.blood_most(state["on"]), start=limits.starting_blood
        ),
        vitae=vitae_out(db, character, limits, state),
        blood_usual=limits.blood,
        half_blood=limits.half_blood,
        willpower=Tracker(
            value=state["willpower"], most=limits.willpower, start=limits.starting_willpower()
        ),
        willpower_lent=held_willpower_text(db, character),
        health=Health(
            levels=[HealthLevel(name=n, boxes=b) for n, b in limits.health],
            marks=state["health"],
            stamina_focus=any(
                r.category.key == "focus_physicals" and r.definition.name == "Stamina" for r in rows
            ),
        ),
        morality=Morality(
            name=limits.morality_name, value=state["morality"], rating=limits.morality
        )
        if limits.morality_name
        else None,
        beast=Tracker(value=state["beast"], most=play.BEAST_TRAITS, start=limits.beast_start),
        beast_from=[BeastFromOut(**f) for f in limits.beast_flaws],
        derangements=Derangements(
            value=state["derangements"],
            most=play.DERANGEMENT_TRAITS,
            start=limits.derangements,
            least=limits.derangements_least,
            flaws=list(limits.flaws),
            weakness=[
                WeaknessDerangement(name=d.name, source=d.source)
                for d in limits.weakness_derangements
            ],
            temporary=[
                TemporaryDerangement(
                    key=t.key, name=t.name, source=t.source, held=bool(state["held"].get(t.key))
                )
                for t in limits.temporary
            ],
        ),
        expendables=[
            ExpendableOut(
                key=e.key,
                name=e.name,
                detail=e.detail,
                group=e.group,
                uses=e.uses,
                left=state["uses"].get(e.key, e.uses),
                counter_id=e.counter_id,
                influence=e.influence,  # type: ignore[arg-type]  # from horatio.influence.TYPES
                owed=e.owed,
            )
            for e in limits.expendables
        ],
        retainers=[
            RetainerTrackOut(
                key=r.key,
                name=r.name,
                health=Tracker(
                    value=state["uses"].get(f"{r.key}/health", r.health),
                    most=r.health,
                    start=r.health,
                ),
                blood=Tracker(
                    value=state["uses"].get(f"{r.key}/blood", r.blood), most=r.blood, start=r.blood
                )
                if r.blood
                else None,
                animal=r.animal,
                was=list(r.was),
            )
            for r in limits.retainers
        ],
        summons=summons_out(limits, state),
        charges=[
            ChargeOut(**c.model_dump(), value=state["uses"].get(c.key, 0)) for c in limits.charges
        ],
        powers=[
            PowerOut(
                **s.model_dump(),
                on=s.key in state["on"],
                options=[
                    PickOptionOut(
                        name=o.name,
                        play=o.play,
                        page=o.page,
                        modifiers=[modifier_out(m) for m in o.modifiers],
                    )
                    for o in limits.options.get(s.key, ())
                ],
                picked=state.get("picked", {}).get(s.key, []),
                option_picks=[
                    OptionPicksOut(
                        key=o.key,
                        name=o.name,
                        count=o.picks.count,
                        options=[
                            PickOptionOut(
                                name=q.name,
                                play=q.play,
                                page=q.page,
                                modifiers=[modifier_out(m) for m in q.modifiers],
                            )
                            for q in limits.options.get(o.key, ())
                        ],
                        picked=state.get("picked", {}).get(o.key, []),
                    )
                    for o in (s.picks.options if s.picks else [])
                    if o.picks is not None
                ],
                fixed=[
                    PickOptionOut(
                        name=o.name,
                        play=o.play,
                        page=o.page,
                        modifiers=[modifier_out(m) for m in o.modifiers],
                    )
                    for o in limits.fixed.get(s.key, ())
                ],
                turned_on=state["on"].index(s.key) + 1 if s.key in state["on"] else 0,
                paused=s.key in paused,
                since=since.get(s.key) if s.key in state["on"] else None,
                foreign=s.key in limits.foreign,
            )
            for s in limits.switches
            # A power's own options are on while picked, not switches shown (#821).
            if s.option_of is None
        ],
        forms=limits.forms_now(state["on"]),
        effects=effects_out(db, character, limits, paused),
        effects_made=effects_made_out(db, character),
        conditions=conditions_out(db, character),
        equipment=[
            PlayItemOut(
                id=uuid.UUID(i.id),
                name=i.name,
                kind=i.kind,
                hands=i.hands,
                modifiers=[modifier_out(m) for m in i.modifiers],
            )
            for i in limits.items
        ],
        equipped=[uuid.UUID(key) for key, _ in limits.still_equipped(state["equipped"])],
        influence=[standing_out(s) for s in play_influence.standings(db, character)],
        status=play_status_out(db, character, game, events),
        fight=fight_line(db, character, rows),
        flaws=flaws_in_play.in_play(
            rows,
            sheets.rules_for(db, character).rule_set,
            lambda least: vinculum.strong(db, play.home_troupe(db, character), character, least),
            lasting_conditions.flaws_on(db, character),
        ),
        game=game_out(db, game, events) if game else None,
        venue=venue_out(night.venue) if night else None,
        soothed=night is not None and venues.soothed(db, night.attendance),
        log=log_out(db, character, limits, events),
        notepad=notepad_out(db, viewer, character) if viewer is not None else None,
        tabs=play_tabs.character_tabs(db, character),
    )


@router.get("/characters/{character_id}/play")
def read_play(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> PlayView:
    """The character's trackers and limited uses at the game now, and its log."""
    character = playable_character(db, user, character_id)
    return play_view(db, character, user)


class DomitorLine(BaseModel):
    """A ghoul's domitor, and the clan weakness it plays (MET: VtM core p. 297)."""

    name: str
    clan: str | None
    # Its domitor's clan weakness, for roleplay only.
    weakness: str | None


class PlayReference(reference.Reference):
    """The Play View's Sheet and Pools tabs: everything there is to look up at a
    game, which changes only between games, so the page loads it once."""

    traits: list[PlayTrait]
    retainers: list[RetainerOut]
    identities: list[IdentityOut] = []
    # A ghoul's domitor; None for a vampire, or a ghoul not yet bound to one.
    domitor: DomitorLine | None = None
    # A PC's player's lines and veils, for the staff running its game; None for its
    # player, who knows their own, and for an NPC (horatio.lines_veils).
    lines_veils: LinesVeils | None = None
    # Backgrounds raised or lowered for now: Crafts, Performance, overtaxed Resources
    # (horatio.downtime_effects).
    backgrounds_changed: list[BackgroundNowOut] = []
    # The blood bonds the character feels as thrall, as the reader may know of them,
    # and what each does at a game (#664). Never its bonds as regnant.
    bonds: list[bond_effects.BondLine] = []
    # The Vinculum ratings it feels with a rules effect, as the reader may know of them,
    # and what each costs (#666).
    vinculum: list[VinculumLine] = []


def felt_bonds(
    db: Session, user: User, character: Character, *, settle: bool = True
) -> list[bond_effects.Felt]:
    """The bonds the character feels as thrall that `user` may know of: its player's
    own, and every one for the running staff of the troupe that keeps it (an NPC
    thrall on the Scene view). None while the troupe's setting is off. A bond fading
    after its regnant's death keeps the regnant's name to the end (#662)."""
    return [
        bond_effects.Felt(regnant=s.regnant.shown, level=s.level)
        for s in bonds.seen_by(db, user, character, settle=settle)
        if s.bond.thrall_id == character.id
    ]


def domitor_line(db: Session, character: Character) -> DomitorLine | None:
    info = domitors.domitor_info(db, character) if domitors.has_domitor(character) else None
    if info is None:
        return None
    family = clan_family(info.clan) if info.clan else None
    return DomitorLine(
        name=info.name,
        clan=info.clan,
        weakness=f"A milder form of the {family} weakness, for roleplay only, with none of its"
        " rules effects (MET: VtM core p. 297)."
        if family
        else None,
    )


@router.get("/characters/{character_id}/play/reference")
def read_reference(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> PlayReference:
    character = playable_character(db, user, character_id)
    limits = play.limits(db, character)
    found = reference.reference(
        sheets.sheet_rows(db, character),
        sheets.rules_for(db, character).rule_set,
        limits.blood_per_turn,
        [s for s in limits.switches if s.key in limits.foreign],
    )
    settle = not read_only(db)
    felt = felt_bonds(db, user, character, settle=settle)
    if settle:
        db.commit()
    found.pools = bond_effects.with_penalties(found.pools, felt)
    # Upkeep left unpaid at the last downtime: Spell Components' Willpower (#1375).
    found.notes = [*flaw_upkeep.play_notes(db, character), *found.notes]
    if found.without_weakness is not None:
        lifted = found.without_weakness
        lifted.pools = bond_effects.with_penalties(lifted.pools, felt)
    return PlayReference(
        **found.model_dump(),
        bonds=bond_effects.lines(felt),
        vinculum=vinculum.play_lines(vinculum.felt_by(db, user, character)),
        traits=sheet_traits(db, character),
        retainers=listed(db, character, user),
        identities=identities_out(db, character),
        domitor=domitor_line(db, character),
        lines_veils=staff_lines_veils(db, user, character),
        backgrounds_changed=background_changes(db, character, user),
    )


def staff_lines_veils(db: Session, user: User, character: Character) -> LinesVeils | None:
    if character.kind != "pc" or character.player_id == user.id:
        return None
    player = db.get_one(User, character.player_id)
    return lines_veils_of(player) if can_see_lines_veils(db, user, player) else None


@router.get("/characters/{character_id}/play/modifiers")
def read_modifiers(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> list[ModifierOut]:
    """The player's own modifiers to the character's test pools, on or off."""
    return modifiers_out(db, playable_character(db, user, character_id))


@router.post("/characters/{character_id}/play/modifiers")
def add_modifier(
    character_id: uuid.UUID, body: ModifierIn, db: DbSession, user: CurrentUser
) -> list[ModifierOut]:
    """Note a modifier. The player and the staff who can see the sheet may, as for taps."""
    character = sheets.lock_character(db, playable_character(db, user, character_id).id)
    db.add(
        PoolModifier(
            character_id=character.id,
            label=body.label.strip(),
            amount=body.amount,
            pools=body.pools,
            when=body.when.strip(),
            on=body.on,
            created_by_id=user.id,
        )
    )
    audit.record(
        db,
        user,
        "play.modifier_added",
        character_id=character.id,
        label=body.label,
        amount=body.amount,
        pools=body.pools,
    )
    db.commit()
    return modifiers_out(db, character)


def own_modifier(db: Session, character: Character, modifier_id: uuid.UUID) -> PoolModifier:
    modifier = db.get(PoolModifier, modifier_id)
    if modifier is None or modifier.character_id != character.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such modifier.")
    return modifier


@router.patch("/characters/{character_id}/play/modifiers/{modifier_id}")
def change_modifier(
    character_id: uuid.UUID,
    modifier_id: uuid.UUID,
    body: ModifierChange,
    db: DbSession,
    user: CurrentUser,
) -> list[ModifierOut]:
    """Switch a modifier on or off, or edit it."""
    character = sheets.lock_character(db, playable_character(db, user, character_id).id)
    modifier = own_modifier(db, character, modifier_id)
    changes = body.model_dump(exclude_none=True)
    for field, value in changes.items():
        setattr(modifier, field, value.strip() if isinstance(value, str) else value)
    audit.record(
        db,
        user,
        "play.modifier_changed",
        character_id=character.id,
        label=modifier.label,
        **changes,
    )
    db.commit()
    return modifiers_out(db, character)


@router.delete("/characters/{character_id}/play/modifiers/{modifier_id}")
def remove_modifier(
    character_id: uuid.UUID, modifier_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[ModifierOut]:
    character = sheets.lock_character(db, playable_character(db, user, character_id).id)
    modifier = own_modifier(db, character, modifier_id)
    audit.record(db, user, "play.modifier_removed", character_id=character.id, label=modifier.label)
    db.delete(modifier)
    db.commit()
    return modifiers_out(db, character)


def notepad_out(db: Session, user: User, character: Character) -> NotepadOut | None:
    """The notepad as `user` sees it: None for an NPC, or anyone but its player and the
    staff who see the sheet."""
    if not play_notepads.has_notepad(character) or not can_view_character(db, user, character):
        return None
    notepad = play_notepads.notepad_of(db, character)
    return NotepadOut(
        text=notepad.text if notepad else "",
        writes=play_notepads.writes(user, character),
        saved_at=notepad.updated_at if notepad else None,
    )


def readable_notepad(
    db: Session, user: User, character_id: uuid.UUID
) -> tuple[Character, NotepadOut]:
    character = playable_character(db, user, character_id)
    notepad = notepad_out(db, user, character)
    if notepad is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No notepad here.")
    return character, notepad


@router.get("/characters/{character_id}/play/notepad")
def read_notepad(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> NotepadOut:
    """The character's notepad, for its player and the staff who see its sheet."""
    return readable_notepad(db, user, character_id)[1]


@router.put("/characters/{character_id}/play/notepad")
def save_notepad(
    character_id: uuid.UUID, body: NotepadIn, db: DbSession, user: CurrentUser
) -> NotepadOut:
    """Save the notepad, replacing what was there. Only its player may; its staff read it."""
    character, _ = readable_notepad(db, user, character_id)
    if not play_notepads.writes(user, character):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only its player writes the notepad.")
    play_notepads.save(db, user, character, body.text)
    db.commit()
    notepad = notepad_out(db, user, character)
    assert notepad is not None
    return notepad


@router.post("/characters/{character_id}/play/taps")
def record_taps(character_id: uuid.UUID, body: Taps, db: DbSession, user: CurrentUser) -> PlayView:
    """Record taps, perhaps made offline a while ago, in the order they happened."""
    character = sheets.lock_character(db, playable_character(db, user, character_id).id)
    play.record(
        db,
        character,
        user,
        [
            play.Tap(
                id=t.id,
                happened_at=t.happened_at,
                kind=t.kind,
                game_id=t.game_id,
                tracker=t.tracker,
                amount=t.amount,
                damage=t.damage,
                note=t.note,
                undoes=t.undoes,
                influence=t.influence.details() if t.influence else None,
                derangement=(t.derangement.name, t.derangement.source) if t.derangement else None,
                given_to=t.equipment.to_character_id if t.equipment else None,
                on_other=t.on_other.use_of() if t.on_other else None,
            )
            for t in body.taps
        ],
    )
    db.commit()
    return play_view(db, character, user)


@router.put("/characters/{character_id}/play/status/choice")
def choose_status(
    character_id: uuid.UUID, body: StatusChoiceIn, db: DbSession, user: CurrentUser
) -> PlayView:
    """The character's choices for its game (horatio.play_status): its source of
    abiding status, a title's status, a title's holder absent. Its player makes each
    once, and it is locked for the game; staff change them."""
    character = sheets.lock_character(db, playable_character(db, user, character_id).id)
    staff = sect_status.staff_in(db, user, character, play_status.troupe_of(db, character))
    if not (staff or sect_status.is_player(user, character)):
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Only its player, or staff, choose a character's status."
        )
    play_status.choose(
        db,
        user,
        character,
        play.start_game(db, character),
        staff=staff,
        source=body.source,
        chosen=body.chosen,
        absent=body.absent,
        reason=body.reason,
    )
    db.commit()
    return play_view(db, character, user)


@router.post("/characters/{character_id}/play/status")
def add_status_at_game(
    character_id: uuid.UUID, body: StatusIn, db: DbSession, user: CurrentUser
) -> PlayView:
    """Give the character a fleeting or negative status at its game, naming its
    patron, as the game's troupe's Status on sheets setting allows. It is logged
    against the game."""
    character = sheets.lock_character(db, playable_character(db, user, character_id).id)
    game = play.start_game(db, character)
    play_status.begin(db, character, game)
    sect_status.add(
        db,
        user,
        character,
        play_status.troupe_of(db, character),
        name=body.name,
        patron_id=body.patron_id,
        patron_text=body.patron_text,
        place=body.place,
        given_on=body.given_on,
        story=body.story,
        reason=body.reason,
        give_up=body.give_up,
        override=body.override,
        game_id=game.id,
    )
    db.commit()
    return play_view(db, character, user)


@router.post("/characters/{character_id}/play/soothing")
def soothe(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> PlayView:
    """At a Soothing Elysium, take a Beast trait off, once a game (Vol. II Issue 1
    p. 132). It is a tap in the game's log, whose Undo gives it back."""
    character = sheets.lock_character(db, playable_character(db, user, character_id).id)
    venues.soothe(db, user, character)
    db.commit()
    return play_view(db, character, user)


@router.post("/characters/{character_id}/play/reset")
def reset_play(
    character_id: uuid.UUID, body: ResetIn, db: DbSession, user: CurrentUser
) -> PlayView:
    """Reset for the next game: the game ends, kept with its log, and every tracker
    goes back where the sheet starts it, but for Derangement traits, which stay."""
    character = sheets.lock_character(db, playable_character(db, user, character_id).id)
    game = play.current_game(db, character)
    if game is not None and (body.game_id is None or body.game_id == game.id):
        play.reset(db, character, user, troupe_id=None)
        db.commit()
    return play_view(db, character, user)


@router.get("/characters/{character_id}/play/games")
def list_games(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> list[GameOut]:
    """Games already over, newest first."""
    character = playable_character(db, user, character_id)
    games = db.scalars(
        select(PlayGame)
        .where(PlayGame.character_id == character.id, PlayGame.ended_at.is_not(None))
        .order_by(PlayGame.number.desc())
    )
    return [game_out(db, g, play.game_events(db, g)) for g in games]


class GameLog(BaseModel):
    game: GameOut
    log: list[LogEntryOut]


@router.get("/characters/{character_id}/play/games/{game_id}")
def read_game(
    character_id: uuid.UUID, game_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> GameLog:
    """One game's log, newest first, such as a past game's for the next downtime."""
    character = playable_character(db, user, character_id)
    game = db.get(PlayGame, game_id)
    if game is None or game.character_id != character.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such game.")
    events = play.game_events(db, game)
    return GameLog(
        game=game_out(db, game, events),
        log=log_out(db, character, play.limits(db, character, game), events),
    )


@router.put("/characters/{character_id}/play/taps/{tap_id}/influence")
def give_influence_details(
    character_id: uuid.UUID,
    tap_id: uuid.UUID,
    body: InfluenceDetailsIn,
    db: DbSession,
    user: CurrentUser,
) -> PlayView:
    """Add or change what an influence spend was for, from the game's log. Anyone
    who can see the sheet can until the game ends; after that, only the staff who
    keep the troupe's influence log."""
    character = sheets.lock_character(db, playable_character(db, user, character_id).id)
    found = db.execute(
        select(PlayEvent, PlayGame)
        .join(PlayGame, PlayEvent.game_id == PlayGame.id)
        .where(PlayEvent.client_id == tap_id, PlayGame.character_id == character.id)
    ).one_or_none()
    entry = play_influence.entries(db, [found[0].id]).get(found[0].id) if found else None
    if found is None or entry is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No influence was spent with that tap.")
    if found[1].ended_at is not None:
        require_troupe_action(
            db, user, db.get_one(Troupe, entry.troupe_id), TroupeAction.MANAGE_INFLUENCE_LOG
        )
    play_influence.give_details(db, user, character, entry, body.details())
    db.commit()
    return play_view(db, character, user)


@router.post("/characters/{character_id}/play/counters")
def add_counter(
    character_id: uuid.UUID, body: CounterIn, db: DbSession, user: CurrentUser
) -> PlayView:
    """A counter of the player's own, such as "Fetish charges: 3"."""
    character = sheets.lock_character(db, playable_character(db, user, character_id).id)
    db.add(
        PlayCounter(
            character_id=character.id, name=body.name.strip(), uses=body.uses, created_by_id=user.id
        )
    )
    audit.record(
        db, user, "play.counter_added", character_id=character.id, name=body.name, uses=body.uses
    )
    db.commit()
    return play_view(db, character, user)


@router.delete("/characters/{character_id}/play/counters/{counter_id}")
def remove_counter(
    character_id: uuid.UUID, counter_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> PlayView:
    """Take a counter off the Play View; old logs still name it."""
    character = sheets.lock_character(db, playable_character(db, user, character_id).id)
    counter = db.get(PlayCounter, counter_id)
    if counter is None or counter.character_id != character.id or counter.removed_at is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such counter.")
    counter.removed_at = datetime.now(UTC)
    counter.removed_by_id = user.id
    audit.record(db, user, "play.counter_removed", character_id=character.id, name=counter.name)
    db.commit()
    return play_view(db, character, user)


@router.post("/characters/{character_id}/play/effects/{effect_id}/end")
def end_effect(
    character_id: uuid.UUID, effect_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> PlayView:
    """End an effect that lasts until undone (issue #822), for those who can't make
    the Play View tap: staff, or the character who used the power on another. A
    player turns their own off with the switch, which works offline."""
    character = sheets.lock_character(db, playable_character(db, user, character_id).id)
    effect = play_effects.one(db, character, effect_id)
    if effect.state != "active":
        raise HTTPException(status.HTTP_409_CONFLICT, "That effect has ended already.")
    limits = play.limits(db, character)
    switch = limits.switch(effect.key)
    how = "off" if character.player_id == user.id else "staff"
    name = switch.name if switch is not None else effect.key
    play_effects.end(db, effect, user, how, name)
    if how == "staff":
        play_on_others.ended_by_staff(db, character, effect, name)
    game = play.current_game(db, character)
    if game is not None:
        play.refresh(db, game, play.limits(db, character, game))
    db.commit()
    return play_view(db, character, user)


@router.get("/characters/{character_id}/play/targets")
def read_targets(character_id: uuid.UUID, db: DbSession, user: CurrentUser) -> list[PlayTargetOut]:
    """The characters this one can use a power on (issue #823): its home troupe's
    player characters at home there and its titled NPCs. Only for its player and its
    home troupe's staff: none for a troupe it visits (#1289)."""
    character = playable_character(db, user, character_id)
    if not sees_home_court(db, user, character):
        return []
    return [
        PlayTargetOut(id=c.id, name=c.name, kind=c.kind)
        for c in play_on_others.targets(db, character)
    ]


class DisputeIn(BaseModel):
    note: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


@router.post("/characters/{character_id}/play/effects/{effect_id}/acknowledge")
def acknowledge_effect(
    character_id: uuid.UUID, effect_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> PlayView:
    """Its target acknowledges an effect another character's power left on it."""
    character = sheets.lock_character(db, playable_character(db, user, character_id).id)
    play_on_others.acknowledge(db, character, user, effect_id)
    db.commit()
    return play_view(db, character, user)


@router.post("/characters/{character_id}/play/effects/{effect_id}/dispute")
def dispute_effect(
    character_id: uuid.UUID,
    effect_id: uuid.UUID,
    body: DisputeIn,
    db: DbSession,
    user: CurrentUser,
) -> PlayView:
    """Its target disputes an effect another character's power left on it, to the
    troupe's staff with a note. It stays on until whoever used it, or staff, end it."""
    character = sheets.lock_character(db, playable_character(db, user, character_id).id)
    play_on_others.dispute(db, character, user, effect_id, body.note)
    db.commit()
    return play_view(db, character, user)


@router.post("/characters/{character_id}/play/effects-made/{effect_id}/end")
def end_effect_made(
    character_id: uuid.UUID, effect_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> PlayView:
    """End an effect this character's power left on another (issue #823)."""
    character = sheets.lock_character(db, playable_character(db, user, character_id).id)
    play_on_others.end_made(db, character, user, effect_id)
    db.commit()
    return play_view(db, character, user)


@router.get("/troupes/{troupe_id}/play")
def troupe_play(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> list[TroupePlayEntry]:
    """Every character in the troupe at the game now, in the roster's order: but its
    archived NPCs (horatio.npc_archive)."""
    staff_troupe(db, user, troupe_id, TroupeAction.VIEW_MEMBER_CHARACTERS)
    found: list[TroupePlayEntry] = []
    entries = roster(troupe_id, db, user)
    characters = [db.get_one(Character, e.character_id) for e in entries]
    without = play_tabs.without_play_view(db, characters)
    # Each character's game, sheet and what its limits are read from, read for them
    # all at once rather than once a character (#1429).
    with request_cache.ahead(db, [c.id for c in characters]):
        games = {c.id: play.current_game(db, c) for c in characters}
        events_of = play.games_events(db, [g for g in games.values() if g is not None])
        limits_of = {c.id: play.limits(db, c, games[c.id]) for c in characters}
    for entry, character in zip(entries, characters, strict=True):
        game = games[character.id]
        limits = limits_of[character.id]
        events = events_of[game.id] if game else []
        state = play.replay(limits, events).state
        found.append(
            TroupePlayEntry(
                character_id=character.id,
                character_name=character.name,
                player_name=entry.player_name,
                kind=character.kind,
                home=entry.home,
                game_number=game.number if game else None,
                taps=sum(1 for e in events if e.kind == "change"),
                last_tap_at=max((e.happened_at for e in events), default=None),
                blood=Tracker(
                    value=state["blood"],
                    most=limits.blood_most(state["on"]),
                    start=limits.starting_blood,
                ),
                human_blood=state["human"] if limits.vitae else None,
                willpower=Tracker(
                    value=state["willpower"],
                    most=limits.willpower,
                    start=limits.starting_willpower(),
                ),
                health_marked=len(state["health"]),
                health_boxes=len(limits.boxes(state["on"])),
                lines_veils=entry.lines_veils,
                play_view=character.id not in without,
                effects=[s.name for k in limits.kept if (s := limits.switch(k.key)) is not None],
            )
        )
    return found


@router.post("/troupes/{troupe_id}/play/reset")
def reset_troupe(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> TroupeReset:
    """Reset every character in the troupe for the next game, after one: its archived
    NPCs too, as archiving changes nothing in play."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.RESET_GAMES)
    count = 0
    for entry in roster(troupe_id, db, user, archived=True):
        character = sheets.lock_character(db, entry.character_id)
        count += play.reset(db, character, user, troupe_id=troupe.id)
    audit.record(db, user, "play.troupe_reset", troupe_id=troupe.id, count=count)
    db.commit()
    return TroupeReset(reset=count)
