"""An NPC's own numbers (issue #1691): what staff set in place of what Horatio works
out, for an NPC with more or less than the book gives it. Its health levels, its
Willpower, and its resource (Blood, Rage) with how much it can spend a turn; extra
tracks of boxes (armour, an animal companion's health); how it heals and what it
resists, in words; and, in a group of Stock NPCs, its members' own names.

What Horatio works out stays beside each number, and clearing one goes back to it. The
Play View, scenes and print all read `Numbers`, from `horatio.play.numbers`.

Nothing here reads the database: horatio.npcs keeps what is set.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import Any

from horatio.rules.npc_kinds import Resource
from horatio.rules.stock import STOCK_RULES, StatBlock

# A Stock NPC's one track of health levels (MET: VTM p. 490), and a sheeted NPC's
# three, in the order damage fills them.
STOCK_HEALTH = "Health levels"
HEALTH_LEVELS = ("Healthy", "Injured", "Incapacitated")
# Horatio's own limits: the most boxes in a track, and the most extra tracks.
BOXES_MAX = 100
TRACKS_MAX = 10
NAME_MAX = 40
NOTE_MAX = 200
# In place of the first of STOCK_RULES, for one staff gave Willpower.
OWN_WILLPOWER_RULE = "Willpower its storytellers gave it, to retest with."


class NumbersError(ValueError):
    """Numbers an NPC can't have, with the reason in the storyteller's words."""


@dataclass(frozen=True)
class Track:
    """An extra track: so many boxes, counting down from full as each game starts."""

    # Kept when the track is renamed, so its taps stay with it.
    id: str
    name: str
    boxes: int


@dataclass(frozen=True)
class Own:
    """What staff set on one NPC. None, or a level not here, is Horatio's number."""

    health: Mapping[str, int] = field(default_factory=dict[str, int])
    willpower: int | None = None
    resource_size: int | None = None
    resource_per_turn: int | None = None
    tracks: tuple[Track, ...] = ()
    heals: str = ""
    resists: str = ""
    # In a group of Stock NPCs, the members named, by number.
    members: Mapping[int, str] = field(default_factory=dict[int, str])
    # The names of tracks since taken off, by id, so old logs still read.
    gone: Mapping[str, str] = field(default_factory=dict[str, str])

    @classmethod
    def read(cls, kept: Mapping[str, Any] | None) -> "Own":
        """As the database keeps it (`kept`)."""
        found = kept or {}
        return cls(
            health=dict(found.get("health", {})),
            willpower=found.get("willpower"),
            resource_size=found.get("resource_size"),
            resource_per_turn=found.get("resource_per_turn"),
            tracks=tuple(Track(**t) for t in found.get("tracks", [])),
            heals=found.get("heals", ""),
            resists=found.get("resists", ""),
            members={int(n): name for n, name in found.get("members", {}).items()},
            gone=dict(found.get("gone", {})),
        )

    def kept(self) -> dict[str, Any] | None:
        """For the database: only what is set, or None for nothing."""
        found: dict[str, Any] = {
            "health": dict(self.health),
            "willpower": self.willpower,
            "resource_size": self.resource_size,
            "resource_per_turn": self.resource_per_turn,
            "tracks": [{"id": t.id, "name": t.name, "boxes": t.boxes} for t in self.tracks],
            "heals": self.heals,
            "resists": self.resists,
            "members": {str(n): name for n, name in self.members.items()},
            "gone": dict(self.gone),
        }
        return {k: v for k, v in found.items() if v is not None and v not in ({}, [], "")} or None

    def member_name(self, number: int) -> str:
        return self.members.get(number) or f"Member {number}"


@dataclass(frozen=True)
class Level:
    """One part of an NPC's health: its boxes now, and by the book."""

    name: str
    boxes: int
    book: int


@dataclass(frozen=True)
class Numbers:
    """What an NPC has now, with what Horatio works out beside it. A group's are each
    member's."""

    health: tuple[Level, ...]
    willpower: int
    willpower_book: int
    # "" for a kind with nothing to spend, such as a drone.
    resource_name: str
    resource_size: int
    resource_size_book: int
    resource_per_turn: int
    resource_per_turn_book: int
    own: Own = Own()

    @property
    def tracks(self) -> tuple[Track, ...]:
        return self.own.tracks

    @property
    def heals(self) -> str:
        return self.own.heals

    @property
    def resists(self) -> str:
        return self.own.resists

    @property
    def health_total(self) -> int:
        return sum(level.boxes for level in self.health)


def either(own: int | None, book: int) -> int:
    return book if own is None else own


def numbers(
    own: Own, health: Sequence[tuple[str, int]], willpower: int, resource: Resource
) -> Numbers:
    """What the NPC has, from what is set and what Horatio works out."""
    spends = bool(resource.name)
    levels = tuple(Level(n, own.health.get(n, book), book) for n, book in health)
    if not any(level.boxes for level in levels):
        # A sheet changed since the levels were set can't leave it with none at all.
        levels = tuple(Level(n, book, book) for n, book in health)
    return Numbers(
        health=levels,
        willpower=either(own.willpower, willpower),
        willpower_book=willpower,
        resource_name=resource.name,
        resource_size=either(own.resource_size, resource.size) if spends else resource.size,
        resource_size_book=resource.size,
        resource_per_turn=either(own.resource_per_turn, resource.per_turn)
        if spends
        else resource.per_turn,
        resource_per_turn_book=resource.per_turn,
        own=own,
    )


def stock_numbers(own: Own, book: StatBlock) -> Numbers:
    return numbers(own, ((STOCK_HEALTH, book.health),), book.willpower, book.resource)


def with_own(book: StatBlock, own: Own) -> StatBlock:
    """A Stock NPC's stat block with what staff set in place of the book's."""
    found = stock_numbers(own, book)
    rules = book.rules
    if own.willpower is not None and bool(own.willpower) != bool(book.willpower):
        rules = (OWN_WILLPOWER_RULE if own.willpower else STOCK_RULES[0], *rules[1:])
    return replace(
        book,
        health=found.health_total,
        willpower=found.willpower,
        retests=found.willpower > 0,
        resource=replace(book.resource, size=found.resource_size, per_turn=found.resource_per_turn),
        rules=rules,
    )


def check(own: Own, book: Numbers, members: int = 0) -> Own:
    """`own` tidied, or NumbersError for what this NPC can't have. `book` is what it
    has now, and `members` how many a group of Stock NPCs is; 0 for any other NPC."""
    names = [level.name for level in book.health]
    unknown = [n for n in own.health if n not in names]
    if unknown:
        raise NumbersError(f"It has no health called {unknown[0]!r}: {', '.join(names)}.")
    boxes = [*own.health.values(), own.willpower, own.resource_size, own.resource_per_turn]
    if any(n is not None and not 0 <= n <= BOXES_MAX for n in boxes):
        raise NumbersError(f"A number is 0 to {BOXES_MAX}.")
    if own.health and not any(own.health.get(x.name, x.book) for x in book.health):
        raise NumbersError("It needs at least 1 health level.")
    if not book.resource_name and (
        own.resource_size is not None or own.resource_per_turn is not None
    ):
        raise NumbersError("Its kind has nothing to spend: give it an extra track instead.")
    if len(own.tracks) > TRACKS_MAX:
        raise NumbersError(f"An NPC has at most {TRACKS_MAX} extra tracks.")
    seen: set[str] = set()
    tracks: list[Track] = []
    for track in own.tracks:
        name = " ".join(track.name.split())
        if not name or len(name) > NAME_MAX:
            raise NumbersError(f"An extra track needs a name, of at most {NAME_MAX} letters.")
        if not 1 <= track.boxes <= BOXES_MAX:
            raise NumbersError(f"{name} has 1 to {BOXES_MAX} boxes.")
        if name.casefold() in seen:
            raise NumbersError(f"It has two extra tracks called {name}.")
        seen.add(name.casefold())
        tracks.append(replace(track, name=name))
    if any(len(note) > NOTE_MAX for note in (own.heals, own.resists)):
        raise NumbersError(f"A note beside health is at most {NOTE_MAX} letters.")
    named = {n: " ".join(name.split()) for n, name in own.members.items()}
    if any(len(name) > NAME_MAX for name in named.values()):
        raise NumbersError(f"A member's name is at most {NAME_MAX} letters.")
    return replace(
        own,
        tracks=tuple(tracks),
        heals=own.heals.strip(),
        resists=own.resists.strip(),
        members={n: name for n, name in sorted(named.items()) if name and 1 <= n <= members},
    )


def to_sheet(own: Own) -> Own:
    """What a Stock NPC keeps as it becomes a sheeted one: its one number of health
    levels is shared out over the sheet's three, the first ones first."""
    total = own.health.get(STOCK_HEALTH)
    if total is None:
        return replace(own, health={}, members={})
    each, over = divmod(total, len(HEALTH_LEVELS))
    return replace(
        own,
        health={name: each + (n < over) for n, name in enumerate(HEALTH_LEVELS)},
        members={},
    )


def told(own: Own) -> list[str]:
    """What is set, in words, for the log and for staff giving the NPC away."""
    found = [f"{'Health' if n == STOCK_HEALTH else n} {boxes}" for n, boxes in own.health.items()]
    if own.willpower is not None:
        found.append(f"Willpower {own.willpower}")
    if own.resource_size is not None:
        found.append(f"resource {own.resource_size}")
    if own.resource_per_turn is not None:
        found.append(f"spends {own.resource_per_turn} a turn")
    found += [f"{t.name} {t.boxes}" for t in own.tracks]
    if own.heals:
        found.append(f"heals “{own.heals}”")
    if own.resists:
        found.append(f"resists “{own.resists}”")
    found += [f"member {n} is {name}" for n, name in own.members.items()]
    return found
