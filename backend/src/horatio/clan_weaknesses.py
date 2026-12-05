"""Clan weaknesses as a troupe plays them (issues #1127, #1197).

**Versions.** Where the books differ on a clan's weakness, the rules data keeps both:
`weakness`, Volume 2's, and `core_weakness`, the core book's, each a line in our own
words with its page. Volume 2 replaced the Tremere's (Vol. 2, p. 22); for the Brujah
it only reads the core book's otherwise (Lash Out, Vol. 2, p. 121). Each troupe
chooses which it plays. A clan plays its `weakness_default` (Volume 2's unless the
data says "core") until the troupe chooses the other: the Tremere play Volume 2's
and the Brujah the core book's, as each did before there was a choice. The troupe
keeps the clans it plays the other way (`Troupe.core_weaknesses` and
`Troupe.vol2_weaknesses`), and its rules carry the outcome
(`RuleSetData.weakness_books`), so whatever reads a troupe's rules plays its choice.
With no troupe there is no one weakness to show for such a clan: what is shown says
it varies by troupe and gives each, with its page.

**What a character carries** is `carried`, the one place that decides it (p. 42): a
bloodline's own weakness, or with none of its own its clan's; one marked
`weakness_adds` ("additional") as well as its clan's, and `weakness_also` another
clan's too (Angelis Ater, p. 72); a flaw that adds a weakness (`adds_weakness`:
Coldly Logical gives the True Brujah's, Vol. 2, p. 270), or adds one by the
character's clan (Dual Caste: a Warrior the Sorcerer's, a Sorcerer the Vizier's and a
Vizier the Warrior's, Vol. 2, p. 269), or by its own detail (`detail_weaknesses`:
Revenant Family Weakness, the family's, Vol. 2, p. 278), which is a clan's or
bloodline's or one of its own, and until the detail names one, a line asking for it;
none for a Golconda Seeker who took freedom from it as the merit's benefit, while
their Humanity is 5 or more (pp. 249-250); and none for a ghoul, who plays its
domitor's for roleplay only (p. 297). An Infernal Acolyte's sheet has the Baali clan,
so carries the Baali weakness and none of the old clan's (Vol. 2 Issue 1, p. 46).
A bloodline's weakness a flaw adds is carried as well as the clan's, so its line
leaves out "Instead of the Assamite weakness".

**What the player names with it** is `weakness_asks` on the clan (issue #1218): the
Malkavian's derangement (p. 57), the Ravnos's Compulsion (p. 76) and the Ventrue's
prey (p. 68), kept as the clan's detail, which no clan with one has another use for.
It goes with the weakness, not the clan: a Knight of the Moon names the Malkavian's,
a Crusader the Ventrue's. The Vizier's Obsession is the book's own (p. 44), so a
Sorcerer with Dual Caste carries it too, with nothing to name. Each `Carried` has it
as `asked`, and a `feeding_note` says it where it has "{named}". The creation wizard
asks for it, and a character finished before it was asked has its player name it
once (horatio.weakness_details).

**What a weakness does** is data on the clan too, `weakness_effects` (and
`core_weakness_effects` for the core book's version): the `pools`, `active` and `use`
shapes of the powers file, read by the Play View's reference (horatio.reference),
`notes`, and a `feeding_note`. Each is labelled with the weakness it comes from
("Brujah weakness"), so the player sees why a number moved. The rule set's
[[feeding_modifiers]] with category "clan" hold for a character carrying that
clan's weakness (horatio.rules.feeding), and checks and prices ask for one by name
(the `weakness` condition and fact: horatio.rules.checks, horatio.rules.splats).

**For a night, none.** Everyone who takes part in the Atra Sacramentum suffers no
clan weakness until the next sunset (core pp. 438-439). Every Sabbat vampire who
carries one has the ritus's switch on the Play View (`lifting`), whether or not they
know the ritus, and while it is on the Play View leaves out everything the
weaknesses do there (horatio.reference, horatio.play). Checks, prices, feeding and
blood bonds keep them, as those are between games.

Blood bonds follow the Tremere choice (horatio.bonds, #1145): Volume 2's holds a
Tremere regnant's vampire thrall at one drink, and the core book's counts a Tremere
thrall's first drink as two. Each drink keeps the weakness it was recorded under.
The Malkavian's lasting derangement keeps its Derangement trait at 1 or more on the
Play View (horatio.play).
"""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any, Literal, cast

from sqlalchemy.orm import Session

from horatio import audit
from horatio.models import Troupe, User
from horatio.rules.feeding import clan_family
from horatio.rules.model import RuleSetData, SheetTrait
from horatio.rules.splats import SPLATS
from horatio.rules.store import forget_rules, read_troupe_rules
from horatio.sheets import unprocessable

Book = Literal["vol2", "core"]
AskKind = Literal["derangement", "prey"]
# What each is called, Volume 2's first.
BOOKS: dict[Book, str] = {"vol2": "Volume 2", "core": "Core book"}
# Golconda Seeker's benefit that frees the character of their clan weakness, kept as
# the merit's detail (core pp. 249-250). It holds while Humanity is 5 or more.
GOLCONDA_SEEKER = ("merits", "Golconda Seeker")
FREEDOM = "No clan weakness"
GOLCONDA_HUMANITY = 5
# The ritus whose switch lifts every clan weakness for the night (core pp. 438-439),
# and the sect whose vampires have it.
ATRA_SACRAMENTUM = ("sabbat_rituals", "Atra Sacramentum")
SABBAT = ("sect", "Sabbat")


@dataclass(frozen=True)
class Weakness:
    """A clan's weakness in a line, the page it is on, and the book it is from."""

    text: str
    page: str | None
    book: Book

    @property
    def label(self) -> str:
        return BOOKS[self.book]


@dataclass(frozen=True)
class Asked:
    """A detail of a weakness the player names with the clan (`weakness_asks`): the
    Malkavian's derangement, the Ventrue's prey."""

    kind: AskKind
    # What it is called: "Derangement", "Compulsion", "Prey".
    label: str
    # How to name it, for the creation wizard.
    hint: str
    # As named; "" until it is.
    answer: str
    # The book names it (the Vizier's Obsession, p. 44): nothing to ask.
    fixed: bool = False
    # Whether the clan's detail holds it, so the player can name it: their clan's own
    # weakness, not one a flaw adds.
    kept: bool = True


@dataclass(frozen=True)
class Carried:
    """A weakness a character carries: whose it is, the version played, what it does,
    and the trait it comes by where that isn't the character's own clan."""

    clan: str
    weakness: Weakness
    effects: Mapping[str, Any]
    via: str | None = None
    # The books differ on it, and this is the one the troupe these rules are for chose.
    chosen: bool = False
    # A line asking for a detail that would name it (a flaw's revenant family), not a
    # weakness yet.
    asking: bool = False
    # What the player names with the clan for it (`weakness_asks`), if anything.
    asked: Asked | None = None

    @property
    def name(self) -> str:
        """What its effects are labelled: "Brujah weakness", "Ishtarri weakness"."""
        return f"{self.clan.split(': ', 1)[-1]} weakness"


def holding(rule_set: RuleSetData, clan: str) -> Mapping[str, Any]:
    """The properties a clan's or bloodline's weakness is in: its own, or for a
    bloodline with none of its own, its clan's."""
    found = rule_set.trait_properties("clan", clan)
    if "weakness" not in found:
        found = rule_set.trait_properties("clan", clan_family(clan))
    return found


def default(rule_set: RuleSetData, clan: str) -> Book:
    """The book a troupe plays the clan's weakness by until it chooses."""
    return "core" if holding(rule_set, clan).get("weakness_default") == "core" else "vol2"


def only(text: str, page: str | None) -> Weakness:
    """A weakness the books don't differ on: the core book's, or a later book's."""
    return Weakness(text, page, "core" if page and page[0].isdigit() else "vol2")


def versions(rule_set: RuleSetData, clan: str) -> list[Weakness]:
    """Each weakness a troupe may play for the clan or bloodline: none, one, or for
    one the books differ on, its default first and then the other."""
    found = holding(rule_set, clan)
    if "weakness" not in found:
        return []
    page: str | None = found.get("weakness_page")
    if "core_weakness" not in found:
        # One weakness only, nothing to choose: the core book's, or a Volume 2
        # bloodline's.
        return [only(found["weakness"], page)]
    both = [
        Weakness(found["weakness"], page, "vol2"),
        Weakness(found["core_weakness"], found.get("core_weakness_page"), "core"),
    ]
    return both if default(rule_set, clan) == "vol2" else both[::-1]


def choosable(rule_set: RuleSetData) -> list[str]:
    """The clans, without their bloodlines, whose weakness a troupe chooses."""
    return sorted(
        name
        for (category, name), trait in rule_set.traits.items()
        if category == "clan" and ":" not in name and "core_weakness" in trait.properties
    )


def chosen(troupe: Troupe, clan: str, rule_set: RuleSetData) -> Book:
    """Which book's weakness the troupe plays for the clan or bloodline."""
    family = clan_family(clan)
    if family in troupe.core_weaknesses:
        return "core"
    if family in troupe.vol2_weaknesses:
        return "vol2"
    return default(rule_set, clan)


def books(rule_set: RuleSetData, troupe: Troupe) -> dict[str, Book]:
    """The book the troupe plays each clan's weakness by, where the books differ: what
    its rules carry (`RuleSetData.weakness_books`)."""
    return {clan: chosen(troupe, clan, rule_set) for clan in choosable(rule_set)}


def book_of(rule_set: RuleSetData, clan: str) -> Book:
    """The book the clan's weakness is played by under these rules: the troupe's
    choice, or with no troupe, its default."""
    found = rule_set.weakness_books.get(clan_family(clan))
    if found in BOOKS:
        return "core" if found == "core" else "vol2"
    return default(rule_set, clan)


def played(rule_set: RuleSetData, clan: str, troupe: Troupe | None) -> Weakness | None:
    """The clan's or bloodline's weakness as `troupe` plays it. None for none, or with
    no troupe where it varies by troupe (then show each of `versions`)."""
    found = versions(rule_set, clan)
    if len(found) <= 1:
        return found[0] if found else None
    if troupe is None:
        return None
    book = chosen(troupe, clan, rule_set)
    return next(w for w in found if w.book == book)


def own(rule_set: RuleSetData, clan: str) -> list[str]:
    """The clans and bloodlines whose weakness a clan or bloodline has (p. 42): its
    own, else its clan's; with an additional weakness its clan's too, and another
    clan's where it names one (Angelis Ater: the Baali's and the Lasombra's, p. 72)."""
    properties = rule_set.trait_properties("clan", clan)
    family = clan_family(clan)
    if "weakness" not in properties:
        return own(rule_set, family) if family != clan else []
    found = [clan]
    if properties.get("weakness_adds") and family != clan:
        found += own(rule_set, family)
    for other in properties.get("weakness_also", []):
        found += own(rule_set, other)
    return list(dict.fromkeys(found))


def freed(sheet: Sequence[SheetTrait]) -> bool:
    """A Golconda Seeker who took freedom from their clan weakness, while their
    Humanity is 5 or more (core pp. 249-250)."""
    seeker = any(
        (t.category, t.name) == GOLCONDA_SEEKER and t.detail == FREEDOM and t.rating != 0
        for t in sheet
    )
    humanity = max(
        (t.rating or 0 for t in sheet if (t.category, t.name) == ("paths", "Humanity")), default=0
    )
    return seeker and humanity >= GOLCONDA_HUMANITY


def adds(
    properties: Mapping[str, Any], clan: str | None, detail: str
) -> str | Mapping[str, Any] | None:
    """The weakness a trait with these properties adds to a character of the clan: a
    clan's or bloodline's name, one of its own (`weakness`, `weakness_page` and
    `weakness_effects`, named for the detail unless it has a `name`; `asking` marks
    the line asking for the detail), or none."""
    added = properties.get("adds_weakness")
    if isinstance(added, Mapping):
        # By the character's clan: Dual Caste's other caste (Vol. 2, p. 269).
        return cast(Mapping[str, str], added).get(clan or "")
    if added:
        return cast(str, added)
    by_detail: Mapping[str, Any] = properties.get("detail_weaknesses", {})
    # Until the detail names one, the line asking for it ("").
    return by_detail.get(detail, by_detail.get("")) if by_detail else None


def instead(text: str) -> str:
    """An alternate weakness's line as one carried as well as the clan's: without its
    "Instead of the Assamite weakness, ", which a flaw that adds it doesn't mean."""
    found = re.match(r"Instead of the [^,]+ weakness, (.)", text)
    return found[1].upper() + text[found.end() :] if found else text


def asked(
    properties: Mapping[str, Any], detail: str, via: str | None
) -> tuple[Asked | None, Mapping[str, Any]]:
    """What the player names for a clan's weakness with these properties, as the
    clan's `detail` has it (none for a weakness a flaw adds, `via`, unless the book
    names it), and the weakness's effects with it said where they have "{named}"."""
    effects: Mapping[str, Any] = properties.get("weakness_effects", {})
    asks: Mapping[str, Any] | None = properties.get("weakness_asks")
    if asks is None:
        return None, effects
    fixed: str = asks.get("fixed", "")
    found = Asked(
        asks["kind"],
        asks["label"],
        asks.get("hint", ""),
        fixed or (detail.strip() if via is None else ""),
        fixed=bool(fixed),
        kept=not fixed and via is None,
    )
    note: str | None = effects.get("feeding_note")
    if note and "{named}" in note:
        named = found.answer or asks.get("unnamed", "")
        effects = {**effects, "feeding_note": note.replace("{named}", named)}
    return found, effects


def carried(rule_set: RuleSetData, sheet: Sequence[SheetTrait]) -> list[Carried]:
    """Every clan weakness the character carries, with the version its troupe plays
    and what it does (see above). The one place this is decided."""
    if not SPLATS[rule_set.splat].weakness or freed(sheet):
        return []
    clan = next((t.name for t in sheet if t.category == "clan"), None)
    # The clan's detail, where it names something for the weakness: not where it is
    # the clan's in-clan choice (Angelis Ater, horatio.rules.splats.clan_choice).
    detail = next((t.detail for t in sheet if t.category == "clan"), "")
    if clan is not None and rule_set.trait_properties("clan", clan).get("choices"):
        detail = ""
    whose: dict[str, str | None] = dict.fromkeys(own(rule_set, clan) if clan else [])
    theirs: list[Carried] = []
    for t in sheet:
        if t.rating == 0:
            continue
        added = adds(rule_set.trait_properties(t.category, t.name), clan, t.detail)
        if isinstance(added, str):
            for name in own(rule_set, added):
                whose.setdefault(name, t.name)
        elif added is not None:
            # A weakness of the trait's own: a revenant family's (Vol. 2, p. 278).
            weakness = only(added["weakness"], added.get("weakness_page"))
            effects = added.get("weakness_effects", {})
            name = added.get("name", t.detail)
            theirs.append(
                Carried(name, weakness, effects, t.name, asking=added.get("asking", False))
            )
    found: list[Carried] = []
    for name, via in whose.items():
        properties = rule_set.trait_properties("clan", name)
        book = book_of(rule_set, name)
        each = versions(rule_set, name)
        weakness = next((w for w in each if w.book == book), each[0])
        if via is not None:
            weakness = replace(weakness, text=instead(weakness.text))
        core = book == "core" and "core_weakness" in properties
        named, effects = asked(properties, detail, via)
        if core:
            effects = properties.get("core_weakness_effects", {})
        picked = len(each) > 1 and clan_family(name) in rule_set.weakness_books
        found.append(Carried(name, weakness, effects, via, picked, asked=named))
    return found + theirs


def lifting(
    rule_set: RuleSetData, sheet: Sequence[SheetTrait], found: Sequence[Carried]
) -> Mapping[str, Any] | None:
    """The switch that lifts the character's clan weaknesses for the night, as the
    powers file's `active`: the Atra Sacramentum's, for a Sabbat vampire who carries
    one (`found`), whether or not they know the ritus (core pp. 438-439)."""
    if not found or not any((t.category, t.name) == SABBAT and t.rating != 0 for t in sheet):
        return None
    return rule_set.trait_properties(*ATRA_SACRAMENTUM).get("lifts_weakness")


def lifted(rule_set: RuleSetData, sheet: Sequence[SheetTrait]) -> bool:
    """Golconda Seeker frees the character of a weakness they would carry without it."""
    without = [t for t in sheet if (t.category, t.name) != GOLCONDA_SEEKER]
    return freed(sheet) and bool(carried(rule_set, without))


def carries(rule_set: RuleSetData, sheet: Sequence[SheetTrait]) -> frozenset[str]:
    """The clans and bloodlines whose weakness the character carries, by name: what
    the `weakness` check condition and price fact ask about. Worked out once a sheet."""
    return rule_set.remembered(
        ("clan weaknesses", tuple(sheet)),
        lambda: frozenset(c.clan for c in carried(rule_set, sheet) if not c.asking),
    )


def setting_text(clans: Sequence[str]) -> str:
    """The setting in words, for the log: the clans that play the core book's."""
    if not clans:
        return "Volume 2's for every clan"
    return f"the core book's for the {', '.join(clans)}; Volume 2's for the rest"


def set_core(db: Session, user: User, troupe: Troupe, clans: Sequence[str]) -> None:
    """Play the core book's weakness for these clans here, and Volume 2's for every
    other. Logged when it changes. What is shown changes at once, and so do the
    drinks of blood bonds recorded from now (horatio.bonds); no sheet changes."""
    rule_set = read_troupe_rules(db, "vampire", troupe.id).rule_set
    offered = choosable(rule_set)
    unknown = sorted(set(clans) - set(offered))
    if unknown:
        raise unprocessable(
            f"No other weakness to choose for: {', '.join(unknown)}."
            f" Only {', '.join(offered) or 'no clan'} has one."
        )
    core = sorted(c for c in set(clans) if default(rule_set, c) == "vol2")
    vol2 = sorted(c for c in offered if default(rule_set, c) == "core" and c not in clans)
    keep(db, user, troupe, rule_set, core, vol2)


def set_lists(
    db: Session, user: User, troupe: Troupe, core: Sequence[str], vol2: Sequence[str]
) -> None:
    """Set the troupe's two lists as an import of its settings carries them: the clans
    it plays by the core book's where Volume 2's is the default, and by Volume 2's
    where the core book's is. A clan in the wrong list is refused."""
    rule_set = read_troupe_rules(db, "vampire", troupe.id).rule_set
    offered = choosable(rule_set)
    wrong = sorted(
        {c for c in core if c not in offered or default(rule_set, c) != "vol2"}
        | {c for c in vol2 if c not in offered or default(rule_set, c) != "core"}
    )
    if wrong:
        raise unprocessable(f"No other weakness to choose for: {', '.join(wrong)}.")
    keep(db, user, troupe, rule_set, sorted(set(core)), sorted(set(vol2)))


def keep(
    db: Session,
    user: User,
    troupe: Troupe,
    rule_set: RuleSetData,
    core: list[str],
    vol2: list[str],
) -> None:
    """Keep the troupe's choice, logged as the clans that now play the core book's."""
    if core == sorted(troupe.core_weaknesses) and vol2 == sorted(troupe.vol2_weaknesses):
        return
    troupe.core_weaknesses = core
    troupe.vol2_weaknesses = vol2
    # The troupe's rules carry the choice (RuleSetData.weakness_books).
    forget_rules(db)
    played_core = [c for c in choosable(rule_set) if chosen(troupe, c, rule_set) == "core"]
    audit.record(
        db, user, "house.clan_weaknesses", troupe_id=troupe.id, setting=setting_text(played_core)
    )
