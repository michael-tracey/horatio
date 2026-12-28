"""The Play View: what a character spends at a game, tap by tap.

Every tap is an event with the time it happened on the device, which may reach
the server late: a phone with no signal keeps its taps and sends them when it
can. So the trackers are never stored as the truth. They are worked out by
replaying the game's taps in the order they happened, from where the sheet
starts each tracker, and the result is kept on the game only as a summary.
Replaying from the sheet also means a change to the sheet (a new dot of
Willpower) shows at once.

A reset ends the game, keeping it and its log, and starts the next one, in
which every tracker is back where the sheet starts it: blood full (or the
home troupe's starting amount, a house rule, or half if the character fed
short last downtime: horatio.feeding), Willpower at its rating (or where the
last game left it, if its player said at check-in that the character had no
full day's rest: horatio.checkin), health clear, Morality at the sheet's, no
Beast traits, and each limited use back.
Derangement traits are the exception: nothing in the rules clears them between
games, so each game starts them where the last one left them. So are temporary
derangements, which the player adds and removes themselves.

Forms and powers in use (issue #200) are taps too: "power:<key>" +1 switches one
on and -1 off (horatio.reference.Switch). Only one form is on at a time (MET: VtM
core, p. 114), so turning one on turns the last off. A form's extra wound levels
follow the sheet's own in each category, and when it ends they go with the damage
marked in them, as Vol. 2 has it for levels that are lost (p. 55); damage in the
sheet's own levels stays, since injuries carry between forms (core p. 114). Blood
over the usual most goes when Blood of Potency ends (core p. 188). Each game
starts with everything off, but for a power whose effect lasts until it is undone
(issue #822): its switch is kept through Reset (horatio.play_effects).

Allies a power calls up (issue #827), such as Arms of the Abyss, are taps too:
"ally:<summon>#<n>" +1 calls up the nth of them (fresh, every level clear) and -1
dismisses it; "ally:<summon>#<n>/health" (and "/blood") count down from full, as a
Retainer's do. They are the game's, not the character's: each game starts with none.
An item a power makes for the game (Summon the Simple Form, Shadowcrafting) is its
switch, held while it is on, with any qualities it gives (horatio.reference.Switch).

A power whose qualities are picked each use (issue #599), such as Flesh of Marble's
two Protective Gear qualities (Vol. 2 p. 232), has a tap for each:
"pick:<key>/<quality>" +1 picks one while it is on and -1 drops it. Picking past
its count drops the oldest, and switching it off drops them all, since using it
again means picking again. While it is on, what they do to the pools counts as an
equipped item's qualities do (horatio.equipment.picked_modifiers).

A power's charges, points or stack (issue #826) are a tracker of their own,
"charge:<key>" (horatio.reference.Counter): +n gains, -n spends, never below none or
past the most the sheet gives it (Kineticism's one a power of it, Vol. 2 p. 72).
Each game starts them at none. The Play View counts no fights or minutes, so the
player lets them go with a tap when the book says they fade.

A Stock NPC (issue #215) has only two trackers, from its stat block
(horatio.rules.stock): its kind's resource in Blood's place (Rage for a werewolf)
and its health levels, as one track. It has no Willpower, Morality or Beast
traits (MET: VTM p. 490), so taps on those change nothing. A group of Stock NPCs
(issue #1056) has no tracker of its own but a pair for each member, from 1:
"member:<n>/health", marked as "health" is, and "member:<n>/blood", counting down
from full as a Retainer's do. A member whose every level is marked is out of the
fight (p. 490). Staff strike a member off by hand, out of the fight with levels
left (fled, surrendered, gone), with "member:<n>/struck" (issue #1075): +1 strikes
it off, -1 brings it back.

A splat's Blood and panels follow its properties (horatio.rules.splats.Splat).
A ghoul's Blood is part vitae and part human (core p. 297): "blood" is its vitae,
at most 5, spent 1 a turn; the rest of its 10 is human Blood, which no tap can
spend. Vitae refills only by drinking: a "drank" tap adds vitae, turning human
Blood to vitae when the pool is full, and is when the ghoul last drank. So vitae
is not refilled by a reset, but carries from game to game as Derangement traits
do, and each game starts the rest of the pool as human Blood, as spent vitae
comes back as human Blood at 1 a day. A splat without the Beast has no Beast
traits to tap, and a ghoul's clan weakness is roleplay only, so a Malkavian
domitor's ghoul has no Derangement trait from it.

Spending sect status is a tap too (horatio.play_status): "status:<name>" spends an
abiding or innate status for the game, as a use is spent, and "held:<id>" spends a
fleeting one for good, taking it off the character; its Undo gives it back. So is
learning about another character's status: a Leadership use, which keeps what it
learned (horatio.play_others).

So is giving an item to another character, or discarding it (horatio.equipment):
"item:<id>" −1, whose Undo brings it back if nothing has happened to it since. It
changes no tracker.

So is equipping an item (issue #306): "equip:<id>" +1 equips it and -1 takes it off,
and its qualities' pool effects count while it is (horatio.equipment.item_modifiers).
Weapons in hand take two hands at most (MET: VTM p. 516), protective gear is worn one
at a time (p. 519), and the bonus of only one piece of miscellaneous gear counts at
a time (p. 520), so equipping one puts away what it would replace. What is equipped
is the character's, not the game's: like Derangement traits, it carries from game to
game. An item that leaves the character is no longer equipped, and an equip tap the
server had before the item last came to the character no longer counts.
"""

import copy
import uuid
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session, aliased

from horatio import (
    audit,
    clan_weaknesses,
    equipment,
    flaws_in_play,
    influence_effects,
    lasting_conditions,
    lowered_backgrounds,
    npcs,
    play_effects,
    play_influence,
    play_status,
    reference,
    request_cache,
    retainers,
    sect_status,
    sheets,
    suspensions,
)
from horatio.feeding import tracked as feeding_tracked

if TYPE_CHECKING:
    from horatio import play_on_others
from horatio.models import (
    Character,
    PlayCounter,
    PlayDerangement,
    PlayEvent,
    PlayGame,
    Troupe,
    User,
)
from horatio.rules.equipment import EQUIPPED_KINDS, EquipmentRules
from horatio.rules.model import RuleSetData
from horatio.rules.npc_kinds import Resource
from horatio.rules.npc_numbers import (
    HEALTH_LEVELS,
    STOCK_HEALTH,
    Numbers,
    Own,
    Track,
    stock_numbers,
    with_own,
)
from horatio.rules.npc_numbers import numbers as npc_numbers
from horatio.rules.splats import SPLATS, Panels, Vitae, both

# Most blood, and blood a turn, by Generation dots (MET: VTM pp. 100-101).
BLOOD_BY_GENERATION = ((10, 1), (10, 1), (12, 2), (15, 3), (20, 4), (30, 5))
# The example sheet's Beast trait track; at five a dot of Morality is lost (p. 290).
BEAST_TRAITS = 5
# Derangement traits: one marked each time a derangement's trigger is resisted,
# all cleared by a severe response, which the third makes the next trigger bring
# (MET: VtM core, pp. 266-267); never more than 3 (p. 94). Malkavians always
# have 1 (p. 57).
DERANGEMENT_TRAITS = 3
# A temporary derangement's taps: +1 adds it, -1 removes it.
TEMPORARY = "derangement:"
# A form's or power's taps: +1 switches it on, -1 off.
SWITCH = "power:"
# A quality picked for a power while it is on: "pick:Flesh of Marble/Ballistic".
PICK = "pick:"
# A Retainer's health and Blood: "retainer:Bocephus/health" (horatio.retainers).
RETAINER = "retainer:"
# An ally a power calls up (issue #827): "ally:Arms of the Abyss#2", and its trackers
# "ally:Arms of the Abyss#2/health" and ".../blood".
ALLY = "ally:"
# Equipping an item: +1 equips it, -1 takes it off.
EQUIP = "equip:"
# A member of a group of Stock NPCs (issue #1056): "member:2/health", "member:2/blood",
# and "member:2/struck", struck off by hand (issue #1075); with numbers staff set (#1691),
# "member:2/willpower" and "member:2/track:<id>" too.
MEMBER = "member:"
# Weapons in hand take at most two hands (MET: VTM p. 516).
HANDS = 2
WEAPONS = ("melee", "ranged")
TRACKERS = ("blood", "willpower", "health", "morality", "beast", "derangements")
# Drinking vitae, for a ghoul: +n adds that much vitae to "blood" (core p. 297).
DRANK = "drank"
DAMAGE = ("normal", "aggravated")
# A Stock NPC's trackers: its kind's resource, kept as "blood", and its health
# levels, one track of them (MET: VTM p. 490).
STOCK_TRACKERS = frozenset({"blood", "health"})
# The heading for an NPC's extra tracks (#1691) among its limited uses.
EXTRA_TRACKS = "Extra tracks"
# A device whose clock runs ahead cannot put a tap in the future.
CLOCK_SLACK = timedelta(minutes=1)


@dataclass(frozen=True)
class Expendable:
    """Something the character can use a set number of times a game: a trait with
    `uses_per_game` in the rules, or a counter of the player's own."""

    key: str
    name: str
    detail: str
    group: str
    uses: int
    counter_id: uuid.UUID | None = None
    # Influences: the type, and the actions spent at earlier games that no
    # downtime cycle has taken off yet, which `uses` is already lowered by.
    influence: str | None = None
    owed: int = 0

    @property
    def label(self) -> str:
        return f"{self.name}: {self.detail}" if self.detail else self.name


@dataclass(frozen=True)
class Temporary:
    """A temporary derangement the player added on the Play View."""

    key: str
    name: str
    source: str

    @property
    def label(self) -> str:
        return f"{self.name}, from {self.source}" if self.source else self.name


@dataclass(frozen=True)
class FromWeakness:
    """A derangement a clan weakness gives, as named with the clan (issue #1218): the
    Malkavian's, the Ravnos's Compulsion, the Vizier's Obsession."""

    # "Phobia: water"; "" until it is named.
    name: str
    # The weakness it is: "Malkavian weakness".
    source: str


@dataclass(frozen=True)
class RetainerTrack:
    """One Retainer's health levels and (a ghoul's) Blood at a game (core p. 105):
    taps on "<key>/health" and "<key>/blood", each counting down from full."""

    key: str
    name: str
    health: int
    blood: int
    # An animal (issue #854): only an animal ghoul takes Beast's Vigor's damage.
    animal: bool = False
    # The keys its taps had before it was named, saved or removed (retainers.former).
    was: tuple[str, ...] = ()

    def trackers(self) -> dict[str, int]:
        found = {f"{self.key}/health": self.health}
        if self.blood:
            found[f"{self.key}/blood"] = self.blood
        return found


@dataclass(frozen=True)
class AllySlot:
    """One of the allies a summon can have out at once (issue #827): the second Arm of
    the Abyss, "ally:Arms of the Abyss#2"."""

    key: str
    summon: reference.Summon
    number: int

    @property
    def name(self) -> str:
        return f"{self.summon.name} {self.number}" if self.summon.most > 1 else self.summon.name

    def trackers(self) -> dict[str, int]:
        found: dict[str, int] = {}
        if self.summon.health:
            found[f"{self.key}/health"] = self.summon.health
        if self.summon.blood:
            found[f"{self.key}/blood"] = self.summon.blood
        return found


def ally_key(summon: str, number: int) -> str:
    return f"{ALLY}{summon}#{number}"


def member_key(number: int, what: str) -> str:
    return f"{MEMBER}{number}/{what}"


def member_number(tracker: str) -> str:
    """The member a tap names, as its state keeps it: "2" for "member:2/health"."""
    return tracker.removeprefix(MEMBER).partition("/")[0]


def struck(tracker: str) -> bool:
    """A member of a group struck off by hand, or brought back (issue #1075)."""
    return tracker.startswith(MEMBER) and tracker.endswith("/struck")


def marked(tracker: str) -> bool:
    """A tracker of health levels, marked with normal or aggravated damage: the
    character's own, or a member's of a group of Stock NPCs."""
    return tracker == "health" or (tracker.startswith(MEMBER) and tracker.endswith("/health"))


@dataclass(frozen=True)
class HeldItem:
    """An item the character holds, as equipping it needs it."""

    id: str
    name: str
    kind: str
    # Hands it takes, for a weapon.
    hands: int | None
    # When it last came to the character: an equip tap the server had before then
    # was from an earlier time it held the item, and no longer counts.
    since: datetime
    modifiers: tuple[equipment.ItemModifier, ...] = ()


@dataclass(frozen=True)
class PickOption:
    """A quality a power's player can pick each use (issue #599), with what it does
    to the pools while the power is on."""

    name: str
    # What it does at the table: "+3 defence against firearms, +1 against the rest".
    play: str
    page: str | None
    modifiers: tuple[equipment.ItemModifier, ...] = ()


@dataclass(frozen=True)
class Limits:
    """What the sheet allows each tracker, and where a game starts it."""

    generation: int
    blood: int
    blood_per_turn: int
    starting_blood: int
    willpower: int
    health: tuple[tuple[str, int], ...]
    morality: int
    morality_name: str | None
    expendables: tuple[Expendable, ...] = ()
    # Blood starts at half, rounded up: the character fed short last downtime.
    half_blood: bool = False
    # Beast traits the game starts with: a diablerie added them (horatio.diablerie).
    beast_start: int = 0
    # Those of them its flaws gave, on top of the rest: {name, page, traits} each.
    beast_flaws: tuple[Mapping[str, Any], ...] = ()
    # Willpower the game starts with, if not full: the character had no full day's
    # rest before it (horatio.checkin).
    willpower_start: int | None = None
    # Willpower out teaching as the game starts, or held by an Epic quest, which rest
    # does not bring back (horatio.teaching, horatio.quest_runs).
    willpower_lent: int = 0
    # Names for counters since removed, so old logs still read.
    removed: Mapping[str, str] = field(default_factory=dict[str, str])
    # Derangement traits where the game starts (where the last one ended), and
    # the fewest the character can have: 1 for a Malkavian.
    derangements: int = 0
    derangements_least: int = 0
    # The Derangement flaws on the sheet, by their detail ("Phobia: water").
    flaws: tuple[str, ...] = ()
    # The derangements its clan weaknesses give, shown with the flaws. Sent while the
    # weakness is lifted too, as `least` is: the Play View leaves them out while a
    # switch lifts it, so ending it on a phone with no signal brings them back.
    weakness_derangements: tuple[FromWeakness, ...] = ()
    # Temporary derangements ever added, and those held as the game starts.
    temporary: tuple[Temporary, ...] = ()
    held: Mapping[str, int] = field(default_factory=dict[str, int])
    # The forms and powers the sheet has that can be switched on.
    switches: tuple[reference.Switch, ...] = ()
    # What can be picked for each switch with `picks`, by its key.
    options: Mapping[str, tuple[PickOption, ...]] = field(
        default_factory=dict[str, tuple[PickOption, ...]]
    )
    # The qualities each switch with `qualities` gives while it is on, by its key (#820).
    fixed: Mapping[str, tuple[PickOption, ...]] = field(
        default_factory=dict[str, tuple[PickOption, ...]]
    )
    # How many forms it can be in at once: two with Ravenous Conglomeration.
    forms: int = 1
    # The effects that last until undone, on the character as the game stands
    # (issue #822, horatio.play_effects): their switches are on from its start.
    kept: tuple[play_effects.Kept, ...] = ()
    # The keys of switches here only for an effect another character's power left on
    # this one (issue #823): this one hasn't the power, so can't switch them itself.
    foreign: frozenset[str] = frozenset()
    # Each Retainer's health and Blood.
    retainers: tuple[RetainerTrack, ...] = ()
    # Names for Retainers since removed, by the key each had, so old logs still read.
    retainers_gone: Mapping[str, str] = field(default_factory=dict[str, str])
    # The allies its powers can call up at a game (issue #827).
    summons: tuple[reference.Summon, ...] = ()
    # Powers' charges, points and stacks (issue #826): "charge:Kineticism", each at
    # none as a game starts.
    charges: tuple[reference.Counter, ...] = ()
    # What the "blood" tracker is: a Stock NPC's kind's resource, such as Rage.
    blood_name: str = "Blood"
    # The members of a group of Stock NPCs (issue #1056), each with `health` and `blood`
    # of its own; 0 for anyone else, a single Stock NPC too.
    members: int = 0
    # The Willpower each member has, where staff gave the group some (#1691).
    member_willpower: int = 0
    # What an NPC has, with Horatio's own numbers beside those staff set (#1691); None
    # for a player's character. The rest of these limits have them counted already.
    numbers: Numbers | None = None
    # The fixed trackers the character has; a Stock NPC has no Willpower and so on.
    trackers: frozenset[str] = frozenset(TRACKERS)
    # The Play View's panels for this character (horatio.rules.splats.Panels).
    panels: Panels = Panels()
    # A ghoul's Blood, part vitae ("blood") and part human; None for a vampire's.
    vitae: Vitae | None = None
    # The items the character holds, and those equipped as the game starts (where
    # the games before left them), each [id, when the server had its equip tap].
    items: tuple[HeldItem, ...] = ()
    equipped: tuple[tuple[str, str], ...] = ()

    def item(self, key: str) -> HeldItem | None:
        return next((i for i in self.items if i.id == key), None)

    def still_equipped(self, worn: Sequence[Sequence[str]]) -> list[list[str]]:
        """The items equipped that the character still holds, and has held since
        they were equipped."""
        return [
            [key, at]
            for key, at in worn
            if (item := self.item(key)) is not None and datetime.fromisoformat(at) >= item.since
        ]

    def displaced(
        self, worn: Sequence[Sequence[str]], item: HeldItem
    ) -> list[tuple[HeldItem, str]]:
        """What equipping `item` puts away, oldest first, and how: weapons past two
        hands (MET: VTM p. 516), the protective gear worn (one at a time, p. 519), the
        miscellaneous gear equipped (one piece's bonus at a time, p. 520)."""
        on = [i for key, _ in worn if (i := self.item(key)) is not None and i.id != item.id]
        if item.kind == "protective":
            return [
                (i, f"took off {i.name} (one worn at a time)") for i in on if i.kind == item.kind
            ]
        if item.kind == "miscellaneous":
            return [
                (i, f"put away {i.name} (one piece's bonus at a time)")
                for i in on
                if i.kind == item.kind
            ]
        weapons = [i for i in on if i.kind in WEAPONS]
        found: list[tuple[HeldItem, str]] = []
        while weapons and sum(w.hands or 1 for w in weapons) + (item.hands or 1) > HANDS:
            gone = weapons.pop(0)
            found.append((gone, f"put away {gone.name} (two hands at most)"))
        return found

    def charge(self, tracker: str) -> reference.Counter | None:
        return next((c for c in self.charges if c.key == tracker), None)

    def retainer_trackers(self) -> dict[str, int]:
        return {k: most for r in self.retainers for k, most in r.trackers().items()}

    def retainer_now(self, tracker: str) -> str:
        """A Retainer's tracker as it is kept now: a tap made before the Retainer was named,
        saved or removed, or sent late by a phone that hadn't heard, has the old one (#1585)."""
        key, _, what = tracker.rpartition("/")
        found = next((r.key for r in self.retainers if key in r.was), None)
        return f"{found}/{what}" if found else tracker

    def ally_slots(self) -> list[AllySlot]:
        """Every ally the character could have out at once, summon by summon."""
        return [
            AllySlot(key=ally_key(s.key, n), summon=s, number=n)
            for s in self.summons
            for n in range(1, s.most + 1)
        ]

    def ally(self, tracker: str) -> tuple[AllySlot, str | None] | None:
        """The ally a tap names, and which of its trackers ("health", "blood"), or None
        for the tap that calls it up or dismisses it. None for a tracker it lacks."""
        slot, _, what = tracker.partition("/")
        found = next((a for a in self.ally_slots() if a.key == slot), None)
        if found is None:
            return None
        if not what:
            return found, None
        return (found, what) if f"{slot}/{what}" in found.trackers() else None

    def ally_trackers(self) -> dict[str, int]:
        return {k: most for a in self.ally_slots() for k, most in a.trackers().items()}

    def member(self, tracker: str) -> tuple[int, str] | None:
        """The member of a group a tap names, and which of its trackers ("health",
        "blood", "struck", "willpower", "track:<id>"); None for one it hasn't."""
        number, _, what = tracker.removeprefix(MEMBER).partition("/")
        if not number.isdigit() or what not in self.member_most():
            return None
        return (int(number), what) if 1 <= int(number) <= self.members else None

    @property
    def own(self) -> Own:
        return self.numbers.own if self.numbers else Own()

    @property
    def tracks(self) -> tuple[Track, ...]:
        """The extra tracks staff gave an NPC (#1691): a group's members each have them."""
        return self.own.tracks

    def member_most(self) -> dict[str, int]:
        """The highest each tracker of a member goes."""
        found = {"health": self.health_boxes, "blood": self.blood, "struck": 1}
        if self.member_willpower:
            found["willpower"] = self.member_willpower
        return found | {npcs.track_key(t.id): t.boxes for t in self.tracks}

    def member_trackers(self) -> dict[str, int]:
        """Each member's resource and the rest it has, full as a game starts, and none
        struck off."""
        full = {k: v for k, v in self.member_most().items() if k != "health"}
        full |= {"blood": self.starting_blood, "struck": 0}
        return {
            member_key(n, what): value
            for n in range(1, self.members + 1)
            for what, value in full.items()
        }

    @property
    def health_boxes(self) -> int:
        return sum(boxes for _, boxes in self.health)

    def switch(self, key: str) -> reference.Switch | None:
        return next((s for s in self.switches if s.key == key), None)

    def picked(self, tracker: str) -> tuple[str, str]:
        """The power a pick tap is for, by name, and the quality: ("Flesh of Marble",
        "Ballistic")."""
        key, _, quality = tracker.removeprefix(PICK).rpartition("/")
        switch = self.switch(key)
        return (switch.name if switch else key), quality

    def option(self, tracker: str) -> tuple[reference.Switch, PickOption] | None:
        """The switch and quality a pick tap names, or None if it can't be picked."""
        key, _, name = tracker.removeprefix(PICK).rpartition("/")
        found = self.switch(key)
        option = next((o for o in self.options.get(key, ()) if o.name == name), None)
        return (found, option) if found is not None and option is not None else None

    def on(self, keys: Sequence[str]) -> list[reference.Switch]:
        """The switches on, in the order they were switched on."""
        return [s for key in keys if (s := self.switch(key)) is not None]

    def counting(self, on: Sequence[str]) -> list[reference.Switch]:
        """The switches on whose effects count now: one that changes the normal form
        only (issue #822) is paused while a form is on (core pp. 168-169)."""
        found = self.on(on)
        # A power's options picked (issue #821) count after the switches themselves.
        found = [s for s in found if s.option_of is None] + [
            s for s in found if s.option_of is not None
        ]
        if any(s.form for s in found):
            # With Ravenous Conglomeration, kept Bonecraft alterations are kept with a
            # form, as one of the forms it allows (Vol. 2 p. 249: `forms_now`).
            with_form = (
                {s.key for s in found if s.counts_as_form and s.kept} if self.forms > 1 else set()
            )
            return [
                s
                for s in found
                if not s.normal_form_only or s.key in with_form or s.option_of in with_form
            ]
        return found

    def paused(self, on: Sequence[str]) -> set[str]:
        """The switches on that a form pauses."""
        counting = {s.key for s in self.counting(on)}
        return {s.key for s in self.on(on) if s.key not in counting}

    def forms_now(self, on: Sequence[str]) -> int:
        """How many forms it can be in at once, less one for a kept effect that
        counts as one with Ravenous Conglomeration (Vol. 2 p. 249)."""
        taken = self.forms > 1 and any(s.counts_as_form and s.kept for s in self.on(on))
        return self.forms - 1 if taken else self.forms

    def boxes(self, on: Sequence[str] = ()) -> list[str | None]:
        """Every wound box, in the order damage fills them: in each category the
        sheet's own (None), less those the powers on give up (issue #824), then those
        of the forms on, by their keys."""
        found: list[str | None] = []
        counting = self.counting(on)
        for level, count in self.health:
            given = sum(
                -h.boxes for s in counting for h in s.health if h.level == level and h.boxes < 0
            )
            found += [None] * max(0, count - given)
            for switch in counting:
                found += [switch.key] * sum(
                    h.boxes for h in switch.health if h.level == level and h.boxes > 0
                )
        return found

    def blood_most(self, on: Sequence[str] = ()) -> int:
        """The most Blood, half again with Blood of Potency on (rounded up), and more
        with a power that adds to it (issue #824: Second Stomach)."""
        counting = self.counting(on)
        half = sum(-(-self.blood // 2) for s in counting if s.blood_half)
        return self.blood + half + sum(s.blood_extra for s in counting)

    def blood_over(self, on: Sequence[str] = ()) -> bool:
        """Whether a power on lets Blood go past the pool (issue #854: Mantle of
        Sutekh's tithes, Vol. 2 p. 240), until it ends."""
        return any(s.blood_over for s in self.counting(on))

    def blood_top(self, on: Sequence[str] = ()) -> int | None:
        """The most Blood can stand at now: the pool, or no limit while a power on
        lets it go past (what its uses gained over the pool is kept until it ends)."""
        return None if self.blood_over(on) else self.blood_most(on)

    def blood_per_turn_now(self, on: Sequence[str] = ()) -> int:
        return self.blood_per_turn + sum(s.blood_per_turn for s in self.counting(on))

    def most(self, tracker: str, on: Sequence[str] = ()) -> int | None:
        """The highest a tracker goes with the switches `on`, or None for one the
        sheet does not have."""
        if tracker.startswith(SWITCH):
            return 1 if self.switch(tracker.removeprefix(SWITCH)) else None
        if tracker.startswith(PICK):
            return 1 if self.option(tracker) else None
        if tracker.startswith(EQUIP):
            return 1 if self.item(tracker.removeprefix(EQUIP)) else None
        if play_status.is_status(tracker):
            # Each status is spent once a game; what it carries is play_status's.
            return 1
        fixed = {
            "blood": self.blood_most(on),
            "willpower": self.willpower,
            "health": len(self.boxes(on)),
            "morality": self.morality,
            "beast": BEAST_TRAITS,
            "derangements": DERANGEMENT_TRAITS,
        }
        if tracker == DRANK:
            return self.vitae.most if self.vitae else None
        if tracker in fixed:
            return fixed[tracker] if tracker in self.trackers else None
        if tracker.startswith(TEMPORARY):
            return 1 if any(t.key == tracker for t in self.temporary) else None
        if tracker.startswith(RETAINER):
            return self.retainer_trackers().get(self.retainer_now(tracker))
        if tracker.startswith(ALLY):
            found = self.ally(tracker)
            if found is None:
                return None
            return 1 if found[1] is None else found[0].trackers()[tracker]
        if tracker.startswith(MEMBER):
            member = self.member(tracker)
            if member is None:
                return None
            return self.member_most()[member[1]]
        if tracker.startswith(reference.CHARGE):
            counter = self.charge(tracker)
            return counter.most if counter else None
        return next((e.uses for e in self.expendables if e.key == tracker), None)

    def lifted(self, on: Collection[str]) -> bool:
        """A switch on lifts the character's clan weakness: the Atra Sacramentum's
        (core pp. 438-439; issue #1218)."""
        return any(s.lifts_weakness and s.key in on for s in self.switches)

    def least(self, tracker: str, on: Collection[str] = ()) -> int:
        if tracker != "derangements":
            return 0
        # A Malkavian's lasting one is their weakness, which goes while it is lifted.
        return 0 if self.lifted(on) else self.derangements_least

    def starting_willpower(self) -> int:
        """Full after a day's rest (MET: VtM core, p. 288), else where the last game
        left it, never above the sheet's, less any out teaching."""
        most = max(0, self.willpower - self.willpower_lent)
        if self.willpower_start is None:
            return most
        return max(0, min(self.willpower_start, most))

    def human_start(self) -> int:
        """A ghoul's human Blood as a game starts: the rest of its pool."""
        return self.vitae.pool - self.starting_blood if self.vitae else 0

    def start(self) -> dict[str, Any]:
        return {
            "blood": self.starting_blood,
            "human": self.human_start(),
            "willpower": self.starting_willpower(),
            "health": [],
            "morality": self.morality,
            "beast": self.beast_start,
            "derangements": self.derangements,
            "held": {t.key: self.held.get(t.key, 0) for t in self.temporary},
            "uses": {e.key: e.uses for e in self.expendables}
            | self.retainer_trackers()
            | self.ally_trackers()
            | self.member_trackers()
            # A power's charges start at none each game (issue #826): Kineticism's
            # don't outlast a fight (Vol. 2 p. 72).
            | {c.key: 0 for c in self.charges},
            # The allies called up (issue #827), in the order they were: none, as a
            # game starts.
            "allies": [],
            # Each member's health levels marked, by its number (issue #1056): none.
            "members": {str(n): [] for n in range(1, self.members + 1)},
            # Forms and powers switched on: none, as a game starts, but for the
            # effects kept until undone (issue #822).
            "on": list(
                dict.fromkeys(
                    key
                    for k in self.kept
                    if self.switch(k.key)
                    for key in (k.key, *(f"{k.key}/{o}" for o in play_effects.top(k.options)))
                    if self.switch(key)
                )
            ),
            # The qualities picked for each power on, by its key: none, but for an
            # effect kept until undone, which keeps what was picked (issue #821).
            "picked": kept_picks(self),
            # Items equipped: as the last game left them.
            "equipped": [list(e) for e in self.equipped],
        }

    def name(self, tracker: str) -> str:
        names = {
            "blood": self.blood_name,
            DRANK: "Drank vitae",
            "willpower": "Willpower",
            "health": "Health",
            "morality": self.morality_name or "Morality",
            "beast": "Beast traits",
            "derangements": "Derangement traits",
        }
        if tracker in names:
            return names[tracker]
        found = next((e.label for e in self.expendables if e.key == tracker), None)
        found = found or next((t.label for t in self.temporary if t.key == tracker), None)
        if found:
            return found
        if tracker in self.removed:
            return self.removed[tracker]
        if tracker.startswith(play_status.STATUS):
            return tracker.removeprefix(play_status.STATUS)
        if tracker.startswith(play_status.HELD):
            return "A fleeting status"
        if tracker.startswith(SWITCH):
            switch = self.switch(tracker.removeprefix(SWITCH))
            return switch.name if switch else tracker.removeprefix(SWITCH)
        if tracker.startswith(PICK):
            power, quality = self.picked(tracker)
            return f"{power}: {quality}"
        if tracker.startswith(EQUIP):
            item = self.item(tracker.removeprefix(EQUIP))
            return item.name if item else "an item"
        if tracker.startswith(reference.CHARGE):
            counter = self.charge(tracker)
            return counter.name if counter else tracker.removeprefix(reference.CHARGE)
        if tracker.startswith(RETAINER):
            key, _, what = self.retainer_now(tracker).rpartition("/")
            found = next((r.name for r in self.retainers if r.key == key), None)
            # One gone: by the name it had, or by its merit if it never had one.
            old = key.removeprefix(RETAINER).replace("from:", "Retainer from ", 1)
            name = found if found is not None else self.retainers_gone.get(key, old)
            return f"{name or 'Retainer'}: {'Blood' if what == 'blood' else 'health'}"
        if tracker.startswith(ALLY):
            ally = self.ally(tracker)
            slot, _, what = tracker.partition("/")
            name = ally[0].name if ally else slot.removeprefix(ALLY).replace("#", " ")
            return f"{name}: {'Blood' if what == 'blood' else 'health'}" if what else name
        if tracker.startswith(MEMBER):
            number, _, what = tracker.removeprefix(MEMBER).partition("/")
            whose = self.own.member_name(int(number)) if number.isdigit() else "A member"
            if what.startswith(npcs.TRACK):
                return f"{whose}: {self.name(what)}"
            return f"{whose}: " + {
                "blood": self.blood_name,
                "struck": "struck off",
                "willpower": "Willpower",
            }.get(what, "health")
        if tracker.startswith(npcs.TRACK):
            track = tracker.removeprefix(npcs.TRACK)
            here = next((t.name for t in self.tracks if t.id == track), None)
            return here or self.own.gone.get(track, "An extra track")
        # A trait no longer on the sheet: "trait:backgrounds/Herd/" reads "Herd".
        parts = tracker.removeprefix("trait:").split("/")
        return ": ".join(p for p in parts[1:] if p) if len(parts) == 3 else tracker


def trait_key(category: str, name: str, detail: str) -> str:
    return f"trait:{category}/{name}/{detail}"


def counter_key(counter_id: uuid.UUID) -> str:
    return f"counter:{counter_id}"


def temporary_key(derangement_id: uuid.UUID) -> str:
    return f"{TEMPORARY}{derangement_id}"


def temporary_id(tracker: str) -> uuid.UUID | None:
    """The temporary derangement a tracker names, or None for another tracker."""
    if not tracker.startswith(TEMPORARY):
        return None
    try:
        return uuid.UUID(tracker.removeprefix(TEMPORARY))
    except ValueError:
        return None


def equipped_id(tracker: str) -> uuid.UUID | None:
    """The item an equip tap names, or None for another tracker."""
    if not tracker.startswith(EQUIP):
        return None
    try:
        return uuid.UUID(tracker.removeprefix(EQUIP))
    except ValueError:
        return None


def carries(tracker: str, vitae: bool = False) -> bool:
    """A tracker kept from game to game, through Reset: Derangement traits, the
    items equipped, and a ghoul's vitae, which only drinking refills."""
    return (
        tracker == "derangements"
        or tracker.startswith((TEMPORARY, EQUIP))
        or (vitae and tracker in ("blood", DRANK))
    )


def trackers_for(panels: Panels) -> frozenset[str]:
    """The fixed trackers a character with these panels has: none for Morality or
    Beast traits where the kind has no such panel."""
    gone = {"morality": not panels.morality, "beast": not panels.beast}
    return frozenset(t for t in TRACKERS if not gone.get(t))


def known_tracker(tracker: str) -> bool:
    return (
        tracker in TRACKERS
        or tracker == DRANK
        or tracker.startswith(("trait:", "counter:", RETAINER))
        or (tracker.startswith(ALLY) and "#" in tracker)
        or (tracker.startswith(MEMBER) and "/" in tracker)
        # A Stock NPC's kind's pools (#1382): "pool:Minor Miracles".
        or (tracker.startswith(npcs.POOL) and len(tracker) > len(npcs.POOL))
        # An extra track staff gave an NPC (#1691): "track:<id>".
        or (tracker.startswith(npcs.TRACK) and len(tracker) > len(npcs.TRACK))
        or (tracker.startswith(reference.CHARGE) and len(tracker) > len(reference.CHARGE))
        or (tracker.startswith(SWITCH) and len(tracker) > len(SWITCH))
        or (tracker.startswith(PICK) and "/" in tracker)
        or equipped_id(tracker) is not None
        or temporary_id(tracker) is not None
        or play_status.is_status(tracker)
        or equipment.tapped_item(tracker) is not None
        or equipment.used_item(tracker) is not None
    )


def uses_per_game(spec: Any, rating: int | None, ratings: Mapping[tuple[str, str], int]) -> int:
    """A trait's uses a game from its `uses_per_game`: a number, "rating" (one a
    dot), or {category, name} (one a dot of another trait, such as Occult)."""
    if isinstance(spec, bool):
        return 0
    if isinstance(spec, int):
        return spec
    if spec == "rating":
        return rating or 0
    if isinstance(spec, Mapping):
        return ratings.get((str(spec.get("category")), str(spec.get("name"))), 0)  # pyright: ignore[reportUnknownArgumentType, reportUnknownMemberType]
    return 0


def carried(
    db: Session,
    character: Character,
    game: PlayGame | None,
    least: int,
    lifting: Collection[str] = (),
) -> tuple[int, dict[str, int]]:
    """Derangement traits, and the temporary derangements held, as `game` starts
    (or the next game, for None): where the game before it left them, which is
    every earlier game's taps on them, in order, as nothing clears them between
    games. While a switch in `lifting` was on (the Atra Sacramentum), a Malkavian
    could go below their lasting one; each game starts with it off."""
    value = least
    held: dict[str, int] = {}
    lifted, playing = False, None
    switches = [f"{SWITCH}{k}" for k in lifting]
    found = earlier_taps(db, character, game, ("derangements", *switches), TEMPORARY)
    for tracker, amount, number in found:
        if number != playing:
            playing, lifted = number, False
            value = max(least, value)
        if tracker in switches:
            lifted = amount > 0
            if not lifted:
                value = max(least, value)
        elif tracker == "derangements":
            value = max(0 if lifted else least, min(value + amount, DERANGEMENT_TRAITS))
        else:
            held[tracker] = max(0, min(held.get(tracker, 0) + amount, 1))
    return max(least, value), held


def earlier_taps(
    db: Session,
    character: Character,
    game: PlayGame | None,
    trackers: Sequence[str],
    prefix: str | None = None,
) -> list[tuple[str, int, int]]:
    """Every change tap not undone on `trackers` (or on those starting `prefix`) in
    the character's games before `game` (or before the next game, for None), in
    the order they happened, each with its game's number."""
    undo = aliased(PlayEvent)
    which = PlayEvent.tracker.in_(trackers)
    if prefix is not None:
        which = which | PlayEvent.tracker.startswith(prefix)

    def read(ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, tuple[tuple[str, int, int], ...]]:
        found: dict[uuid.UUID, list[tuple[str, int, int]]] = {}
        for character_id, tracker, amount, number in db.execute(
            select(PlayGame.character_id, PlayEvent.tracker, PlayEvent.amount, PlayGame.number)
            .join(PlayGame, PlayEvent.game_id == PlayGame.id)
            .where(
                PlayGame.character_id.in_(ids),
                PlayEvent.kind == "change",
                which,
                ~select(undo.id).where(undo.undoes_id == PlayEvent.id).exists(),
            )
            .order_by(PlayGame.number, PlayEvent.happened_at, PlayEvent.id)
        ):
            found.setdefault(character_id, []).append((tracker, amount, number))
        return {k: tuple(v) for k, v in found.items()}

    # Every game's, for every character the request reads ahead for, kept for the
    # request: the games before `game` are picked out of them here.
    taps = request_cache.per_character(
        db, f"earlier_taps:{','.join(trackers)}:{prefix}", character.id, read, ()
    )
    return [t for t in taps if game is None or t[2] < game.number]


def carried_vitae(db: Session, character: Character, game: PlayGame | None, vitae: Vitae) -> int:
    """A ghoul's vitae as `game` starts: full before its first game, then where the
    games before left it, as only drinking refills it."""
    value = vitae.most
    for _, amount, _ in earlier_taps(db, character, game, ("blood", DRANK)):
        value = max(0, min(value + amount, vitae.most))
    return value


def held_items(db: Session, character: Character) -> tuple[HeldItem, ...]:
    """The items the character holds that it can equip, with the hands each takes
    and the pool modifiers its qualities make, by its home troupe's rules. A
    Vampiric Text is never equipped (#341)."""
    from horatio import quest_runs  # imports this module

    items = [i for i in equipment.items_of(db, character) if i.kind in EQUIPPED_KINDS]
    if not items:
        return ()
    # One a quest's consequence has out of use isn't equipped (horatio.quest_runs).
    out = quest_runs.out_of_use(db, [character.id])
    items = [i for i in items if i.id not in out]
    if not items:
        return ()
    rules = equipment.equipment_rules(db, character.splat, equipment.home_of(character))
    since = equipment.arrived(db, character, items)
    return tuple(
        HeldItem(
            id=str(item.id),
            name=item.name,
            kind=item.kind,
            hands=equipment.assess(
                rules,
                item.kind,
                equipment.item_qualities(item.qualities),
                item.grade,
                crafted=item.crafted,
            ).facts.hands,
            since=since.get(item.id, item.created_at),
            modifiers=tuple(equipment.item_modifiers(rules, item)),
        )
        for item in items
    )


def sheet_of(db: Session, character: Character) -> reference.Sheet:
    """The character's sheet as the powers file reads it (horatio.reference)."""
    rule_set = sheets.rules_for(db, character).rule_set
    return reference.Sheet.read(sheets.sheet_rows(db, character), rule_set)


def kept_picks(limits: "Limits") -> dict[str, list[str]]:
    """What was picked for the effects kept until undone, as a game starts (issue
    #821): each effect's options, and what was picked for an option of its own
    (issue #876: Body Weaponry's weapon qualities, kept as "Body Weaponry/Sharp")."""
    found: dict[str, list[str]] = {}
    for k in limits.kept:
        if not k.options or limits.switch(k.key) is None:
            continue
        top = play_effects.top(k.options)
        if top:
            found[k.key] = top
        for name, quality in play_effects.nested(k.options):
            if name in top and limits.switch(f"{k.key}/{name}") is not None:
                found.setdefault(f"{k.key}/{name}", []).append(quality)
    return found


def pick_options(
    rules: EquipmentRules,
    switches: Iterable[reference.Switch],
    foreign: frozenset[str] = frozenset(),
) -> dict[str, tuple[PickOption, ...]]:
    """What can be picked for each switch with `picks`: every quality of its kinds in
    the character's rules, in their order (issue #599), or only those it names; or
    the power's own options (issue #821), each saying what it does. A quality picked
    to be guarded against (Perfect Stance) changes no pool. On the character's own
    switches, an option for others only (issue #813: Bonecraft's Crippled) can't be
    picked; another's effect on it (`foreign`) keeps what was picked for it."""
    switches = list(switches)
    changes = {s.key: s.changes for s in switches}
    found: dict[str, tuple[PickOption, ...]] = {}
    for s in switches:
        picks = s.picks
        if picks is None:
            continue
        # An option's own picks are named for it (issue #876): "Body Weaponry: Accurate".
        by = s.key.rpartition("/")[2] if s.option_of is not None else s.key
        options: list[PickOption] = []
        kinds: list[str] = [*([picks.kind] if picks.kind else []), *picks.kinds]
        for kind in dict.fromkeys(kinds):
            for q in rules.qualities_of(kind):
                if picks.only and q.name not in picks.only:
                    continue
                options.append(
                    PickOption(
                        name=q.name,
                        play=f"Guarded against: {q.play}" if picks.immune else q.play,
                        page=q.page,
                        modifiers=()
                        if picks.immune
                        else tuple(equipment.picked_modifiers(rules, q.kind, q.name, by)),
                    )
                )
        for o in picks.options:
            if o.target == "other" and s.key not in foreign:
                continue
            words = [*changes.get(o.key, []), *([o.note] if o.note else [])]
            options.append(
                PickOption(
                    name=o.name,
                    play="; ".join(dict.fromkeys(words)),
                    page=o.page,
                    modifiers=tuple(
                        m
                        for q in o.qualities
                        if (q.kind, q.name) in rules.qualities
                        for m in equipment.picked_modifiers(rules, q.kind, q.name, s.key)
                    ),
                )
            )
        found[s.key] = tuple(options)
    return found


def fixed_qualities(
    rules: EquipmentRules, switches: Iterable[reference.Switch]
) -> dict[str, tuple[PickOption, ...]]:
    """The qualities each switch gives every time it is on (#820), such as Armor of
    Terra's Hardened and Ballistic, with what they do to the pools, as a picked
    quality's do. One the character's rules don't have is left out."""
    found: dict[str, tuple[PickOption, ...]] = {}
    for s in switches:
        if s.option_of is not None:
            # An option's qualities count while it is picked, as its pick's (issue #821).
            continue
        given = tuple(
            PickOption(
                name=known.name,
                play=known.play,
                page=known.page,
                modifiers=tuple(equipment.picked_modifiers(rules, q.kind, q.name, s.key)),
            )
            for q in s.qualities
            if (known := rules.qualities.get((q.kind, q.name))) is not None
        )
        if given:
            found[s.key] = given
    return found


def carried_equipped(
    db: Session, character: Character, game: PlayGame | None, limits: Limits
) -> tuple[tuple[str, str], ...]:
    """The items equipped as `game` starts (or the next game, for None): every
    earlier game's equip taps not undone, in the order they happened."""
    undo = aliased(PlayEvent)
    query = (
        select(PlayEvent)
        .join(PlayGame, PlayEvent.game_id == PlayGame.id)
        .where(
            PlayGame.character_id == character.id,
            PlayEvent.kind == "change",
            PlayEvent.tracker.startswith(EQUIP),
            ~select(undo.id).where(undo.undoes_id == PlayEvent.id).exists(),
        )
        .order_by(PlayGame.number, PlayEvent.happened_at, PlayEvent.id)
    )
    if game is not None:
        query = query.where(PlayGame.number < game.number)
    state: dict[str, Any] = {"equipped": []}
    for event in db.scalars(query):
        equip(state, limits, event)
    return tuple((key, at) for key, at in limits.still_equipped(state["equipped"]))


def last_drank(db: Session, character: Character) -> datetime | None:
    """When the character last drank vitae, by its taps: a drink not undone."""
    undo = aliased(PlayEvent)
    return db.scalar(
        select(func.max(PlayEvent.happened_at))
        .join(PlayGame, PlayEvent.game_id == PlayGame.id)
        .where(
            PlayGame.character_id == character.id,
            PlayEvent.kind == "change",
            PlayEvent.tracker == DRANK,
            PlayEvent.amount > 0,
            ~select(undo.id).where(undo.undoes_id == PlayEvent.id).exists(),
        )
    )


def derangement_flaws(rows: Sequence[sheets.SheetRow]) -> tuple[str, ...]:
    """The Derangement flaws on the sheet, each by its detail. These and a clan
    weakness's derangement (`weakness_derangements`) show the Derangement traits
    tracker of themselves; Dementation's is added on the Play View as a temporary one."""
    return tuple(
        r.trait.detail or r.definition.name
        for r in rows
        if r.category.key == "flaws" and r.definition.name == "Derangement"
    )


def weakness_derangements(
    rows: Sequence[sheets.SheetRow], rule_set: RuleSetData
) -> tuple[FromWeakness, ...]:
    """The derangements the character's clan weaknesses give, as named with the clan
    (horatio.clan_weaknesses): the Malkavian's (MET: VtM core, p. 57), the Ravnos's
    Compulsion (p. 76), the Vizier's Obsession (p. 44). None for a ghoul, who plays
    its domitor's for roleplay only."""
    traits = [r.as_rules_trait() for r in rows]
    return tuple(
        FromWeakness(w.asked.answer, w.name)
        for w in clan_weaknesses.carried(rule_set, traits)
        if w.asked is not None and w.asked.kind == "derangement"
    )


def malkavian(rows: Sequence[sheets.SheetRow], rule_set: RuleSetData) -> bool:
    """Malkavians always have 1 Derangement trait (MET: VtM core, p. 57): those who
    carry the Malkavian weakness (horatio.clan_weaknesses), so not a Golconda Seeker
    freed of it, nor a ghoul, who plays its domitor's for roleplay only."""
    traits = [r.as_rules_trait() for r in rows]
    return "Malkavian" in clan_weaknesses.carries(rule_set, traits)


def temporary_derangements(db: Session, character: Character) -> tuple[Temporary, ...]:
    def read(ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, tuple[Temporary, ...]]:
        found: dict[uuid.UUID, list[Temporary]] = {}
        for d in db.scalars(
            select(PlayDerangement)
            .where(PlayDerangement.character_id.in_(ids))
            .order_by(PlayDerangement.created_at, PlayDerangement.name, PlayDerangement.id)
        ):
            found.setdefault(d.character_id, []).append(
                Temporary(key=temporary_key(d.id), name=d.name, source=d.source)
            )
        return {k: tuple(v) for k, v in found.items()}

    return request_cache.per_character(db, "temporary_derangements", character.id, read, ())


def counters_of(db: Session, character: Character) -> list[PlayCounter]:
    """The character's own counters, removed ones too, in the order they were made."""

    def read(ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, tuple[PlayCounter, ...]]:
        found: dict[uuid.UUID, list[PlayCounter]] = {}
        for c in db.scalars(
            select(PlayCounter)
            .where(PlayCounter.character_id.in_(ids))
            .order_by(PlayCounter.created_at, PlayCounter.id)
        ):
            found.setdefault(c.character_id, []).append(c)
        return {k: tuple(v) for k, v in found.items()}

    return list(request_cache.per_character(db, "play_counters", character.id, read, ()))


def home_troupe(db: Session, character: Character) -> Troupe | None:
    troupe_id = character.home_troupe_id or character.owner_troupe_id
    return db.get(Troupe, troupe_id) if troupe_id else None


def blood_by_generation(dots: int) -> tuple[int, int]:
    """The Blood pool and Blood a turn of a vampire with `dots` of Generation."""
    return BLOOD_BY_GENERATION[min(max(dots, 0), 5)]


def blood_pool(dots: int, changes: Iterable[Mapping[str, Any]]) -> int:
    """The most Blood a vampire with `dots` of Generation holds, with what its flaws
    change (issue #1616), each a `blood_pool` entry in the rules data: `generation`
    works the pool out as with that many more or fewer dots, and `amount` adds to it,
    each from `from` dots up to `to` (Weak Stomach, core p. 266; Parasitic Infestation,
    Vol. 2 p. 275). Blood a turn stays as the Generation gives it."""
    held = [c for c in changes if c.get("from", 0) <= dots <= c.get("to", dots)]
    counted = dots + sum(c.get("generation", 0) for c in held)
    return max(1, blood_by_generation(counted)[0] + sum(c.get("amount", 0) for c in held))


def limits(db: Session, character: Character, game: PlayGame | None = None) -> Limits:
    """The sheet's limits for `game` (or a game not yet started). Influence is one
    pool a month, shared with downtimes (MET: VtM core, p. 510), so its counters
    start lower by what earlier games spent that no cycle has taken off yet."""
    if character.npc_form == "stock":
        return stock_limits(db, character)
    kind = npcs.kind_of(character) if character.npc_form == "sheeted" else None
    rows = sheets.sheet_rows(db, character)
    rule_set = sheets.rules_for(db, character).rule_set
    splat = SPLATS[character.splat]
    # A background staff have lowered counts at its lowered rating (#1373).
    lowered = lowered_backgrounds.lowered_by(db, character)

    def rated(row: sheets.SheetRow) -> int:
        rating = row.trait.rating or 0
        if row.category.key != "backgrounds":
            return rating
        moved = lowered.get((row.definition.name, row.trait.detail or ""), 0)
        return lowered_backgrounds.rating_now(rating, moved)

    ratings: dict[tuple[str, str], int] = {}
    for row in rows:
        key = (row.category.key, row.definition.name)
        ratings[key] = max(ratings.get(key, 0), rated(row))

    generation = ratings.get(("backgrounds", "Generation"), 0)
    _, per_turn = blood_by_generation(generation)
    blood = blood_pool(
        generation,
        [
            change
            for row in rows
            if row.trait.rating != 0
            for change in rule_set.trait_properties(row.category.key, row.definition.name).get(
                "blood_pool", ()
            )
        ],
    )
    troupe = home_troupe(db, character)
    house = troupe.starting_blood if troupe is not None else None
    # What its kind and splat leave off: a ghoul has no Beast, Humanity,
    # Generation or Feed, whatever its kind (horatio.rules.splats.Splat.panels).
    panels = both(kind.panels, splat.panels) if kind is not None else splat.panels
    blood_name = "Blood"
    if kind is not None and not kind.vampiric:
        # Its kind's resource stands in for Blood (MET: VTM ch. 12), from the kind
        # rather than from Generation, which it has none of; and it has no Morality
        # or Beast traits.
        resource = kind.resource
        generation, blood, per_turn, house = 0, resource.size, resource.per_turn, None
        blood_name = resource.name
    # A ghoul's spendable Blood is its vitae, which carries from game to game.
    vitae = splat.vitae
    if vitae is not None:
        blood, per_turn, house, blood_name = vitae.most, vitae.per_turn, None, "Vitae"
    health = tuple((level, ratings.get(("health_levels", level), 0)) for level in HEALTH_LEVELS)
    willpower = ratings.get(("willpower_sources", "Willpower"), 0)
    numbers = None
    if character.kind == "npc":
        # What staff set on this NPC stands in place of all that (#1691).
        numbers = npc_numbers(
            npcs.own_numbers(character), health, willpower, Resource(blood_name, blood, per_turn)
        )
        if numbers.own.resource_size is not None:
            house = None
        blood, per_turn = numbers.resource_size, numbers.resource_per_turn
        willpower = numbers.willpower
        health = tuple((level.name, level.boxes) for level in numbers.health)
        if vitae is not None:
            vitae = replace(vitae, most=blood, pool=max(vitae.pool, blood), per_turn=per_turn)
    path = next((r for r in rows if r.category.key == "paths"), None)

    expendables: list[Expendable] = []
    owed: dict[str, int] | None = None
    for row in rows:
        spec = rule_set.trait_properties(row.category.key, row.definition.name).get("uses_per_game")
        uses = uses_per_game(spec, rated(row), ratings) if spec is not None else 0
        if uses > 0:
            key = trait_key(row.category.key, row.definition.name, row.trait.detail)
            influence_type = play_influence.type_of_tracker(key)
            if influence_type is not None and owed is None:
                owed = {str(k): v for k, v in play_influence.owed(db, character, game).items()}
            spent = min(uses, owed.get(influence_type, 0)) if influence_type and owed else 0
            expendables.append(
                Expendable(
                    key=key,
                    name=row.definition.name,
                    detail=row.trait.detail,
                    group=row.category.name,
                    uses=uses - spent,
                    influence=influence_type,
                    owed=spent,
                )
            )
    counters = counters_of(db, character)
    expendables += [
        Expendable(
            key=counter_key(c.id),
            name=c.name,
            detail="",
            group="Counters",
            uses=c.uses,
            counter_id=c.id,
        )
        for c in counters
        if c.removed_at is None
    ]
    # Attacks and Boosts holding on the character move its Influences counters.
    expendables = influence_effects.play_uses(db, character, expendables)
    expendables += extra_tracks(numbers)
    # A game not started yet starts at half if the last downtime said so, unless its
    # troupe has since stopped tracking feeding (the mark is kept for if it starts again).
    half = game.half_blood if game is not None else character.half_blood_next_game
    beast = game.beast_start if game is not None else character.beast_next_game
    half = half and panels.feed and feeding_tracked(troupe)
    # Its flaws' Beast traits, as the night began, or before it does, as they are now.
    begun = game.beast_flaws if game is not None else None
    given = begun if begun is not None else beast_flaws(db, character, rows, rule_set)
    given = given if panels.beast else []
    beast = beast + sum(f["traits"] for f in given) if panels.beast else 0
    usual = blood if house is None else min(house, blood)
    starting = -(-blood // 2) if half else usual
    if vitae is not None:
        half, starting = False, carried_vitae(db, character, game, vitae)
    # A Malkavian's Derangement trait is its clan weakness, which a ghoul plays
    # for roleplay only.
    least = 1 if malkavian(rows, rule_set) else 0
    switches = tuple(reference.switches(rows, rule_set))
    lifting = [s.key for s in switches if s.lifts_weakness]
    traits, held = carried(db, character, game, least, lifting)
    kept = play_effects.held(db, character, game)
    sheet = reference.Sheet.read(rows, rule_set)
    # An effect another character's power left on this one counts as its switch does,
    # though this sheet hasn't the power (issue #823), less what its own traits rule
    # out (issue #813: Scar Tissue takes no beneficial Bonecraft alteration).
    own = {s.key for s in switches}
    foreign = tuple(
        f
        for key in dict.fromkeys(k.key for k in kept if k.key not in own)
        for f in reference.switch_for(key, sheet)
    )
    switches += foreign
    # Another's effect of a power this sheet has too (issue #813: Bonecraft used on a
    # Tzimisce) counts with every option it was picked with, whichever trait of the
    # user's added it, though this sheet couldn't pick it.
    known = {s.key for s in switches}
    switches += tuple(
        f
        for key in dict.fromkeys(
            k.key for k in kept if k.key in own and k.source_character_id != character.id
        )
        for f in reference.switch_for(key, sheet)[1:]
        if f.key not in known
    )
    listed = retainers.read(db, character)
    former = retainers.former(db, character, listed)
    found = Limits(
        generation=generation,
        blood=blood,
        blood_per_turn=per_turn,
        starting_blood=starting,
        half_blood=half,
        beast_start=min(beast, BEAST_TRAITS),
        beast_flaws=tuple(given),
        willpower=willpower,
        numbers=numbers,
        willpower_start=game.willpower_start if game is not None else None,
        willpower_lent=lent_teaching(db, character, game),
        health=health,
        morality=(path.trait.rating or 0) if path and panels.morality else 0,
        morality_name=path.definition.name if path and panels.morality else None,
        expendables=tuple(expendables),
        removed={counter_key(c.id): c.name for c in counters if c.removed_at is not None},
        derangements=traits,
        derangements_least=least,
        flaws=derangement_flaws(rows),
        weakness_derangements=weakness_derangements(rows, rule_set),
        temporary=temporary_derangements(db, character),
        held=held,
        switches=switches,
        options=pick_options(
            rule_set.equipment, switches, frozenset(f.key for f in foreign if not f.option_of)
        ),
        kept=kept,
        foreign=frozenset(f.key for f in foreign),
        fixed=fixed_qualities(rule_set.equipment, switches),
        forms=reference.forms_at_once(sheet),
        blood_name=blood_name,
        trackers=trackers_for(panels),
        panels=panels,
        retainers=tuple(
            RetainerTrack(
                key=retainers.tracker(r),
                name=r.name or (r.given.kind if r.given else ""),
                health=retainers.health(r),
                blood=retainers.GHOUL_BLOOD if r.ghoul else 0,
                animal=r.animal,
                was=tuple(
                    sorted(k for k, now in former.now.items() if now == retainers.tracker(r))
                ),
            )
            for r in listed
        ),
        retainers_gone=former.names,
        summons=tuple(reference.summons(rows, rule_set)),
        vitae=vitae,
        items=held_items(db, character),
        charges=tuple(reference.counters(rows, rule_set)),
    )
    if not found.items:
        return found
    return replace(found, equipped=carried_equipped(db, character, game, found))


def beast_flaws(
    db: Session, character: Character, rows: Sequence[sheets.SheetRow], rule_set: RuleSetData
) -> list[dict[str, Any]]:
    """The Beast traits its flaws start an evening with (Conspicuous Consumption, core
    p. 261), as a game keeps them."""
    for_now = lasting_conditions.flaws_on(db, character)
    return [
        {"name": f.name, "page": f.page, "traits": f.start}
        for f in flaws_in_play.beast_given(rows, for_now, rule_set)
        if f.start
    ]


def lent_teaching(db: Session, character: Character, game: PlayGame | None) -> int:
    """Willpower rest doesn't bring back: out teaching (horatio.teaching), and held by
    an Epic quest under way (The Burden of Heroism, horatio.quest_runs)."""
    from horatio import quest_runs, teaching  # import this module

    return teaching.lent(db, character, game) + quest_runs.willpower_held(db, character)


def numbers(db: Session, npc: Character) -> Numbers:
    """What an NPC has: its health levels, Willpower, resource, extra tracks and notes
    beside health, as staff set them, or else as Horatio works them out, with Horatio's
    beside each (#1691). For any NPC, sheeted or stock; each member's, for a group."""
    found = limits(db, npc).numbers
    if found is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Only an NPC has numbers of its own.")
    return found


def extra_tracks(numbers: Numbers | None) -> list[Expendable]:
    """An NPC's extra tracks (#1691), each a limited use, full as a game starts."""
    return [
        Expendable(
            key=npcs.track_key(t.id), name=t.name, detail="", group=EXTRA_TRACKS, uses=t.boxes
        )
        for t in (numbers.tracks if numbers else ())
    ]


def stock_limits(db: Session, character: Character) -> Limits:
    """A Stock NPC's trackers, from its stat block (MET: VTM p. 490): its kind's
    resource, full at each game and spent as the kind says, and its health levels
    (twice its rating for a werewolf or a Blood Brother); for a group, each member's.
    An Epic one has Willpower too, and one of a kind with pools of its own (True
    Faith traits, miracles a night) has each, full as a game starts (#1382): a single
    one, as a group's members share its stat block but not these. A group staff gave
    Willpower has it for each member (#1691)."""
    row, book = npcs.book_block(db, character)
    numbers = stock_numbers(npcs.own_numbers(character), book)
    block = with_own(book, numbers.own)
    resource = block.resource
    group = row.count > 1
    trackers = STOCK_TRACKERS | ({"willpower"} if block.willpower else set())
    pools = [
        Expendable(key=npcs.pool_key(p.name), name=p.name, detail="", group="Stock", uses=p.most)
        for p in block.pools
        if p.most > 0
    ]
    return Limits(
        generation=0,
        blood=resource.size,
        blood_per_turn=resource.per_turn,
        starting_blood=resource.size,
        willpower=0 if group else block.willpower,
        health=((STOCK_HEALTH, block.health),),
        morality=0,
        morality_name=None,
        # A kind with nothing to spend (a drone) has a pool of 0, which the Play View leaves out.
        blood_name=resource.name or "Blood",
        expendables=() if group else (*pools, *extra_tracks(numbers)),
        # A group's members each have their own (issue #1056), and it none of its own.
        trackers=frozenset() if group else frozenset(trackers),
        members=row.count if group else 0,
        member_willpower=block.willpower if group and numbers.own.willpower is not None else 0,
        numbers=numbers,
    )


def switch_off(
    state: dict[str, Any], limits: Limits, key: str, said: list[str] | None = None
) -> None:
    """Switch a form or power off: the damage in its wound levels goes with them,
    and Blood over the usual most."""
    on: list[str] = state["on"]
    if key not in on:
        return
    # Its own options picked go with it (issue #821).
    going = {key, *(k for k in on if k.startswith(f"{key}/"))}
    lost = lose_levels(state, limits, going)
    for k in going:
        on.remove(k)
    # Using it again means picking its qualities again (Vol. 2 p. 232), and those of
    # its options picked (issue #876).
    for k in going:
        state.get("picked", {}).pop(k, None)
    trim_blood(state, limits, on)
    if said is not None and lost:
        said.append(f"{lost} damage in its levels gone")


def trim_blood(state: dict[str, Any], limits: Limits, on: Sequence[str]) -> None:
    """Blood over the most it can stand at goes, as when a power that raised the pool
    ends; Blood a power keeps past the pool stays while that power is on (#854)."""
    top = limits.blood_top(on)
    if top is not None:
        state["blood"] = min(state["blood"], top)


def lose_levels(state: dict[str, Any], limits: Limits, keys: Collection[str]) -> int:
    """Take the damage marked in the wound levels these switches add, as the levels go
    with them (Vol. 2 p. 55), and say how much went."""
    marks: list[str] = state["health"]
    lost = [
        i for i, owner in enumerate(limits.boxes(state["on"])) if owner in keys and i < len(marks)
    ]
    for i in reversed(lost):
        del marks[i]
    return len(lost)


def forms_displaced(
    limits: Limits, on: Sequence[str], form: reference.Switch
) -> list[reference.Switch]:
    """The forms on that turning `form` on ends, in the order they were switched on:
    those it doesn't combine with past the character's limit, oldest first, and any
    other form of the same power."""
    clash = [
        s
        for s in limits.on(on)
        if s.form and s.key not in form.combines and form.key not in s.combines
    ]
    others = [s for s in clash if s.origin != form.origin]
    gone = {s.key for s in clash if s.origin == form.origin}
    gone |= {s.key for s in others[: max(0, len(others) - (limits.forms_now(on) - 1))]}
    return [s for s in clash if s.key in gone]


def switch(
    state: dict[str, Any], limits: Limits, key: str, amount: int, said: list[str] | None = None
) -> tuple[int, int]:
    """Switch a form or power on (amount > 0) or off. A form turns off any other
    form it does not combine with (core p. 114; Vol. 2 p. 82), or with Ravenous
    Conglomeration those past its limit, first on first off, and any other form of
    the same power (Vol. 2 p. 249)."""
    on: list[str] = state.setdefault("on", [])
    before = int(key in on)
    found = limits.switch(key)
    if found is not None and found.kept:
        # A kept switch is on while its effect is (horatio.play_effects): what is on
        # comes from the effects, which the tap started or ended as it arrived. Used
        # again, it is a new application, whose options are picked again (issue #821).
        if amount > 0 and before:
            options = [k for k in on if k.startswith(f"{key}/")]
            lose_levels(state, limits, options)
            for k in options:
                on.remove(k)
            for k in (key, *options):
                state.get("picked", {}).pop(k, None)
        return (0, 1) if amount > 0 else (1, 0)
    if amount > 0 and not before and found is not None:
        if found.form:
            for other in forms_displaced(limits, on, found):
                if said is not None:
                    said.append(f"out of {other.name}")
                switch_off(state, limits, other.key, said)
        on.append(key)
    elif amount < 0 and before:
        switch_off(state, limits, key, said)
    return before, int(key in on)


def pick(
    state: dict[str, Any], limits: Limits, tracker: str, amount: int, said: list[str] | None = None
) -> tuple[int, int]:
    """Pick a quality for a power that is on (amount > 0), or drop it. Past the
    power's count, the oldest picked goes."""
    found = limits.option(tracker)
    if found is None:
        return 0, 0
    switch, option = found
    picked: dict[str, list[str]] = state.setdefault("picked", {})
    now = list(picked.get(switch.key, []))
    before = int(option.name in now)
    count = switch.picks.count if switch.picks else 0
    dropped: list[str] = []
    if amount > 0 and not before and switch.key in state.get("on", []):
        # Another amount of the same option is one choice with it (issue #824).
        for other in same_option(switch, option.name):
            if other in now:
                now.remove(other)
                dropped.append(other)
                if said is not None:
                    said.append(f"in place of {other}")
        while now and len(now) >= count:
            gone = now.pop(0)
            dropped.append(gone)
            if said is not None:
                said.append(f"dropped {gone} ({count} at most)")
        now.append(option.name)
    elif amount < 0 and before:
        now.remove(option.name)
        dropped.append(option.name)
    if now:
        picked[switch.key] = now
    else:
        picked.pop(switch.key, None)
    # A power's own option is a switch of its own, on while picked (issue #821).
    on: list[str] = state.setdefault("on", [])
    gone = {k for name in dropped if (k := f"{switch.key}/{name}") in on}
    if gone:
        lost = lose_levels(state, limits, gone)
        for k in gone:
            on.remove(k)
            # What was picked for it goes with it (issue #876: Body Weaponry's weapon).
            picked.pop(k, None)
        trim_blood(state, limits, on)
        if said is not None and lost:
            said.append(f"{lost} damage in its levels gone")
    added = f"{switch.key}/{option.name}"
    if option.name in now and added not in on and limits.switch(added) is not None:
        on.append(added)
    return before, int(option.name in now)


def same_option(switch: reference.Switch, name: str) -> list[str]:
    """The other amounts of the option `name` is one amount of (issue #824): "Tough: 1"
    and "Tough: 3" for "Tough: 2"; none for an option without amounts."""
    options = switch.picks.options if switch.picks else []
    base = next((o.base for o in options if o.name == name), None)
    if base is None:
        return []
    return [o.name for o in options if o.base == base and o.name != name]


def equip(
    state: dict[str, Any], limits: Limits, event: PlayEvent, said: list[str] | None = None
) -> tuple[int, int] | None:
    """Equip an item (amount > 0) or take it off, putting away what it would
    replace. None for an item the character doesn't hold, or has held only since
    the server had the tap."""
    item = limits.item(event.tracker.removeprefix(EQUIP))
    if item is None or event.created_at < item.since:
        return None
    worn: list[list[str]] = limits.still_equipped(state.get("equipped", []))
    before = int(any(key == item.id for key, _ in worn))
    if event.amount > 0 and not before:
        for gone, how in limits.displaced(worn, item):
            worn = [w for w in worn if w[0] != gone.id]
            if said is not None:
                said.append(how)
        worn.append([item.id, event.created_at.isoformat()])
    elif event.amount < 0 and before:
        worn = [w for w in worn if w[0] != item.id]
    state["equipped"] = worn
    return before, int(any(key == item.id for key, _ in worn))


def apply(
    state: dict[str, Any], limits: Limits, event: PlayEvent, said: list[str] | None = None
) -> tuple[int, int] | None:
    """Apply one change to `state`, and say what the tracker was before and after
    (for health, boxes marked). None for a note, or a tracker the sheet lacks.
    What switching a form or power did besides goes in `said`."""
    if event.kind != "change":
        return None
    most = limits.most(event.tracker, state.get("on", []))
    if most is None:
        return None
    if event.tracker.startswith(SWITCH):
        found = switch(state, limits, event.tracker.removeprefix(SWITCH), event.amount, said)
        # A weakness back, so is a Malkavian's lasting Derangement trait.
        least = limits.least("derangements", state["on"])
        state["derangements"] = max(least, state["derangements"])
        return found
    if event.tracker.startswith(PICK):
        return pick(state, limits, event.tracker, event.amount, said)
    if event.tracker.startswith(EQUIP):
        return equip(state, limits, event, said)
    if event.tracker.startswith(ALLY):
        return ally(state, limits, event.tracker, event.amount)
    if marked(event.tracker):
        marks: list[str] = (
            state["health"]
            if event.tracker == "health"
            else state.setdefault("members", {}).setdefault(member_number(event.tracker), [])
        )
        before = len(marks)
        damage = event.damage or "normal"
        if event.amount > 0:
            marks.extend([damage] * max(0, min(event.amount, most - len(marks))))
        else:
            for _ in range(-event.amount):
                if damage not in marks:
                    break
                del marks[len(marks) - 1 - marks[::-1].index(damage)]
        return before, len(marks)
    if struck(event.tracker):
        # Not struck off unless a tap did it, whatever the state was started with.
        before = state["uses"].get(event.tracker, 0)
        state["uses"][event.tracker] = max(0, min(before + event.amount, most))
        return before, state["uses"][event.tracker]
    if event.tracker.startswith(TEMPORARY):
        before = state["held"].get(event.tracker, 0)
        state["held"][event.tracker] = max(0, min(before + event.amount, most))
        return before, state["held"][event.tracker]
    if limits.vitae is not None and event.tracker in ("blood", DRANK):
        return change_vitae(state, limits.vitae, event.amount)
    if event.tracker in TRACKERS:
        before = state[event.tracker]
        if event.tracker == "blood" and limits.blood_over(state.get("on", [])):
            # Kept past the pool while the power lasts (#854); a tap made while the
            # Blood stands over the pool takes nothing more than it brings.
            most = max(most, before + max(event.amount, 0))
        least = limits.least(event.tracker, state.get("on", []))
        state[event.tracker] = max(least, min(before + event.amount, most))
        return before, state[event.tracker]
    tracker = event.tracker
    if tracker.startswith(RETAINER):
        tracker = limits.retainer_now(tracker)
    before = state["uses"].get(tracker, most)
    state["uses"][tracker] = max(0, min(before + event.amount, most))
    return before, state["uses"][tracker]


def ally(
    state: dict[str, Any], limits: Limits, tracker: str, amount: int
) -> tuple[int, int] | None:
    """Call up an ally (amount > 0), fresh, or dismiss it; or change an ally's health
    or Blood while it is out. A tap on one not out changes nothing."""
    found = limits.ally(tracker)
    if found is None:
        return None
    slot, what = found
    out: list[str] = state.setdefault("allies", [])
    uses: dict[str, int] = state["uses"]
    if what is None:
        before = int(slot.key in out)
        if amount > 0 and not before:
            out.append(slot.key)
            # Called up again, it is a new one: every level clear.
            uses.update(slot.trackers())
        elif amount < 0 and before:
            out.remove(slot.key)
        return before, int(slot.key in out)
    most = slot.trackers()[tracker]
    before = uses.get(tracker, most)
    if slot.key in out:
        uses[tracker] = max(0, min(before + amount, most))
    return before, uses[tracker] if slot.key in out else before


def change_vitae(state: dict[str, Any], vitae: Vitae, amount: int) -> tuple[int, int]:
    """Spend or drink a ghoul's vitae (core p. 297): never more than its most, and
    drunk into a full pool it takes the place of human Blood. Human Blood is never
    spent."""
    before = state["blood"]
    state["blood"] = max(0, min(before + amount, vitae.most))
    human = state.setdefault("human", vitae.pool - before)
    state["human"] = max(0, min(human, vitae.pool - state["blood"]))
    return before, state["blood"]


def in_order(events: Iterable[PlayEvent]) -> list[PlayEvent]:
    """The order taps happened in on their devices; ties in the order they arrived."""
    return sorted(events, key=lambda e: (e.happened_at, e.id))


@dataclass
class Replay:
    state: dict[str, Any]
    # Each change's tracker before and after, by event id.
    changes: dict[uuid.UUID, tuple[int, int] | None]
    undone: set[uuid.UUID]
    # What switching a form or power also did, for the log, by event id.
    said: dict[uuid.UUID, list[str]] = field(default_factory=dict[uuid.UUID, list[str]])
    # What each undone change would have changed where it happened, for one that
    # arrived already undone and so never changed anything (issue #808).
    would: dict[uuid.UUID, tuple[int, int] | None] = field(
        default_factory=dict[uuid.UUID, tuple[int, int] | None]
    )


def replay(limits: Limits, events: Sequence[PlayEvent]) -> Replay:
    """The game's trackers after its taps, skipping those undone. An undone tap
    keeps what it changed when it was made, for the log."""
    undone = {e.undoes_id for e in events if e.kind == "undo" and e.undoes_id is not None}
    state = limits.start()
    changes: dict[uuid.UUID, tuple[int, int] | None] = {}
    would: dict[uuid.UUID, tuple[int, int] | None] = {}
    said: dict[uuid.UUID, list[str]] = {}
    for event in in_order(events):
        if event.kind == "undo":
            continue
        if event.id in undone:
            would[event.id] = apply(copy.deepcopy(state), limits, event, [])
            continue
        said[event.id] = []
        changes[event.id] = apply(state, limits, event, said[event.id])
    return Replay(state, changes, undone, {k: v for k, v in said.items() if v}, would)


def game_events(db: Session, game: PlayGame) -> list[PlayEvent]:
    return list(db.scalars(select(PlayEvent).where(PlayEvent.game_id == game.id)))


def games_events(db: Session, games: Collection[PlayGame]) -> dict[uuid.UUID, list[PlayEvent]]:
    """`game_events` for each of `games` at once, by game id."""
    found: dict[uuid.UUID, list[PlayEvent]] = {g.id: [] for g in games}
    if found:
        for event in db.scalars(select(PlayEvent).where(PlayEvent.game_id.in_(found))):
            found[event.game_id].append(event)
    return found


def refresh(db: Session, game: PlayGame, limits: Limits) -> Replay:
    """Replay a game after taps arrive, keeping each change and the state. A tap
    undone before it ever counted (sent with its undo, from a phone that was slow
    or offline) takes what it would have changed, so the log reads as the phone did.
    The first tap begins the night, which keeps the Beast traits its flaws gave: a flaw
    gained or lost after it counts from the next."""
    events = game_events(db, game)
    if events and game.beast_flaws is None:
        game.beast_flaws = [dict(f) for f in limits.beast_flaws]
    result = replay(limits, events)
    for event in events:
        if event.id in result.changes:
            event.before, event.after = result.changes[event.id] or (None, None)
        elif event.id in result.would and event.before is None and event.after is None:
            event.before, event.after = result.would[event.id] or (None, None)
    game.state = result.state
    return result


def describe(
    event: PlayEvent,
    limits: Limits,
    target: PlayEvent | None = None,
    said: Sequence[str] = (),
) -> str:
    """The tap as the log reads it: "Blood 7 → 6", "Turned into fight form"."""
    if event.upkeep is not None:
        return upkeep_text(event, limits)
    if event.kind == "note":
        if event.tracker == play_status.SOURCE_NOTE:
            return "Source of abiding status changed"
        if event.on_other is not None:
            from horatio import play_on_others  # imports this module

            return play_on_others.text(event.on_other)
        return "Note"
    if event.kind == "undo":
        text = f"Undid: {describe(target, limits)}" if target is not None else "Undid a tap"
        # An item that had moved on stays where it is; so does what a power did to
        # another character, once it has moved on.
        stayed = (event.equipment or {}).get("refused") or (event.on_other or {}).get("refused")
        return f"{text}. {stayed}" if stayed else text
    if event.tracker.startswith((equipment.ITEM, equipment.USE)):
        return equipment.tap_text(event.equipment or {})
    name = limits.name(event.tracker)
    if event.learned is not None:
        about = f"{event.learned['name']}'s {event.learned['status']}"
        if event.before is None or event.after is None:
            return f"Learned about {about}"
        if event.after < event.before:
            return f"Learned about {about}: {name} {event.before} → {event.after}"
        return f"Learned nothing about {about}: no {name} left"
    if play_status.is_status(event.tracker):
        if event.held_status is not None:
            name = event.held_status["name"]
        elif event.tracker.startswith(play_status.HELD):
            return "Spent a fleeting status already gone"
        if event.amount > 0:
            return f"{name} back"
        return f"Spent {name} for good" if event.held_status else f"Spent {name}"
    if event.tracker.startswith(SWITCH):
        found = limits.switch(event.tracker.removeprefix(SWITCH))
        if found is not None and found.form:
            text = f"Turned into {name}" if event.amount > 0 else f"Out of {name}"
        else:
            text = f"{name} on" if event.amount > 0 else f"{name} off"
        return f"{text}: {', '.join(said)}" if said else text
    if event.tracker.startswith(PICK):
        power, quality = limits.picked(event.tracker)
        text = (
            f"Picked {quality} for {power}"
            if event.amount > 0
            else f"Dropped {quality} from {power}"
        )
        return f"{text}: {', '.join(said)}" if said else text
    if event.tracker.startswith(EQUIP):
        text = f"Equipped {name}" if event.amount > 0 else f"Unequipped {name}"
        return f"{text}: {', '.join(said)}" if said else text
    if event.tracker.startswith(ALLY) and "/" not in event.tracker:
        return f"Called up {name}" if event.amount > 0 else f"Dismissed {name}"
    if event.tracker.startswith(TEMPORARY):
        return f"Temporary derangement {'added' if event.amount > 0 else 'removed'}: {name}"
    if event.tracker == DRANK:
        text = f"Drank {event.amount} vitae"
        if event.before is not None and event.after is not None:
            text += f": Vitae {event.before} → {event.after}"
        return text
    if struck(event.tracker):
        whose = name.removesuffix(": struck off")
        text = f"{whose}: struck off" if event.amount > 0 else f"{whose}: back in the fight"
        return text if event.before is not None else f"{text} (not on the sheet now)"
    if marked(event.tracker):
        verb = "took" if event.amount > 0 else "healed"
        whose = "Health" if event.tracker == "health" else name.removesuffix(": health")
        text = f"{whose}: {verb} {abs(event.amount)} {event.damage or 'normal'}"
        if event.before is not None and event.after is not None:
            return f"{text} ({event.before} → {event.after} marked)"
        return f"{text} (not on the sheet now)"
    if event.before is not None and event.after is not None:
        return f"{name} {event.before} → {event.after}"
    sign = "+" if event.amount > 0 else "−"
    return f"{name} {sign}{abs(event.amount)} (not on the sheet now)"


def upkeep_text(event: PlayEvent, limits: Limits) -> str:
    """Retainer upkeep the night began with (horatio.retainer_upkeep):
    "Retainer upkeep: −2 Blood (Bocephus, Marta)"."""
    names = ", ".join((event.upkeep or {}).get("retainers", []))
    if event.kind == "note":
        return f"Retainer upkeep not paid: {names} neglected"
    return f"Retainer upkeep: −{abs(event.amount)} {limits.name(event.tracker)} ({names})"


# --- Games -------------------------------------------------------------------


def current_game(db: Session, character: Character) -> PlayGame | None:
    def read(ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, PlayGame]:
        found: dict[uuid.UUID, PlayGame] = {}
        for game in db.scalars(
            select(PlayGame).where(PlayGame.character_id.in_(ids), PlayGame.ended_at.is_(None))
        ):
            found.setdefault(game.character_id, game)
        return found

    return request_cache.per_character(db, "current_game", character.id, read, None)


def start_game(db: Session, character: Character) -> PlayGame:
    """The character's game now, starting their first if they have none."""
    found = current_game(db, character)
    if found is not None:
        return found
    last = db.scalar(select(func.max(PlayGame.number)).where(PlayGame.character_id == character.id))
    game = PlayGame(
        character_id=character.id,
        number=(last or 0) + 1,
        state={},
        half_blood=character.half_blood_next_game,
        beast_start=character.beast_next_game,
    )
    character.half_blood_next_game = False
    character.beast_next_game = 0
    db.add(game)
    db.flush()
    return game


def add_beast(db: Session, character: Character, amount: int) -> None:
    """Add Beast traits to the character's next game (a diablerie does, p. 306): to the
    game it is in if that has had no taps yet, as it is not really started, else to the
    one the next reset starts."""
    game = current_game(db, character)
    if game is not None and not game_events(db, game):
        game.beast_start += amount
    else:
        character.beast_next_game += amount
    db.flush()


def reset(db: Session, character: Character, actor: User, *, troupe_id: uuid.UUID | None) -> bool:
    """End the character's game, keeping it, and start the next. A game with no
    taps is already as a new one would be, so it is left as it is. Says whether
    there was a game to end. The caller holds the character's lock."""
    game = current_game(db, character)
    if game is None or not game_events(db, game):
        return False
    refresh(db, game, limits(db, character, game))
    # What was picked for an effect kept until undone stays with it (issue #821).
    play_effects.keep_options(db, character, game.state.get("picked", {}))
    game.ended_at = datetime.now(UTC)
    game.ended_by_id = actor.id
    db.flush()
    start_game(db, character)
    audit.record(
        db, actor, "play.reset", troupe_id=troupe_id, character_id=character.id, game=game.number
    )
    # A game ending can end negative status.
    sect_status.expire(db, character, actor)
    return True


@dataclass(frozen=True)
class Tap:
    """A tap as a device sends it (see horatio.api.play.TapIn)."""

    id: uuid.UUID
    happened_at: datetime
    kind: str
    game_id: uuid.UUID | None = None
    tracker: str = ""
    amount: int = 0
    damage: str | None = None
    note: str = ""
    undoes: uuid.UUID | None = None
    # An influence spend's details; None when the player skipped them.
    influence: play_influence.Details | None = None
    # Adding a temporary derangement: its name and where it came from.
    derangement: tuple[str, str] | None = None
    # A Leadership use spent learning about another's status (horatio.play_others).
    learned: dict[str, Any] | None = None
    # Giving an item ("item:<id>"): the character it goes to; None discards it.
    given_to: uuid.UUID | None = None
    # A power used on another character (a note, issue #823): whom, and what.
    on_other: "play_on_others.Use | None" = None


def name_temporary(db: Session, character: Character, actor: User, tap: Tap) -> None:
    """Keep the name of a temporary derangement a tap adds for the first time. A
    tap on one that was never added, or on another character's, is refused."""
    derangement_id = temporary_id(tap.tracker)
    if derangement_id is None:
        return
    found = db.get(PlayDerangement, derangement_id)
    if found is not None:
        if found.character_id != character.id:
            raise HTTPException(
                status.HTTP_409_CONFLICT, "That derangement is another character's."
            )
        return
    if tap.amount < 0 or tap.derangement is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such derangement.")
    name, source = tap.derangement
    db.add(
        PlayDerangement(
            id=derangement_id,
            character_id=character.id,
            name=name.strip(),
            source=source.strip(),
            created_by_id=actor.id,
        )
    )
    db.flush()


def undone_already(db: Session, event: PlayEvent) -> bool:
    return db.scalar(select(PlayEvent.id).where(PlayEvent.undoes_id == event.id)) is not None


def record(db: Session, character: Character, actor: User, taps: Sequence[Tap]) -> None:
    """Record taps from a device, in the games they were made in, and replay
    those games. A tap already recorded (sent again after a lost reply) is
    skipped, as is an undo of something already undone. The caller holds the
    character's lock. Influence spent, and undone, is logged and owed as it
    arrives (horatio.play_influence). A character whose player is suspended takes
    none (horatio.suspensions)."""
    from horatio import play_on_others, retainer_upkeep  # import this module

    suspensions.refuse_character(db, character)
    ids = [t.id for t in taps] + [t.undoes for t in taps if t.undoes is not None]
    existing = {
        e.client_id: (e, character_id)
        for e, character_id in db.execute(
            select(PlayEvent, PlayGame.character_id)
            .join(PlayGame, PlayEvent.game_id == PlayGame.id)
            .where(PlayEvent.client_id.in_(ids))
        )
    }
    if any(character_id != character.id for _, character_id in existing.values()):
        raise HTTPException(status.HTTP_409_CONFLICT, "That tap belongs to another character.")
    games = {
        g.id: g for g in db.scalars(select(PlayGame).where(PlayGame.character_id == character.id))
    }
    touched: dict[uuid.UUID, PlayGame] = {}
    # The night's first taps begin it, and its Retainer upkeep is taken then.
    open_game = next((g for g in games.values() if g.ended_at is None), None)
    beginning = open_game is None or (open_game.upkeep is None and not game_events(db, open_game))
    first_at: dict[uuid.UUID, datetime] = {}
    vitae = SPLATS[character.splat].vitae is not None
    # The earliest game whose Derangement traits (or a ghoul's vitae) these taps change.
    carried: int | None = None
    latest = datetime.now(UTC) + CLOCK_SLACK
    own: Limits | None = None

    def kept_switch(tracker: str) -> reference.Switch | None:
        """The kept switch a tap is on (issue #822), if the sheet has it."""
        nonlocal own
        key = tracker.removeprefix(SWITCH)
        if not tracker.startswith(SWITCH) or key not in reference.catalogue().kept_keys:
            return None
        if own is None:
            own = limits(db, character)
        found = own.switch(key)
        # A power used only on others, or another's effect on this one, isn't the
        # character's own to switch (issue #823).
        if found is None or not found.kept or found.target == "other" or key in own.foreign:
            return None
        return found

    for tap in taps:
        if tap.id in existing:
            continue
        happened_at = (
            tap.happened_at if tap.happened_at.tzinfo else tap.happened_at.replace(tzinfo=UTC)
        )
        target: PlayEvent | None = None
        if tap.kind == "undo":
            found = existing.get(tap.undoes) if tap.undoes else None
            target = found[0] if found else None
            if target is None or target.kind == "undo" or undone_already(db, target):
                continue
            game = games[target.game_id]
        elif tap.game_id is not None:
            if tap.game_id not in games:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "No such game.")
            game = games[tap.game_id]
        else:
            game = start_game(db, character)
            games[game.id] = game
        if tap.kind == "change":
            name_temporary(db, character, actor, tap)
        event = PlayEvent(
            game_id=game.id,
            client_id=tap.id,
            actor_id=actor.id,
            happened_at=min(happened_at, latest),
            kind=tap.kind,
            tracker=tap.tracker if tap.kind == "change" else "",
            amount=tap.amount if tap.kind == "change" else 0,
            damage=tap.damage if marked(tap.tracker) and tap.kind == "change" else None,
            note=tap.note.strip(),
            undoes_id=target.id if target is not None else None,
            learned=tap.learned if tap.kind == "change" else None,
        )
        db.add(event)
        db.flush()
        first_at[game.id] = min(first_at.get(game.id, event.happened_at), event.happened_at)
        if target is not None:
            play_influence.cancel(db, actor, target)
            if target.held_status is not None:
                play_status.give_back(db, character, actor, target.held_status)
            if target.equipment is not None:
                event.equipment = equipment.undo_tap(db, actor, target.equipment)
            if (kept := kept_switch(target.tracker)) is not None:
                play_effects.on_undo(db, actor, target, kept.name)
            if target.on_other is not None:
                event.on_other = play_on_others.undo(db, character, actor, target)
        elif event.kind == "note" and tap.on_other is not None:
            event.on_other = play_on_others.apply(db, character, actor, event, tap.on_other)
        elif event.kind == "change":
            play_influence.spend(db, character, actor, event, tap.influence)
            if event.amount < 0 and event.tracker.startswith(play_status.HELD):
                event.held_status = play_status.spend_held(
                    db, character, actor, event.tracker, event.note
                )
                play_influence.status_spent(db, character, actor, event)
            if event.amount < 0 and event.tracker.startswith(equipment.ITEM):
                event.equipment = equipment.by_tap(
                    db, character, actor, event.tracker, tap.given_to, event.note
                )
            if event.amount < 0 and event.tracker.startswith(equipment.USE):
                event.equipment = equipment.use_tap(db, character, event.tracker)
            if (kept := kept_switch(event.tracker)) is not None:
                play_effects.on_tap(db, character, actor, event, kept.key, kept.name)
        existing[tap.id] = (event, character.id)
        touched[game.id] = game
        if carries((target or event).tracker, vitae):
            carried = game.number if carried is None else min(carried, game.number)
    for game in touched.values():
        # A game's first tap begins it: the titles held then are kept with it, and
        # its Retainer upkeep is taken. One begun before upkeep was played takes none.
        play_status.begin(db, character, game)
        if game.ended_at is None and game.upkeep is None:
            if beginning:
                retainer_upkeep.begin(db, character, actor, game, at=first_at[game.id])
            else:
                game.upkeep = {}
        refresh(db, game, limits(db, character, game))
    # Derangement traits and a ghoul's vitae carry from game to game, so a late tap
    # in a game already over moves where each game after it started them.
    if carried is not None:
        for game in games.values():
            if game.number > carried and game.id not in touched:
                refresh(db, game, limits(db, character, game))
    db.flush()
