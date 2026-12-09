"""NPC kinds (issue #215): what an NPC is, such as a werewolf, a mage or a mortal
hunter, for NPCs built on the Vampire rule set. Each kind is rules data, in
`data/bns_met_npc_kinds.toml` (MET: VTM ch. 12, pp. 489–505); see the top of that
file for its shape.

A kind is not a splat: every NPC kind plays by the Vampire rule set, as the book
has it ("a framework for using such creatures in a Vampire chronicle", p. 490).

Volume 2 rewrites three of the core book's hunters (Vol. 2 pp. 316–325, "these
supersede the antagonist entry"): its hunters of faith, Arcanum and Project Twilight.
Each is a variant of the core kind, under the same key, in the same file; a troupe
plays the core book's unless it chooses Volume 2's (`Troupe.vol2_npc_kinds`, #1382),
as it chooses a clan weakness's reading.
"""

import tomllib
from collections.abc import Collection, Mapping
from dataclasses import dataclass, field, replace
from functools import cache
from math import ceil
from pathlib import Path
from typing import Any, Literal

from horatio.rules.files import DATA_DIR
from horatio.rules.splats import NO_VAMPIRE_PANELS, Panels

KINDS_FILE = DATA_DIR / "bns_met_npc_kinds.toml"
Nature = Literal["mortal", "partly_mortal", "supernatural"]
NATURES: tuple[Nature, ...] = ("mortal", "partly_mortal", "supernatural")
GROUPS = ("vampire", "mortal", "hunter", "supernatural", "bloodline", "custom")
# A Stock NPC's rating, unless its kind says otherwise (p. 489).
RATING_MAX = 5
# The most dots of a discipline anything gives a Stock NPC: no elder powers (p. 490).
MAX_DOTS = 5
# The book a variant kind comes from, and a kind's book: "" for the core book.
VOL2 = "Vol. 2"
# How much of something a kind has, by its NPC rating: a number, or the rating, half
# of it rounded up, or twice it (Vol. 2's True Faith and Mana, pp. 317-319).
# One alias for every use, so the API's schema has one order for it.
Amount = Literal["rating", "half_rating", "twice_rating"] | int
AMOUNTS = ("rating", "half_rating", "twice_rating")


def amount_at(amount: Amount, rating: int) -> int:
    if amount == "rating":
        return rating
    if amount == "half_rating":
        return ceil(rating / 2)
    if amount == "twice_rating":
        return rating * 2
    return amount


@dataclass(frozen=True)
class Resource:
    """What an NPC spends on its powers, as a vampire spends Blood. A kind with none,
    such as a drone, has a size of 0."""

    name: str
    size: int
    # The most it can spend in a turn; 0 for none at all (a mortal's Blood).
    per_turn: int
    # How it comes back, in words ("1 every five turns"); empty for not by itself.
    regains: str = ""
    # Its size goes by the NPC's rating instead: twice it for Volume 2's Mana and Focus
    # (Vol. 2 pp. 319-320). None for a fixed size.
    sized: Amount | None = None

    def at(self, rating: int) -> "Resource":
        """The resource of an NPC of this rating, its size worked out."""
        if self.sized is None:
            return self
        return replace(self, size=amount_at(self.sized, rating), sized=None)


def stock_blood(nature: Nature) -> Resource:
    """A Stock NPC's Blood (p. 490): 5 for a mortal or partly mortal one, 10 for a
    supernatural one, spent 1 a turn. Only ghouls among mortals can spend theirs."""
    if nature == "supernatural":
        return Resource("Blood", 10, 1)
    return Resource("Blood", 5, 1 if nature == "partly_mortal" else 0)


@dataclass(frozen=True)
class Numina:
    """Powers of the kind's own that the Vampire rule set does not have, such as
    True Faith, taken as a specialization like a discipline."""

    name: str
    page: int
    # What each dot gives, from the first.
    levels: tuple[str, ...]
    # The dots a specialization in it gives: the rating, as a discipline's (p. 489), or
    # half of it rounded up, as Volume 2's True Faith (p. 317). Never past 5.
    dots: Literal["rating", "half_rating"] = "rating"

    def dots_at(self, rating: int) -> int:
        return min(amount_at(self.dots, rating), MAX_DOTS)


@dataclass(frozen=True)
class KindPool:
    """A counter of the kind's own beside its resource, kept on the Play View: True
    Faith traits and miracles a night (Vol. 2 pp. 317-318), Focus for Psychic Numina
    (p. 320), serum doses (p. 324)."""

    name: str
    most: Amount
    # It comes only with one of these specializations ("Thaumaturgy: *" for any
    # Thaumaturgy path), and only at this rating or above. Empty: with none.
    needs: tuple[str, ...] = ()
    from_rating: int | None = None
    # The most spent in a turn, for one spent as Blood; None for not that kind.
    per_turn: int | None = None
    # How it comes back, in words: "at the end of the night".
    regains: str = ""
    note: str = ""
    page: int | None = None


@dataclass(frozen=True)
class Pool:
    """A kind's pool as an NPC of some rating has it."""

    name: str
    most: int
    per_turn: int | None
    regains: str
    note: str
    page: int | None


@dataclass(frozen=True)
class BuiltInPower:
    """What every NPC of a kind has: dots of a discipline, or one power or merit."""

    name: str
    # Dots of the discipline `name`: a number, or "rating" for the NPC's rating.
    # None for a single power or merit.
    dots: int | Literal["rating"] | None = None
    # The discipline a single power belongs to, or the category of a merit.
    discipline: str | None = None
    category: str | None = None
    # It comes only at this NPC rating or above.
    from_rating: int | None = None
    note: str = ""

    def dots_at(self, rating: int) -> int:
        """The dots it gives at `rating`; 0 for a single power."""
        if self.dots is None:
            return 0
        return min(rating if self.dots == "rating" else self.dots, MAX_DOTS)


@dataclass(frozen=True)
class NpcKind:
    key: str
    name: str
    group: str
    nature: Nature
    page: int
    to_page: int | None
    resource: Resource
    # Names a discipline specialization may take, or "any" discipline or path.
    # "Thaumaturgy: *" stands for any Thaumaturgy path.
    specializations: tuple[str, ...] | Literal["any"] = ()
    specialization_label: str = ""
    numina: tuple[Numina, ...] = ()
    powers: tuple[BuiltInPower, ...] = ()
    health_per_rating: int = 1
    rating_max: int = RATING_MAX
    # The lowest NPC rating it can have: 5 for a drone, which is always rated 5
    # (Vol. 2 p. 324).
    rating_min: int = 1
    notes: tuple[str, ...] = ()
    # The storyteller names it and sets its nature and resource, on each NPC.
    custom: bool = False
    # A custom kind's own name, as the storyteller gave it.
    custom_name: str = field(default="", compare=False)
    # The book its rules are in, for its pages: "" for the core book, or "Vol. 2".
    book: str = ""
    # Counters of its own beside its resource, kept on the Play View.
    pools: tuple[KindPool, ...] = ()
    # The most discipline or path specializations it may take, if it has a limit: a
    # hunter of faith's two paths of Theurgy (Vol. 2 p. 316). Its numina don't count.
    paths_max: int | None = None

    @property
    def mortal(self) -> bool:
        """Wholly mortal: not a ghoul, which is partly so."""
        return self.nature == "mortal"

    @property
    def label(self) -> str:
        return self.custom_name or self.name

    @property
    def vampiric(self) -> bool:
        """A vampire, a ghoul or one of the vampire bloodlines: those whose sheet is
        the Vampire sheet as it stands."""
        return self.group in ("vampire", "bloodline")

    @property
    def panels(self) -> Panels:
        """The sheet and Play View panels that apply to the kind. Any other kind
        has its own resource in Blood's place (Rage, Essence) and no Beast,
        Humanity or Generation."""
        if self.vampiric:
            return Panels(feed=self.resource.name == "Blood" and self.resource.per_turn > 0)
        return NO_VAMPIRE_PANELS

    def may_specialize(self, name: str, disciplines: Collection[str]) -> bool:
        """Whether a discipline specialization in `name` is open to this kind:
        one of its own numina, or a discipline or path in `disciplines` that its
        list allows."""
        if any(n.name == name for n in self.numina):
            return True
        if name not in disciplines:
            return False
        if self.specializations == "any":
            return True
        return any(matches(pattern, name) for pattern in self.specializations)


def matches(pattern: str, name: str) -> bool:
    """ "Thaumaturgy: *" matches any Thaumaturgy path; any other pattern, itself."""
    if pattern.endswith(": *"):
        return name.startswith(pattern[:-1])
    return pattern == name


def pools_at(kind: NpcKind, rating: int, specializations: Collection[str]) -> tuple[Pool, ...]:
    """The kind's pools an NPC of this rating with these specializations has."""
    return tuple(
        Pool(p.name, amount_at(p.most, rating), p.per_turn, p.regains, p.note, p.page)
        for p in kind.pools
        if (p.from_rating or 0) <= rating
        and (not p.needs or any(matches(n, s) for n in p.needs for s in specializations))
    )


def custom_kind(base: NpcKind, name: str, nature: Nature, resource: Resource) -> NpcKind:
    """The custom kind as a storyteller set it up for one NPC. A mortal one takes
    skill specializations only, as any mortal does (p. 489)."""
    return replace(
        base,
        custom_name=name,
        nature=nature,
        resource=resource,
        specializations=() if nature == "mortal" else "any",
    )


# A kind with nothing to spend: "resource = false" in the file (a drone).
NO_RESOURCE = Resource("", 0, 0)


def _amount(source: str, raw: Any) -> Amount:
    if raw in AMOUNTS or (isinstance(raw, int) and raw >= 1):
        return raw
    raise ValueError(f"{source}: an amount is a number or one of {', '.join(AMOUNTS)}")


def _resource(source: str, raw: Any, nature: Nature) -> Resource:
    if raw is None:
        return stock_blood(nature)
    if raw is False:
        return NO_RESOURCE
    if not isinstance(raw, Mapping) or not raw.get("name"):
        raise ValueError(f"{source}: a resource needs a name")
    size, per_turn, sized = raw.get("size", 0), raw.get("per_turn"), raw.get("sized")
    if sized is not None:
        sized = _amount(source, sized)
    elif not isinstance(size, int) or size < 1:
        raise ValueError(f"{source}: {raw['name']} needs a size, or to be sized by the rating")
    if not isinstance(per_turn, int) or per_turn < 0:
        raise ValueError(f"{source}: {raw['name']} needs a per_turn")
    return Resource(str(raw["name"]), size, per_turn, str(raw.get("regains", "")), sized)


def _pool(source: str, raw: Mapping[str, Any]) -> KindPool:
    if not raw.get("name"):
        raise ValueError(f"{source}: a pool needs a name")
    return KindPool(
        name=raw["name"],
        most=_amount(source, raw.get("most")),
        needs=tuple(raw.get("needs", [])),
        from_rating=raw.get("from_rating"),
        per_turn=raw.get("per_turn"),
        regains=raw.get("regains", ""),
        note=raw.get("note", ""),
        page=raw.get("page"),
    )


def _power(source: str, raw: Mapping[str, Any]) -> BuiltInPower:
    dots = raw.get("dots")
    if dots is not None and dots != "rating" and not (isinstance(dots, int) and 1 <= dots <= 5):
        raise ValueError(f'{source}: {raw.get("name")!r} dots are 1 to 5 or "rating"')
    if not raw.get("name") or (
        dots is None and not raw.get("discipline") and not raw.get("category")
    ):
        raise ValueError(f"{source}: a power needs a name, and dots, a discipline or a category")
    return BuiltInPower(
        name=raw["name"],
        dots=dots,
        discipline=raw.get("discipline"),
        category=raw.get("category"),
        from_rating=raw.get("from_rating"),
        note=raw.get("note", ""),
    )


def _kind(source: str, raw: Mapping[str, Any]) -> NpcKind:
    nature = raw.get("nature")
    if nature not in NATURES:
        raise ValueError(f"{source}: nature is one of {', '.join(NATURES)}")
    if raw.get("group") not in GROUPS:
        raise ValueError(f"{source}: group is one of {', '.join(GROUPS)}")
    if not isinstance(raw.get("page"), int):
        raise ValueError(f"{source}: needs the page its rules are on")
    specializations = raw.get("specializations", [])
    if specializations != "any" and not (
        isinstance(specializations, list) and all(isinstance(s, str) for s in specializations)
    ):
        raise ValueError(f'{source}: specializations are "any" or a list of names')
    rating_max = raw.get("rating_max", RATING_MAX)
    rating_min = raw.get("rating_min", 1)
    if not 1 <= rating_min <= rating_max:
        raise ValueError(f"{source}: rating_min is 1 to rating_max")
    return NpcKind(
        key=raw["key"],
        name=raw["name"],
        group=raw["group"],
        nature=nature,
        page=raw["page"],
        to_page=raw.get("to_page"),
        resource=_resource(source, raw.get("resource"), nature),
        specializations="any" if specializations == "any" else tuple(specializations),
        specialization_label=raw.get("specialization_label", ""),
        numina=tuple(
            Numina(n["name"], n["page"], tuple(n["levels"]), n.get("dots", "rating"))
            for n in raw.get("numina", [])
        ),
        powers=tuple(_power(source, p) for p in raw.get("powers", [])),
        health_per_rating=raw.get("health_per_rating", 1),
        rating_max=rating_max,
        rating_min=rating_min,
        notes=tuple(raw.get("notes", [])),
        custom=bool(raw.get("custom", False)),
        book=raw.get("book", ""),
        pools=tuple(_pool(source, p) for p in raw.get("pools", [])),
        paths_max=raw.get("paths_max"),
    )


def _load(path: Path) -> tuple[dict[str, NpcKind], dict[str, NpcKind]]:
    """The file's kinds by key, in its order there, and its Volume 2 variants of them."""
    with path.open("rb") as f:
        data = tomllib.load(f)
    kinds: dict[str, NpcKind] = {}
    variants: dict[str, NpcKind] = {}
    for raw in data.get("kinds", []):
        key = raw.get("key")
        source = f"{path.name}: {key!r}"
        variant = raw.get("variant")
        if variant is not None:
            if variant != "vol2" or key not in kinds or key in variants or not raw.get("name"):
                raise ValueError(
                    f'{source}: a variant is variant = "vol2", once, after the kind it rewrites'
                )
            variants[key] = _kind(source, {"book": VOL2, **raw})
            continue
        if not key or not raw.get("name") or key in kinds:
            raise ValueError(f"{source}: each kind needs a key of its own and a name")
        kinds[key] = _kind(source, raw)
    return kinds, variants


def load_npc_kinds(path: Path = KINDS_FILE) -> dict[str, NpcKind]:
    """Every kind in the file, by key, in its order there, as the core book has it."""
    return _load(path)[0]


def load_variants(path: Path = KINDS_FILE) -> dict[str, NpcKind]:
    """Volume 2's variants of the core book's kinds, by the key of the kind each rewrites."""
    return _load(path)[1]


@cache
def npc_kinds() -> dict[str, NpcKind]:
    return load_npc_kinds()


@cache
def vol2_variants() -> dict[str, NpcKind]:
    return load_variants()


def kinds_for(vol2: Collection[str] = ()) -> dict[str, NpcKind]:
    """Every kind as a troupe plays it: Volume 2's variant for each kind it names in
    `vol2`, the core book's for the rest."""
    variants = vol2_variants()
    return {
        key: variants[key] if key in vol2 and key in variants else kind
        for key, kind in npc_kinds().items()
    }


def kind_name(key: str | None, custom: Mapping[str, Any] | None) -> str | None:
    """What an NPC's kind is called: a custom kind by the name staff gave it."""
    if key is None:
        return None
    if custom and custom.get("name"):
        return str(custom["name"])
    kind = npc_kinds().get(key)
    return kind.name if kind is not None else key
