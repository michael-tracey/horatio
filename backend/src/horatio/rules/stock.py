"""Stock NPCs (MET: VTM pp. 489–490): NPCs with no full sheet, only an NPC rating
and a few specializations, for a storyteller who needs a bartender, a police
officer or a pack of werewolves in a hurry (issue #215).

- The rating, 1 to 5 (higher where the kind allows), is the NPC's test pool
  halved: its pool in most challenges is rating × 2.
- It has as many specialisations as its rating. A skill specialization adds 5 to
  that skill's pool; a discipline specialization gives that discipline's dots up
  to the rating. Mortals take skill specializations only, but for the numina or
  powers their kind lists (a hunter's True Faith or Hedge Magic).
- No Willpower, so no retests, unless it can overbid; health levels equal to its
  rating (twice that for some kinds); Blood or its kind's resource.
- An infernal Stock NPC of any kind may take the Infernal Investment
  specialisation, which opens every Dark Thaumaturgy ritual to it (the V20 LARP
  SRD, issue #414): the one way a Stock NPC has rituals.

Epic Stock NPCs (Vol. 2 p. 315; Issue 1 p. 113; issue #1382) are an optional rule,
on where a troupe switches them on: a Stock NPC may be rated up to 10, and one rated
above its kind's usual top (6 to 10, for most) has Willpower equal to its rating, to
retest with, which doesn't add to its defence against Mental and Social challenges.
A supernatural one may take the elder specialisation (Issue 1 p. 113): it adds 3 to
5 to the rating, which staff set with them in it, and its discipline specialisations
give their elder powers. Any Stock NPC may be a giant monster, whose size says how
many Physical attacks it can take a round (Issue 1 p. 113).

A Stock NPC may stand for a group of identical ones (issue #1056): four
shovelheads, rating 2. The book has no rule for groups. Each member is a Stock NPC
as above, the same stat block, with its own health levels and resource; its sample
Blood Brother is one of four "each of whom have an identical NPC sheet" (p. 504),
and werewolves attack in packs (p. 494). A member with no health levels left is out
of the fight (p. 490). A Blood Brothers' gestalt (p. 504) is a different thing: one
Stock NPC whose rating is all of theirs together.

Nothing here reads the database: horatio.npcs keeps Stock NPCs and asks these
rules what they make.
"""

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from typing import Literal

from horatio.rules.npc_kinds import MAX_DOTS, BuiltInPower, NpcKind, Pool, Resource, pools_at

# A Stock NPC's test pool is its rating times this (p. 489)...
POOL_PER_RATING = 2
# ...and a skill specialization adds this to it (p. 489).
SKILL_BONUS = 5
# The most members a group of Stock NPCs has: Horatio's own limit, as the book has
# none (a circle of Blood Brothers is three to 10, p. 504).
GROUP_MAX = 20
# What no Stock NPC has, whatever its kind (p. 490).
STOCK_RULES = (
    "No Willpower: it cannot retest a failed challenge unless it can overbid.",
    "No elder powers or techniques, and no rituals from its Necromancy or Thaumaturgy paths.",
    "No attribute focuses, so no focus effects for its powers.",
    "Out of the fight at no health levels left, but not necessarily dead.",
)
# The V20 LARP SRD's specialisation for an infernal Stock NPC, open to every kind: it
# gives no dots, but every Dark Thaumaturgy ritual (its Infernal Power page).
INFERNAL_INVESTMENT = BuiltInPower(
    name="Infernal Investment",
    note="Every Dark Thaumaturgy ritual; its aura shows infernal taint while it casts one",
)
# The highest rating an Epic Stock NPC has (Vol. 2 p. 315).
EPIC_RATING_MAX = 10
# The elder specialisation (Issue 1 p. 113): 3 to 5 more rating, and its discipline
# specialisations' elder powers. Its rating has the 3 in it at least, so is 4 or more.
ELDER = "Elder"
ELDER_LEVELS = 3
# What an Epic Stock NPC has that others don't (Vol. 2 p. 315), and an elder one.
EPIC_RULE = (
    "Willpower equal to its rating, to retest with; it doesn't add to its defence"
    " against Mental and Social challenges (Vol. 2 p. 315)."
)
ELDER_RULE = (
    "Elder powers of the disciplines it specialises in (the elder specialisation,"
    " Issue 1 p. 113), but no techniques, and no rituals from its paths."
)
# How many Physical attacks a round a Stock NPC can take: a human or Horrid Form's
# size two (Issue 1 p. 113).
HUMAN_ATTACKS = 2


@dataclass(frozen=True)
class Size:
    """A giant monster's category (Issue 1 p. 113): how big, and how many Physical
    attacks it can take a round; None for any number."""

    name: str
    like: str
    attacks: int | None


SIZES: dict[str, Size] = {
    "alpha": Size("Alpha", "a small car", 3),
    "beta": Size("Beta", "a large car or truck", 5),
    "delta": Size("Delta", "a semi-trailer or a house", 10),
    "omega": Size("Omega", "a large building, such as a skyscraper", None),
}


@dataclass(frozen=True)
class Specialization:
    type: Literal["skill", "power"]
    name: str


@dataclass(frozen=True)
class StatBlock:
    """What the book prints for a Stock NPC (the sample on p. 490)."""

    rating: int
    # The test pool in most challenges.
    pool: int
    # The pool in challenges with each skill it specializes in.
    skill_pools: tuple[tuple[str, int], ...]
    # The dots it reaches in each discipline, path or numina: from its
    # specializations and from its kind.
    powers: tuple[tuple[str, int], ...]
    # Single powers and merits its kind gives it at its rating, and Infernal
    # Investment if it specializes in that.
    built_in: tuple[BuiltInPower, ...]
    health: int
    resource: Resource
    # Stock NPCs have no Willpower and do not retest (p. 490), but an Epic one does,
    # with as much as its rating (Vol. 2 p. 315).
    willpower: int = 0
    retests: bool = False
    # Its kind's counters beside its resource (True Faith traits, miracles a night).
    pools: tuple[Pool, ...] = ()
    # A giant monster's size, by its key in SIZES; None for a human's.
    size: str | None = None
    # What it has and hasn't, as the book has it for Stock NPCs (p. 490).
    rules: tuple[str, ...] = STOCK_RULES

    @property
    def attacks(self) -> int | None:
        """The Physical attacks it can take a round: None for any number."""
        return SIZES[self.size].attacks if self.size else HUMAN_ATTACKS


class StockError(ValueError):
    """A Stock NPC the rules do not allow, with the reason in the storyteller's words."""


def pool(rating: int) -> int:
    return rating * POOL_PER_RATING


def skill_pool(rating: int) -> int:
    return pool(rating) + SKILL_BONUS


def health(kind: NpcKind, rating: int) -> int:
    return rating * kind.health_per_rating


def rating_max(kind: NpcKind, epic: bool) -> int:
    """The highest rating a Stock NPC of this kind may have: 10 in a troupe playing
    Epic Stock NPCs (Vol. 2 p. 315), unless its kind has a higher top (a Blood
    Brothers' gestalt) or a fixed rating (a drone)."""
    if not epic or kind.rating_min == kind.rating_max:
        return kind.rating_max
    return max(kind.rating_max, EPIC_RATING_MAX)


def is_epic(kind: NpcKind, rating: int) -> bool:
    """Rated above what its kind has without the Epic rules: 6 to 10 for most."""
    return rating > kind.rating_max


SPECIAL = (INFERNAL_INVESTMENT.name, ELDER)


def stat_block(
    kind: NpcKind,
    rating: int,
    specializations: Sequence[Specialization],
    elder_powers: Mapping[str, Sequence[str]] | None = None,
    size: str | None = None,
) -> StatBlock:
    """Its stat block. `elder_powers` names each discipline's elder powers, for one
    with the elder specialisation."""
    dots: dict[str, int] = {}
    for power in kind.powers:
        if power.dots is not None and (power.from_rating or 0) <= rating:
            dots[power.name] = max(dots.get(power.name, 0), power.dots_at(rating))
    numina = {n.name: n for n in kind.numina}
    for s in specializations:
        if s.type == "power" and s.name not in SPECIAL:
            # The discipline's dots up to the rating, above any its kind gives (a
            # wraith's Dementation, p. 500); a numina's as the kind says.
            given = numina[s.name].dots_at(rating) if s.name in numina else min(rating, MAX_DOTS)
            dots[s.name] = max(dots.get(s.name, 0), given)
    infernal = any(s == Specialization("power", INFERNAL_INVESTMENT.name) for s in specializations)
    elder = any(s == Specialization("power", ELDER) for s in specializations)
    elders = tuple(
        BuiltInPower(name=name, discipline=s.name, note="elder power")
        for s in specializations
        if elder and s.type == "power" and s.name not in SPECIAL
        for name in (elder_powers or {}).get(s.name, ())
    )
    epic = is_epic(kind, rating)
    rules: list[str] = list(STOCK_RULES)
    if epic:
        rules[0] = EPIC_RULE
    if elder:
        rules[1] = ELDER_RULE
    return StatBlock(
        rating=rating,
        pool=pool(rating),
        skill_pools=tuple(
            (s.name, skill_pool(rating)) for s in specializations if s.type == "skill"
        ),
        powers=tuple(dots.items()),
        built_in=tuple(p for p in kind.powers if p.dots is None and (p.from_rating or 0) <= rating)
        + elders
        + ((INFERNAL_INVESTMENT,) if infernal else ()),
        health=health(kind, rating),
        resource=kind.resource.at(rating),
        willpower=rating if epic else 0,
        retests=epic,
        pools=pools_at(kind, rating, [s.name for s in specializations if s.type == "power"]),
        size=size,
        rules=tuple(rules),
    )


def check(
    kind: NpcKind,
    rating: int,
    specializations: Sequence[Specialization],
    skills: Collection[str],
    disciplines: Collection[str],
    epic: bool = False,
    size: str | None = None,
) -> None:
    """Raise StockError unless the rules allow this Stock NPC. `skills` and
    `disciplines` are the names the Vampire rule set has (paths among the
    disciplines); `epic`, whether its troupe plays Epic Stock NPCs."""
    top = rating_max(kind, epic)
    if kind.rating_min == top and rating != top:
        raise StockError(f"{kind.label} Stock NPCs are always rated {top} ({kind_page(kind)}).")
    if not 1 <= rating <= top:
        epic_too = (
            " Rated 6 to 10, they need this troupe's Epic Stock NPCs (Vol. 2 p. 315)."
            if not epic and rating_max(kind, True) > top
            else ""
        )
        raise StockError(f"{kind.label} Stock NPCs are rated 1 to {top} (p. 489).{epic_too}")
    if size is not None and size not in SIZES:
        raise StockError(f"A giant monster is {', '.join(s.name for s in SIZES.values())}.")
    if len(specializations) > rating:
        raise StockError(
            f"A Stock NPC has as many specialisations as its rating: {rating} at most (p. 489)."
        )
    seen: set[tuple[str, str]] = set()
    for s in specializations:
        if (s.type, s.name) in seen:
            raise StockError(f"{s.name} is already one of its specialisations.")
        seen.add((s.type, s.name))
        if s.type == "skill":
            if s.name not in skills:
                raise StockError(f"{s.name} is not a skill.")
        elif s.name == ELDER:
            if not epic:
                raise StockError(
                    "The elder specialisation is for Epic Stock NPCs, which this troupe"
                    " doesn't play (Issue 1 p. 113)."
                )
            if kind.nature != "supernatural":
                raise StockError(
                    "Only a supernatural Stock NPC takes the elder specialisation (Issue 1 p. 113)."
                )
            if rating <= ELDER_LEVELS:
                raise StockError(
                    f"The elder specialisation adds {ELDER_LEVELS} to 5 to the rating: rate it"
                    f" {ELDER_LEVELS + 1} or more with them in it (Issue 1 p. 113)."
                )
        elif s.name != INFERNAL_INVESTMENT.name and not kind.may_specialize(s.name, disciplines):
            if kind.mortal and not kind.numina and not kind.specializations:
                raise StockError("A mortal Stock NPC takes skill specialisations only (p. 489).")
            raise StockError(f"{kind.label} Stock NPCs cannot specialise in {s.name}.")
    numina = {n.name for n in kind.numina}
    paths = [s for s in specializations if s.type == "power" and s.name not in (*SPECIAL, *numina)]
    if kind.paths_max is not None and len(paths) > kind.paths_max:
        label = kind.specialization_label or "discipline"
        raise StockError(
            f"{kind.label} Stock NPCs take {kind.paths_max} {label} specialisations at most"
            f" ({kind_page(kind)})."
        )


def kind_page(kind: NpcKind) -> str:
    """Where a kind's rules are: "Vol. 2 p. 316" or "p. 494"."""
    return f"{kind.book} p. {kind.page}" if kind.book else f"p. {kind.page}"
