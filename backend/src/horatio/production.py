"""Downtime production (#1374): characters make items in downtime that are then
counted and used up at games: a Sanguine Harvest's fruit, vials of Abyssal Ichor, a
Hand of Glory, preserved blood.

**A troupe switches it on**, "Characters produce items in downtime"
(`Troupe.downtime_production`, off by default). While it is off nothing of it shows:
no Produce action on the form, and nothing on the responses. Items made while it was
on stay as they are; uses on an item are the item's, set by hand with the setting off
too.

**The Produce action** is a question of the kind `produce` on the downtime form,
added to each new cycle's form, and to the draft and open ones' when the setting is
switched on. It spends one general action, as the Quest action does, and shows only
to a character that holds something with a recipe (horatio.rules.recipes): a power,
a ritual or a skill. The answer names the recipe, and for some what is made
(`{"recipe": ..., "choice": ...}`), or for blood whose it is and how many points
(`{"recipe": "preserved_blood", "whose": ..., "points": n}`).

**Staff decide it on the response**, which shows the book's yield, uses, cap and
spoil date worked out from the character's sheet (`worked`). Approving, with the
numbers changed if they need to, puts the items on the response
(horatio.response_items), so they reach the character with the results, as any
equipment from a response does. Refusing makes none. Nothing is made without staff.

**On delivery** each item gets its recipe, whose blood it is and its spoil date (the
item's expiry, horatio.item_expiry: it counts while the troupe lets items expire, and
waits until then otherwise). Where the book says the oldest goes past the most a
character keeps (a Dark Vessel's wraith goes free, a fourth Milk of Set makes the
oldest inert, the oldest Mnemosyne Crystal breaks), the oldest is taken back, with the
reason; where it names a most and no more (Oubliette crystals), approving past it is
refused.
"""

import calendar
import uuid
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from typing import TYPE_CHECKING, Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, equipment, item_expiry, response_items, troupe_zones
from horatio.equipment import ItemFields
from horatio.item_expiry import Expiry
from horatio.models import (
    Answer,
    Character,
    CycleParticipant,
    DowntimeCycle,
    EquipmentItem,
    Question,
    Response,
    ResponseItem,
    Submission,
    Troupe,
    User,
)
from horatio.rules.recipes import Recipe, recipes
from horatio.sheets import conflict, unprocessable

if TYPE_CHECKING:
    from horatio.reference import Sheet
    from horatio.responses import WorkItem

PRODUCE = "produce"
RECIPE = "recipe"
CHOICE = "choice"
WHOSE = "whose"
POINTS = "points"
MOST_POINTS = 20
MOST_ITEMS = 50
WHOSE_LENGTH = 100
# The kind and grade a made item is given as.
KIND = "miscellaneous"
GRADE = "standard"
SPOILS = "It spoils."
LOST = "Past the most kept: the oldest goes"


def on(troupe: Troupe | None) -> bool:
    return troupe is not None and troupe.downtime_production


def now() -> datetime:
    return datetime.now(UTC)


# --- what a character can make -----------------------------------------------------------


def sheet_of(db: Session, character: Character) -> "Sheet":
    from horatio import play  # imports much of the app

    return play.sheet_of(db, character)


def skill_dots(sheet: "Sheet", name: str, detail: str = "") -> int:
    """The character's dots in a skill; with `detail`, in that one (Science: Botany)."""
    return max(
        (
            rating
            for (skill, held), (rating, _) in sheet.skills.items()
            if skill == name and (not detail or held.strip().casefold() == detail.casefold())
        ),
        default=0,
    )


def holds(sheet: "Sheet", recipe: Recipe) -> bool:
    needs = recipe.needs
    if needs.discipline:
        return sheet.disciplines.get(needs.discipline, 0) >= max(needs.level, 1)
    if needs.skill:
        return skill_dots(sheet, needs.skill) > 0
    return sheet.held(needs.category, needs.name)


def choices(db: Session, character: Character, sheet: "Sheet | None" = None) -> list[Recipe]:
    """The recipes the character can make, in the file's order."""
    sheet = sheet or sheet_of(db, character)
    return [r for r in recipes().values() if holds(sheet, r)]


def recipe_of(structured: dict[str, Any]) -> Recipe | None:
    return recipes().get(str(structured.get(RECIPE, "")))


def check_answer(
    db: Session,
    character: Character,
    question: Question,
    structured: dict[str, Any],
    before: Answer | None,
) -> tuple[dict[str, Any], Recipe]:
    """A Produce action's answer as it is kept: a recipe the character can make, what
    it makes of it if the recipe offers a choice, and for blood whose it is and how
    many points. One it had already is not checked against the sheet again."""
    recipe = recipe_of(structured)
    if recipe is None:
        raise unprocessable(f"{question.prompt!r}: choose what to make.")
    had = before is not None and before.structured.get(RECIPE) == recipe.key
    if not had and recipe.key not in {r.key for r in choices(db, character)}:
        raise unprocessable(f"{character.name} can't make {recipe.name}.")
    kept: dict[str, Any] = {RECIPE: recipe.key}
    if recipe.choices:
        choice = recipe.choice(structured.get(CHOICE))
        if choice is None:
            raise unprocessable(f"{recipe.name}: choose what to make.")
        kept[CHOICE] = choice.key
    if recipe.blood:
        whose = " ".join(str(structured.get(WHOSE, "")).split())
        if not whose:
            raise unprocessable(f"{question.prompt!r}: say whose blood it is.")
        if len(whose) > WHOSE_LENGTH:
            raise unprocessable(f"Name whose blood it is in {WHOSE_LENGTH} characters or fewer.")
        points = structured.get(POINTS, 1)
        if not isinstance(points, int) or isinstance(points, bool):
            raise unprocessable("Say how many points of blood, as a number.")
        if not 1 <= points <= MOST_POINTS:
            raise unprocessable(f"Keep 1 to {MOST_POINTS} points of blood.")
        kept[WHOSE] = whose
        kept[POINTS] = points
    return kept, recipe


def answer_text(structured: dict[str, Any]) -> str:
    """What the answer makes, in a few words: "Sanguine Harvest: Toxin"."""
    recipe = recipe_of(structured)
    if recipe is None:
        return ""
    if recipe.blood:
        return f"{recipe.name} of {structured.get(WHOSE, 'someone')}"
    choice = recipe.choice(structured.get(CHOICE))
    return f"{recipe.name}: {choice.name}" if choice else recipe.name


# --- the book's numbers, worked out --------------------------------------------------------


def add_months(day: date, months: int) -> date:
    month = day.month - 1 + months
    year = day.year + month // 12
    month = month % 12 + 1
    return date(year, month, min(day.day, calendar.monthrange(year, month)[1]))


def held_made(db: Session, character: Character, recipe: Recipe) -> list[EquipmentItem]:
    """The items of the recipe the character holds, oldest first."""
    return list(
        db.scalars(
            select(EquipmentItem)
            .where(
                EquipmentItem.character_id == character.id,
                EquipmentItem.recipe == recipe.key,
                EquipmentItem.status == "held",
            )
            .order_by(EquipmentItem.given_at, EquipmentItem.id)
        )
    )


def pending_made(
    db: Session, character: Character, recipe: Recipe, leaving_out: uuid.UUID | None
) -> int:
    """Items of the recipe approved on other responses, not given yet."""
    query = (
        select(ResponseItem.id)
        .join(Response, ResponseItem.response_id == Response.id)
        .join(Answer, Response.answer_id == Answer.id)
        .join(Submission, Answer.submission_id == Submission.id)
        .join(CycleParticipant, Submission.participant_id == CycleParticipant.id)
        .where(
            CycleParticipant.character_id == character.id,
            ResponseItem.given_at.is_(None),
            ResponseItem.fields[RECIPE].astext == recipe.key,
        )
    )
    if leaving_out is not None:
        query = query.where(Response.id != leaving_out)
    return len(list(db.scalars(query)))


def cap_of(sheet: "Sheet", recipe: Recipe) -> int | None:
    """The most of the recipe's items the character keeps, or None for no most."""
    cap = recipe.cap
    if cap is None:
        return None
    if cap.discipline:
        dots = sheet.disciplines.get(cap.discipline, 0)
        if cap.focus and cap.focus in sheet.focuses:
            dots *= 2
        return min(dots, cap.most) if cap.most is not None else dots
    if cap.skill:
        return skill_dots(sheet, cap.skill)
    return cap.most


@dataclass
class Worked:
    """What one Produce action makes, by the book, for the character now."""

    recipe: Recipe
    name: str
    count: int
    uses: int | None
    unit: str
    spoils_on: date | None
    # The most kept, how many it holds and has approved still to come, and those
    # that would be lost making these.
    cap: int | None
    held: int
    losing: list[EquipmentItem] = field(default_factory=list[EquipmentItem])
    # Why no more can be made, past a most where the oldest isn't lost.
    blocked: str | None = None
    # How the numbers came out, in words: "1 plant and 2 for Science: Botany".
    working: list[str] = field(default_factory=list[str])


def worked(
    db: Session,
    character: Character,
    troupe: Troupe,
    structured: dict[str, Any],
    *,
    response_id: uuid.UUID | None = None,
    count: int | None = None,
) -> Worked | None:
    """The book's numbers for the answer, from the character's sheet; `count`, for as
    many as staff make. None for an answer with no recipe."""
    recipe = recipe_of(structured)
    if recipe is None:
        return None
    sheet = sheet_of(db, character)
    working: list[str] = []
    book_count = recipe.count.base
    if recipe.count.skill:
        dots = skill_dots(sheet, recipe.count.skill, recipe.count.detail)
        book_count += dots
        skill = recipe.count.skill + (f": {recipe.count.detail}" if recipe.count.detail else "")
        working.append(f"{recipe.count.base} and {dots} for {skill}")
    choice = recipe.choice(structured.get(CHOICE))
    uses = choice.uses if choice else recipe.uses
    unit = choice.unit if choice else recipe.unit
    if recipe.blood:
        uses = int(structured.get(POINTS, 1))
    for focus, more in recipe.focus:
        if focus in sheet.focuses and uses is not None:
            uses += more
            working.append(f"{more} more each for the {focus} focus")
    today = troupe_zones.rule_day(troupe)
    months = recipe.life_months
    if recipe.life_skill:
        months = skill_dots(sheet, recipe.life_skill)
        working.append(f"keeps {months} months for {recipe.life_skill}")
    spoils_on = add_months(today, months) if months else None
    made = book_count if count is None else count
    cap = cap_of(sheet, recipe)
    held = held_made(db, character, recipe)
    pending = pending_made(db, character, recipe, response_id)
    losing: list[EquipmentItem] = []
    blocked: str | None = None
    if cap is not None:
        over = len(held) + pending + made - cap
        if over > 0 and recipe.oldest_lost:
            losing = held[:over]
        elif over > 0:
            room = max(cap - len(held) - pending, 0)
            blocked = (
                f"{character.name} keeps at most {cap} ({recipe.page_text}), and has"
                f" {len(held) + pending}: {'none' if room == 0 else room} more can be made."
            )
    name = answer_text(structured) or recipe.name
    return Worked(
        recipe=recipe,
        name=name,
        count=book_count,
        uses=uses,
        unit=unit if uses is not None else "",
        spoils_on=spoils_on,
        cap=cap,
        held=len(held) + pending,
        losing=losing,
        blocked=blocked,
        working=working,
    )


# --- staff decide --------------------------------------------------------------------------


@dataclass(frozen=True)
class Approval:
    """What staff make: as the book has it, or changed."""

    count: int
    uses: int | None
    spoils_on: date | None
    # For blood: the character it is from, if staff link one.
    blood_of_id: uuid.UUID | None = None


def require_produce(item: "WorkItem") -> Recipe:
    if item.question.kind != PRODUCE:
        raise unprocessable("This is not a Produce action.")
    if item.cycle.status == "complete":
        raise conflict("This cycle is complete.")
    recipe = recipe_of(item.answer.structured)
    if recipe is None:
        raise conflict("This action names nothing to make.")
    return recipe


def unsent_rows(db: Session, response: Response) -> list[ResponseItem]:
    """What an earlier approval put on the response, not given yet."""
    return [
        row
        for row in response_items.on_responses(db, [response.id]).get(response.id, [])
        if row.given_at is None and RECIPE in row.fields
    ]


def clear(db: Session, response: Response) -> None:
    for row in unsent_rows(db, response):
        db.delete(row)
    db.flush()


def given_already(db: Session, response: Response) -> bool:
    return any(
        row.given_at is not None and RECIPE in row.fields
        for row in response_items.on_responses(db, [response.id]).get(response.id, [])
    )


def approve(db: Session, staff: User, item: "WorkItem", troupe: Troupe, approval: Approval) -> None:
    """Approve the Produce action: its items go on the response, and reach the
    character with the results. Approving again replaces what the last approval put
    there, until it is given."""
    recipe = require_produce(item)
    response_items.require_giver(db, staff, item, troupe)
    if given_already(db, item.response):
        raise conflict("Its items have gone with the results: change them on the Equipment tab.")
    if not 1 <= approval.count <= MOST_ITEMS:
        raise unprocessable(f"Make 1 to {MOST_ITEMS} items.")
    if approval.uses is not None and not 0 < approval.uses <= equipment.MOST_USES:
        raise unprocessable(f"Each item has 1 to {equipment.MOST_USES} uses.")
    if approval.spoils_on is not None and approval.spoils_on < troupe_zones.rule_day(troupe):
        raise unprocessable("Choose a spoil date from today on.")
    found = worked(
        db,
        item.character,
        troupe,
        item.answer.structured,
        response_id=item.response.id,
        count=approval.count,
    )
    assert found is not None
    if found.blocked:
        raise conflict(found.blocked)
    blood_of: Character | None = None
    if recipe.blood and approval.blood_of_id is not None:
        blood_of = db.get(Character, approval.blood_of_id)
        if blood_of is None:
            raise unprocessable("No such character.")
    clear(db, item.response)
    unit = found.unit or ("use" if approval.uses is not None else "")
    name = f"{recipe.name} of {blood_of.name}" if blood_of else found.name
    description = f"{recipe.description} ({recipe.page_text})".strip()
    fields = ItemFields(
        name=name,
        kind=KIND,
        grade=GRADE,
        description=description,
        uses=approval.uses,
        unit=unit if approval.uses is not None else "",
    )
    extra: dict[str, Any] = {
        RECIPE: recipe.key,
        "cap": found.cap,
        "oldest_lost": recipe.oldest_lost,
        "spoils_on": approval.spoils_on.isoformat() if approval.spoils_on else None,
    }
    if recipe.blood:
        extra["blood_of_id"] = str(blood_of.id) if blood_of else None
        extra["blood_of_name"] = (
            blood_of.name if blood_of else item.answer.structured.get(WHOSE, "")
        )
    for _ in range(approval.count):
        row = response_items.add(db, staff, item, troupe, response_items.NewItem(fields))
        row.fields = {**row.fields, **extra}
    item.response.production = {
        "decision": "approved",
        "count": approval.count,
        "uses": approval.uses,
        "spoils_on": extra["spoils_on"],
        "by": str(staff.id),
        "at": now().isoformat(),
    }
    db.flush()
    audit.record(
        db,
        staff,
        "response.production_approved",
        troupe_id=troupe.id,
        character_id=item.character.id,
        response_id=item.response.id,
        what=f"{approval.count} × {name}",
    )


def refuse(db: Session, staff: User, item: "WorkItem", troupe: Troupe) -> None:
    """Refuse the Produce action: nothing is made, and what an earlier approval put
    on the response comes off."""
    require_produce(item)
    response_items.require_giver(db, staff, item, troupe)
    if given_already(db, item.response):
        raise conflict("Its items have gone with the results: take them back on the Equipment tab.")
    clear(db, item.response)
    item.response.production = {
        "decision": "refused",
        "by": str(staff.id),
        "at": now().isoformat(),
    }
    db.flush()
    audit.record(
        db,
        staff,
        "response.production_refused",
        troupe_id=troupe.id,
        character_id=item.character.id,
        response_id=item.response.id,
        what=answer_text(item.answer.structured),
    )


# --- delivered -----------------------------------------------------------------------------


def spoil_date(fields: dict[str, Any]) -> date | None:
    raw = fields.get("spoils_on")
    return date.fromisoformat(raw) if isinstance(raw, str) else None


def spoils(troupe: Troupe, fields: dict[str, Any]) -> Expiry | None:
    """A made item's spoil date as the expiry it is given with, while the troupe lets
    items expire; set by `made` otherwise."""
    day = spoil_date(fields)
    if day is None or not item_expiry.applies(troupe):
        return None
    return Expiry("date", on=max(day, item_expiry.now().date()), note=SPOILS)


def made(
    db: Session,
    giver: User,
    troupe: Troupe,
    character: Character,
    item: EquipmentItem,
    fields: dict[str, Any],
) -> None:
    """A made item has just been given with the results: it keeps its recipe, whose
    blood it is and its spoil date; past the most kept, the oldest goes."""
    item.recipe = fields.get(RECIPE)
    if fields.get("blood_of_id"):
        item.blood_of_id = uuid.UUID(fields["blood_of_id"])
    item.blood_of_name = fields.get("blood_of_name") or ""
    day = spoil_date(fields)
    if day is not None and item.expiry_kind is None:
        # Kept while the troupe doesn't let items expire: it counts once it does.
        item.expiry_kind = "date"
        item.expires_on = day
        item.expiry_from = item_expiry.now()
        item.expiry_note = SPOILS
    db.flush()
    cap = fields.get("cap")
    recipe = recipes().get(item.recipe or "")
    if recipe is None or not isinstance(cap, int) or not fields.get("oldest_lost"):
        return
    held = held_made(db, character, recipe)
    for old in held[: max(len(held) - cap, 0)]:
        equipment.take_back(db, giver, troupe, old, f"{LOST} ({recipe.page_text}).")


# --- whose blood ---------------------------------------------------------------------------


def blood_held(db: Session, troupe_id: uuid.UUID) -> list[tuple[EquipmentItem, Character]]:
    """Blood of characters held by the troupe's home characters, by holder."""
    ids = {c.id: c for c in equipment.home_characters(db, troupe_id)}
    if not ids:
        return []
    rows = db.scalars(
        select(EquipmentItem)
        .where(
            EquipmentItem.character_id.in_(ids),
            EquipmentItem.status == "held",
            EquipmentItem.recipe == "preserved_blood",
        )
        .order_by(EquipmentItem.given_at, EquipmentItem.id)
    )
    found = [(item, ids[item.character_id]) for item in rows]
    return sorted(found, key=lambda f: (f[1].name.casefold(), f[0].given_at))


# --- the setting ---------------------------------------------------------------------------


def set_on(db: Session, staff: User, troupe: Troupe, switched_on: bool) -> None:
    """Switch downtime production on or off. Switched on, the troupe's draft and open
    cycles' forms gain the Produce action; switched off, it stays on them, unseen."""
    from horatio import downtimes  # imports this module

    if troupe.downtime_production == switched_on:
        return
    troupe.downtime_production = switched_on
    audit.record(
        db,
        staff,
        "house.production",
        troupe_id=troupe.id,
        setting="on" if switched_on else "off",
    )
    if not switched_on:
        return
    cycles = db.scalars(
        select(DowntimeCycle).where(
            DowntimeCycle.troupe_id == troupe.id, DowntimeCycle.status.in_(("draft", "open"))
        )
    )
    for cycle in cycles:
        form = downtimes.questions(db, cycle)
        if any(q.kind == PRODUCE for q in form):
            continue
        specs = [downtimes.spec_of(q) for q in form]
        downtimes.write_questions(db, staff, cycle, [*specs, downtimes.produce_question()], troupe)
