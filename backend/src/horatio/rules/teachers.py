"""A troupe's teacher rules (horatio.teaching): kinds of trait that need a teacher
in that troupe, beyond the discipline dots the book already has one for.

A rule says:

- **which traits:** a category, and in it some traits by name or the names starting
  with a prefix ("Lore:"); neither for the whole category;
- **for whom:** everyone, or a condition from the house checks' blocks
  (horatio.rules.house_checks), such as "Generation at least 3";
- **when:** once creation is finished (the default), or always;
- **what the teacher must hold:** the same trait at the rating being bought, or at
  a set rating;
- optionally, downtime actions the learning takes;
- optionally, Willpower the teacher spends, and how many games they attend, and how
  many months pass, before it returns: whichever is longer.

The book's own rule for out-of-clan disciplines (core, pp. 112-113, issue #1713) is
one of these too, made from the troupe's settings (`book_rule`): the teacher holds the
discipline in-clan, spends 1 Willpower for each power, and has it back one at a time.

Merits and flaws are left out: once a character is accepted, every change to them
is asked of the troupe's staff already (horatio.merit_requests). So are kinds of
trait with no rating to buy (a clan, a sect) and those worked out from the sheet.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from horatio.rules.checks import Context, matches
from horatio.rules.house_checks import Checker, HouseCheckProblem, either, phrase
from horatio.rules.model import RuleSetData, SheetTrait
from horatio.rules.splats import in_clan_names

Holds = Literal["same", "rating"]
# Kinds of trait no teacher rule can be about: every change to them is asked of
# staff already once the character is accepted.
NOT_TAUGHT = frozenset({"merits", "flaws"})
MOST_ACTIONS = 5
MOST_WILLPOWER = 5
MOST_GAMES = 12
MOST_MONTHS = 12

# The categories whose powers the book has a teacher for, out of clan (core, pp. 112-113).
# A technique needs none (p. 113), and a luminary power is learned in-clan only (Vol. 2,
# p. 192).
DISCIPLINES = frozenset({"disciplines", "elder_disciplines"})


class TeacherRuleProblem(ValueError):
    """Why a teacher rule cannot be used, in words for the storyteller."""


@dataclass(frozen=True)
class TeacherRuleData:
    """A teacher rule as staff make it, and as the database keeps it."""

    category: str
    names: tuple[str, ...] = ()
    name_prefix: str | None = None
    # None: everyone.
    condition: Mapping[str, Any] | None = None
    # False: only once creation is finished.
    always: bool = False
    holds: Holds = "same"
    rating: int | None = None
    actions: int = 0
    willpower: int = 0
    games: int = 0
    # Calendar months that must pass as well as the games before it returns.
    months: int = 0
    splat: str = "vampire"
    id: str = "draft"
    # The book's rule for out-of-clan disciplines (`book_rule`): the teacher holds it
    # in-clan, and the Willpower is for each power, back one at a time.
    book: bool = False

    def about(self, category: str, name: str) -> bool:
        """Whether the rule is about this trait."""
        if category != self.category:
            return False
        if self.names and name not in self.names:
            return False
        return not self.name_prefix or name.startswith(self.name_prefix)

    def needed(self, rating: int) -> int:
        """The rating the teacher must hold to teach the trait at `rating`."""
        return self.rating or 1 if self.holds == "rating" else max(rating, 1)

    def applies(self, sheet: Sequence[SheetTrait], subject: SheetTrait, context: Context) -> bool:
        """Whether the rule asks a teacher of this character for `subject` now: its
        "when" and its "for whom"."""
        if not self.always and not context.finished:
            return False
        return self.condition is None or matches(self.condition, sheet, subject, context)


def first_applying(
    rules: Sequence[TeacherRuleData],
    sheet: Sequence[SheetTrait],
    subject: SheetTrait,
    context: Context,
) -> TeacherRuleData | None:
    """The first rule, oldest first, that asks a teacher for `subject`."""
    return next(
        (
            r
            for r in rules
            if r.about(subject.category, subject.name) and r.applies(sheet, subject, context)
        ),
        None,
    )


# --- the book's rule for out-of-clan disciplines -------------------------------------


def book_rule(category: str, games: int, months: int) -> TeacherRuleData:
    """The book's rule (core, pp. 112-113), with the troupe's games and months."""
    return TeacherRuleData(
        category=category, willpower=1, games=games, months=months, id="book", book=True
    )


@dataclass(frozen=True)
class Untaught:
    """A merit or bloodline that lets its holder learn a discipline with no teacher."""

    # The merits that do, or the clans (a bloodline's own).
    merits: frozenset[str]
    names: frozenset[str] = frozenset()
    name_prefix: str = ""
    clan: str = ""
    # Up to this many dots only; None for any, elder powers included.
    up_to: int | None = None


# Those at in-clan cost (Thaumaturgic Expertise, say) are in-clan to the rules already.
UNTAUGHT = (
    # Core, pp. 53, 240.
    Untaught(frozenset({"Mook"}), names=frozenset({"Celerity", "Fortitude"})),
    # Core, p. 53.
    Untaught(frozenset({"Ghostly Retainer"}), names=frozenset({"Necromancy: Mortis Path"})),
    # Core, p. 240.
    Untaught(
        frozenset({"Bloodline: Premascine"}),
        names=frozenset({"Necromancy: Mortis Path"}),
        clan="Giovanni: Premascine",
    ),
    # Core, pp. 65, 245.
    Untaught(
        frozenset({"Bloodline: Carpathian"}),
        names=frozenset({"Protean"}),
        clan="Tzimisce: Carpathian",
    ),
    # Core, pp. 61, 243.
    Untaught(
        frozenset({"Bloodline: Volgirre"}),
        names=frozenset({"Vicissitude"}),
        clan="Toreador: Volgirre",
        up_to=2,
    ),
    # Vol. 2 Issue 1, p. 41.
    Untaught(frozenset({"Prodigy of the Flesh"}), names=frozenset({"Vicissitude"}), up_to=5),
    # Core, p. 239; Vol. 2, p. 259; Vol. 2 Issue 1, pp. 27, 34, 44.
    Untaught(
        frozenset({"Setite Sorcery", "Dark Magics", "Thaumaturgically Gifted", "Kupala's Bounty"}),
        name_prefix="Thaumaturgy: ",
    ),
    Untaught(frozenset({"Sea Witch"}), names=frozenset({"Thaumaturgy: Path of Neptune's Might"})),
    # Vol. 2 Issue 1, p. 30.
    Untaught(frozenset({"Voudoun Master"}), name_prefix="Necromancy: "),
)


def untaught(sheet: Sequence[SheetTrait], subject: SheetTrait) -> bool:
    """Whether a merit or bloodline on the sheet lets the character learn `subject`, at
    its rating, with no teacher, though it is out of clan."""
    merits = {t.name for t in sheet if t.category == "merits" and t.rating != 0}
    clans = {t.name for t in sheet if t.category == "clan"}
    names = in_clan_names(subject)
    return any(
        (u.merits & merits or u.clan in clans)
        and (
            not names.isdisjoint(u.names)
            or (u.name_prefix != "" and any(n.startswith(u.name_prefix) for n in names))
        )
        and (
            u.up_to is None
            or (subject.category == "disciplines" and (subject.rating or 0) <= u.up_to)
        )
        for u in UNTAUGHT
    )


def frees_teacher(sheet: Sequence[SheetTrait]) -> bool:
    """Whether the student's teacher spends no Willpower on a discipline: Efficient
    Learner (core, p. 249), but not under Discipline Illiterate (Vol. 2, p. 280)."""
    held = {(t.category, t.name) for t in sheet if t.rating != 0}
    return ("merits", "Efficient Learner") in held and (
        "flaws",
        "Caitiff: Discipline Illiterate",
    ) not in held


def check_rule(data: TeacherRuleData, rule_set: RuleSetData) -> None:
    """Refuse a teacher rule the rule set cannot use, saying why."""
    category = rule_set.categories.get(data.category)
    if category is None or category.derived or not category.rated:
        raise TeacherRuleProblem("Choose a kind of trait bought in dots.")
    if data.category in NOT_TAUGHT:
        raise TeacherRuleProblem(
            "Merits and flaws are asked of staff already once a character is accepted."
        )
    if data.names and data.name_prefix:
        raise TeacherRuleProblem("A rule is about some traits by name, or a name prefix.")
    unknown = [n for n in data.names if (data.category, n) not in rule_set.traits]
    if unknown:
        raise TeacherRuleProblem(f"{', '.join(unknown)}: not one of the {category.name.lower()}.")
    if data.name_prefix and not any(
        c == data.category and n.startswith(data.name_prefix) for c, n in rule_set.traits
    ):
        raise TeacherRuleProblem(f"No {category.name.lower()} start “{data.name_prefix}”.")
    if data.holds not in ("same", "rating"):
        raise TeacherRuleProblem("Say what the teacher must hold.")
    top = category.max_rating or 10
    if data.holds == "rating" and (data.rating is None or not 1 <= data.rating <= top):
        raise TeacherRuleProblem(f"The teacher's rating is 1 to {top}.")
    if not 0 <= data.actions <= MOST_ACTIONS:
        raise TeacherRuleProblem(f"Downtime actions are 0 to {MOST_ACTIONS}.")
    if not 0 <= data.willpower <= MOST_WILLPOWER:
        raise TeacherRuleProblem(f"The teacher's Willpower is 0 to {MOST_WILLPOWER}.")
    if data.willpower and not 1 <= data.games <= MOST_GAMES:
        raise TeacherRuleProblem(f"The Willpower returns after 1 to {MOST_GAMES} games.")
    if not 0 <= data.months <= MOST_MONTHS:
        raise TeacherRuleProblem(f"The Willpower waits 0 to {MOST_MONTHS} months.")
    if data.condition is not None:
        checker = Checker(rule_set)
        checker.category = data.category
        try:
            checker.condition(data.condition)
        except HouseCheckProblem as problem:
            raise TeacherRuleProblem(str(problem)) from problem
        try:
            # Run once on an empty sheet, as purchases will.
            subject = SheetTrait(data.category, data.names[0] if data.names else "", 1)
            matches(data.condition, [], subject)
        except (ValueError, KeyError, TypeError) as error:
            raise TeacherRuleProblem(f"The rules cannot use this: {error}.") from error


# --- in words ----------------------------------------------------------------------


def plural(count: int, one: str, many: str | None = None) -> str:
    return f"{count} {one if count == 1 else many or one + 's'}"


def subject_text(data: TeacherRuleData, rule_set: RuleSetData) -> str:
    category = rule_set.categories.get(data.category)
    kind = category.name if category else data.category
    if data.names:
        return either(list(data.names))
    if data.name_prefix:
        return f"{kind} starting “{data.name_prefix}”"
    return kind


def teacher_text(data: TeacherRuleData) -> str:
    if data.holds == "rating":
        return f"a teacher who holds it at {data.rating} or more"
    return "a teacher who holds it at the rating learned"


def wait_text(games: int, months: int) -> str:
    """How long Willpower stays out: "2 games or 1 month, whichever is longer"."""
    parts = [plural(n, word) for n, word in ((games, "game"), (months, "month")) if n]
    if len(parts) == 2:
        return f"{' or '.join(parts)}, whichever is longer"
    return parts[0] if parts else ""


def back_text(willpower: int, games: int, months: int, one_by_one: bool = False) -> str:
    """When it is back: "back after 2 games", "back one at a time, each after 2 games"."""
    wait = wait_text(games, months)
    if not wait:
        return "back with rest"
    if one_by_one and willpower != 1:
        return f"back one at a time, each after {wait}"
    return f"back after {wait}"


def costs_text(data: TeacherRuleData) -> list[str]:
    found: list[str] = []
    if data.actions:
        found.append(plural(data.actions, "downtime action"))
    if data.willpower:
        found.append(
            f"{data.willpower} of the teacher's Willpower, "
            + back_text(data.willpower, data.games, data.months)
        )
    return found


def describe(data: TeacherRuleData, rule_set: RuleSetData) -> str:
    """The rule in plain words: "Lore Specialisations need a teacher who holds it at
    the rating learned and 1 downtime action, once creation is finished."."""
    if data.book:
        return book_text(data.games, data.months)
    needs = either([teacher_text(data), *costs_text(data)], "and")
    when = "" if data.always else ", once creation is finished"
    who = f", if {phrase(data.condition)}" if data.condition else ""
    return f"{subject_text(data, rule_set)} need {needs}{when}{who}."


def book_text(games: int, months: int) -> str:
    """The book's rule for out-of-clan disciplines, in plain words."""
    return (
        "Out-of-clan disciplines need a teacher who holds them in-clan at the level learned "
        "and 1 of the teacher's Willpower for each power, "
        f"{back_text(0, games, months, one_by_one=True)}, once a home troupe has accepted "
        "the character."
    )
