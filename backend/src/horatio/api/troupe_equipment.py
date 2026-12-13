"""A troupe's equipment (horatio.equipment): given to its home characters by its
storytellers and assistant storytellers, changed and taken back by them, with the
troupe's own templates; and a character's equipment, for whoever sees its sheet,
which its player or staff give to another home character or discard, and staff
restore. A troupe that lets items expire gives them an expiry (horatio.item_expiry)."""

import uuid
from collections import Counter
from datetime import date, datetime
from typing import Annotated, Any, Literal

from fastapi import HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, equipment, item_expiry, production, quest_runs
from horatio.api.downtimes import staff_troupe
from horatio.api.equipment import (
    EquipmentFactsOut,
    EquipmentItemQuality,
    EquipmentModifierOut,
    facts_out,
    modifier_out,
)
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.equipment import EquipmentRefused, ItemFields, ItemQuality, SpecialEffect
from horatio.item_expiry import Expiry
from horatio.models import (
    Character,
    DowntimeCycle,
    EquipmentEvent,
    EquipmentItem,
    EquipmentTemplate,
    Troupe,
    User,
)
from horatio.permissions import (
    TroupeAction,
    acting_as_custodian,
    can_view_character,
    playable_character,
    visible_character,
)
from horatio.rules.equipment import EquipmentRules, item_qualities

router = APIRouter(tags=["equipment"])

Status = Literal["held", "taken_back", "discarded"]
Kind = Literal["melee", "ranged", "protective", "miscellaneous", "text"]
Grade = Literal["cheap", "standard", "special"]
STATUSES: tuple[Status, ...] = ("held", "taken_back", "discarded")


class SpecialEffectModel(BaseModel):
    name: str = Field(max_length=100)
    # What it does, in the troupe's words.
    effect: str = Field(max_length=1000)


class EquipmentItemQualityOut(BaseModel):
    name: str
    detail: str
    # What it does and where, from the holder's rules; None for a quality they no
    # longer have.
    effect: str | None
    # What it does at the table, in a few words: "+3 initiative".
    play: str | None
    page: str | None


ExpiryKind = Literal["date", "games", "cycle"]


class ExpiryIn(BaseModel):
    """When an item expires (horatio.item_expiry): on a day (`on`, the last day it is
    held), after a number of the holder's games from now (`games`), or at the end of
    the troupe's open downtime cycle; with a note on what happens."""

    kind: ExpiryKind
    on: date | None = None
    games: int | None = Field(default=None, ge=1, le=item_expiry.MOST_GAMES)
    note: str = Field(default="", max_length=300)


class ExpiryOut(BaseModel):
    """When a held item expires, for whoever sees it; shown only while its holder's
    home troupe lets items expire."""

    kind: ExpiryKind
    # The last day it is held.
    on: date | None
    # The holder's games left before it expires.
    games_left: int | None
    # The downtime cycle it expires with, and that cycle's deadline.
    cycle_name: str | None
    cycle_closes_at: datetime | None
    # What happens when it expires: "The blessing fades".
    note: str


class DiscardedOut(BaseModel):
    """When a discarded item was discarded, by whom, and the note they left."""

    at: datetime
    by_name: str | None
    note: str


class EquipmentItemOut(BaseModel):
    id: uuid.UUID
    # Who holds it; once taken back or discarded, who last held it.
    character_id: uuid.UUID
    character_name: str
    character_kind: str  # pc | npc
    # An NPC's form: "stock" for a Stock NPC (#1043), whose page is its builder.
    character_npc_form: str | None = None
    # A PC's player.
    player_name: str | None
    name: str
    kind: str
    # The kind as the holder's rules name it: "Melee weapon".
    kind_name: str
    grade: str
    # Made special by a troupe's staff: any number of qualities, and effects of its own.
    special: bool
    special_troupe_name: str | None
    qualities: list[EquipmentItemQualityOut]
    # Its Artisan and Masterwork were added while crafting, and take no slot.
    crafted: bool
    # A bow or crossbow: it may shoot with Athletics instead of Firearms (p. 279).
    archaic: bool
    effects: list[SpecialEffectModel]
    description: str
    # Uses left (#1374): a vial's doses, a Hand of Glory's uses; None for an item that
    # isn't used up, 0 for one used up. What one is called: use, dose, point or item.
    uses_left: int | None = None
    uses_unit: str = ""
    # Blood of a character (horatio.production): whose it is.
    blood_of_name: str = ""
    # None unless the reader is staff of the holder's home troupe.
    staff_note: str | None
    facts: EquipmentFactsOut
    # What its qualities do to the holder's test pools while it is equipped.
    modifiers: list[EquipmentModifierOut]
    # The attacks it makes, as the Pools tab keys them (MET: VTM p. 279): "attack:Melee",
    # and "attack:Athletics" too for one thrown or a bow. Empty for gear (#1326).
    attacks: list[str] = []
    status: Status
    # The troupe that gave it, who gave it and when. For a Vampiric Text moved from
    # the sheet (from_sheet), the holder's home troupe then, if it had one, and
    # when it was put on the sheet.
    troupe_id: uuid.UUID | None
    troupe_name: str | None
    given_by_name: str | None
    given_at: datetime
    from_sheet: bool
    # The reader can change it or take it back: staff of the holder's home troupe.
    can_change: bool
    # Set once it is discarded.
    discarded: DiscardedOut | None
    # When it expires, while it is held and its holder's home troupe lets items
    # expire; None if it doesn't.
    expiry: ExpiryOut | None = None
    # Why it is out of use: a quest's consequence has it until the quest is over
    # (horatio.quest_runs). None while it can be used.
    out_of_use: str | None = None


class EventDowntimeOut(BaseModel):
    """The downtime response an item, or a change to it, was given from (#508)."""

    cycle_id: uuid.UUID
    cycle_name: str
    response_id: uuid.UUID


class EquipmentEventOut(BaseModel):
    id: uuid.UUID
    # given | changed | taken_back, and from #282 passed | discarded | restored.
    action: str
    at: datetime
    actor_name: str | None
    # The troupe whose staff did it.
    troupe_name: str | None
    from_character_id: uuid.UUID | None
    from_name: str
    to_character_id: uuid.UUID | None
    to_name: str
    reason: str
    # A line saying what happened: "Changed: qualities now Accurate, Long Range".
    summary: str
    # For a change, each field changed: {field: {"from": ..., "to": ...}}.
    changes: dict[str, Any]
    # Given from a downtime response: its reason says so, linking to it.
    downtime: EventDowntimeOut | None = None


class EquipmentItemDetailOut(EquipmentItemOut):
    # Oldest first.
    history: list[EquipmentEventOut]


class EquipmentHolderOut(BaseModel):
    """A home character of the troupe, which it can give equipment to."""

    id: uuid.UUID
    name: str
    kind: str  # pc | npc
    player_name: str | None
    # Its rules check what it is given.
    splat: str


class EquipmentGiverOut(BaseModel):
    """Someone who gave an item the troupe's home characters hold or held."""

    id: uuid.UUID
    name: str


class TroupeEquipmentOut(BaseModel):
    # The troupe's name, for item cards printed from its roster (#1377).
    troupe_name: str
    items: list[EquipmentItemOut]
    # The troupe's active home characters, PCs and NPCs, by name.
    characters: list[EquipmentHolderOut]
    # Who gave the troupe's items, by name, to search by.
    givers: list[EquipmentGiverOut]
    # How many more items match with a status not asked for: {"discarded": 2}.
    not_shown: dict[str, int]


class EquipmentReceiverOut(BaseModel):
    """A character the holder's items can be given to."""

    id: uuid.UUID
    name: str
    kind: str  # pc | npc
    player_name: str | None
    # The titles it holds in the home troupe, "Prince"; empty for none.
    title: str


class CharacterEquipmentOut(BaseModel):
    items: list[EquipmentItemOut]
    # Its home troupe, which gives it equipment; None if it has none. Its name goes on
    # the character's printed item cards (#1377).
    home_troupe_id: uuid.UUID | None
    home_troupe_name: str | None = None
    # The reader is staff of that troupe, who give it equipment.
    can_give: bool
    # The reader gives its items to another character, or discards them: its player
    # or its home troupe's staff.
    can_pass: bool
    # Who they can go to, if the reader can pass them: the home troupe's PCs and the
    # NPCs holding a title there, or for staff every home character. Kept on the
    # phone with the items, so a give works at a game with no signal.
    receivers: list[EquipmentReceiverOut]


class EquipmentFieldsIn(BaseModel):
    name: str = Field(max_length=200)
    kind: Kind
    grade: Literal["cheap", "standard", "special"]
    qualities: list[EquipmentItemQuality] = Field(
        default_factory=list[EquipmentItemQuality], max_length=30
    )
    crafted: bool = False
    # A bow or crossbow: it may shoot with Athletics instead of Firearms (p. 279).
    archaic: bool = False
    # Only a special item has them.
    effects: list[SpecialEffectModel] = Field(
        default_factory=list[SpecialEffectModel], max_length=20
    )
    description: str = Field(default="", max_length=4000)


class EquipmentItemFieldsIn(EquipmentFieldsIn):
    staff_note: str = Field(default="", max_length=4000)
    # Uses left, and what one is called (#1374); None for an item that isn't used up.
    uses: int | None = Field(default=None, ge=0, le=equipment.MOST_USES)
    unit: Literal["", "use", "dose", "point", "item"] = ""


class GiveEquipmentIn(EquipmentItemFieldsIn):
    character_id: uuid.UUID
    # The template it was started from, for its history.
    template: str | None = Field(default=None, max_length=200)
    # When it expires, if the troupe lets items expire; None for never.
    expiry: ExpiryIn | None = None


class ChangeEquipmentIn(EquipmentItemFieldsIn):
    # Told to the holder's player; needed unless only the staff note changes.
    reason: str = Field(default="", max_length=1000)
    # Its new expiry, or None to remove it. Left out, the expiry stays as it is.
    expiry: ExpiryIn | None = None


class ItemExpiryOut(BaseModel):
    """What the item editor offers for an expiry."""

    # The troupe lets items expire.
    on: bool
    # Its open downtime cycle, which an item can expire with; None if none is open.
    cycle_id: uuid.UUID | None
    cycle_name: str | None
    cycle_closes_at: datetime | None


class ItemsExpireIn(BaseModel):
    on: bool


class TakeBackEquipmentIn(BaseModel):
    reason: str = Field(max_length=1000)


class GiveToIn(BaseModel):
    to_character_id: uuid.UUID
    # Why, if anyone likes: "lost at cards".
    note: str = Field(default="", max_length=300)


class DiscardIn(BaseModel):
    # Where it went, if anyone likes: "lost in the river", "sold".
    note: str = Field(default="", max_length=300)


class EquipmentTemplateIn(EquipmentFieldsIn):
    # The splat whose rules check it: those of the character it was built for.
    splat: str = "vampire"


class TroupeTemplateOut(BaseModel):
    id: uuid.UUID
    name: str
    kind: str
    grade: str
    qualities: list[EquipmentItemQuality]
    crafted: bool
    # A bow or crossbow: it may shoot with Athletics instead of Firearms (p. 279).
    archaic: bool
    effects: list[SpecialEffectModel]
    description: str


# --- helpers ----------------------------------------------------------------------------


def fields_in(body: EquipmentFieldsIn) -> ItemFields:
    return ItemFields(
        name=body.name,
        kind=body.kind,
        grade=body.grade,
        qualities=tuple(ItemQuality(q.name, q.detail) for q in body.qualities),
        crafted=body.crafted,
        effects=tuple(SpecialEffect(e.name, e.effect) for e in body.effects),
        description=body.description,
        staff_note=body.staff_note if isinstance(body, EquipmentItemFieldsIn) else "",
        archaic=body.archaic,
        uses=body.uses if isinstance(body, EquipmentItemFieldsIn) else None,
        unit=body.unit if isinstance(body, EquipmentItemFieldsIn) else "",
    )


def expiry_in(body: ExpiryIn | None) -> Expiry | None:
    return Expiry(body.kind, body.on, body.games, body.note) if body else None


def refusal(error: EquipmentRefused) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error))


class Reader:
    """What the reader may see and do, asked once per troupe and rules once per
    splat, for a list. With no reader (a printed sheet), no staff note and no
    changes."""

    def __init__(self, db: Session, user: User | None) -> None:
        self.db = db
        self.user = user
        self.troupes: dict[uuid.UUID, Troupe] = {}
        self.managing: dict[uuid.UUID, bool] = {}
        self.rules: dict[tuple[str, uuid.UUID | None], EquipmentRules] = {}
        self.names: dict[uuid.UUID, str] = {}
        self.unusable: dict[uuid.UUID, dict[uuid.UUID, str]] = {}

    def troupe(self, troupe_id: uuid.UUID) -> Troupe:
        if troupe_id not in self.troupes:
            self.troupes[troupe_id] = self.db.get_one(Troupe, troupe_id)
        return self.troupes[troupe_id]

    def manages(self, character: Character) -> bool:
        if self.user is None:
            return False
        home = equipment.home_of(character)
        if home is None:
            return acting_as_custodian(self.user, character=character)
        if home not in self.managing:
            self.managing[home] = equipment.can_manage(self.db, self.user, self.troupe(home))
        return self.managing[home]

    def out_of_use(self, character: Character) -> dict[uuid.UUID, str]:
        """The holder's items a quest's consequence has out of use (horatio.quest_runs)."""
        if character.id not in self.unusable:
            self.unusable[character.id] = quest_runs.out_of_use(self.db, [character.id])
        return self.unusable[character.id]

    def rules_for(self, character: Character) -> EquipmentRules:
        key = (character.splat, equipment.home_of(character))
        if key not in self.rules:
            self.rules[key] = equipment.equipment_rules(self.db, *key)
        return self.rules[key]

    def user_name(self, user_id: uuid.UUID | None) -> str | None:
        if user_id is None:
            return None
        if user_id not in self.names:
            found = self.db.get(User, user_id)
            self.names[user_id] = found.display_name if found else ""
        return self.names[user_id] or None

    def player_name(self, character: Character) -> str | None:
        return self.user_name(character.player_id) if character.kind == "pc" else None

    def item(self, item: EquipmentItem, character: Character) -> EquipmentItemOut:
        rules = self.rules_for(character)
        qualities = item_qualities(item.qualities)
        found = equipment.assess(rules, item.kind, qualities, item.grade, crafted=item.crafted)
        manages = self.manages(character)
        return EquipmentItemOut(
            id=item.id,
            character_id=character.id,
            character_name=character.name,
            character_kind=character.kind,
            character_npc_form=character.npc_form,
            player_name=self.player_name(character),
            name=item.name,
            kind=item.kind,
            kind_name=kind.name if (kind := rules.kinds.get(item.kind)) else item.kind,
            grade=item.grade,
            special=item.grade == "special",
            special_troupe_name=(
                self.troupe(item.special_troupe_id).name if item.special_troupe_id else None
            ),
            qualities=[
                EquipmentItemQualityOut(
                    name=q.name,
                    detail=q.detail,
                    effect=quality.effect if quality else None,
                    play=quality.play if quality else None,
                    page=quality.page if quality else None,
                )
                for q in qualities
                for quality in [rules.qualities.get((item.kind, q.name))]
            ],
            crafted=item.crafted,
            archaic=item.archaic,
            effects=[SpecialEffectModel(**e) for e in item.effects],
            description=item.description,
            uses_left=item.uses_left,
            uses_unit=item.uses_unit,
            blood_of_name=item.blood_of_name,
            staff_note=item.staff_note if manages else None,
            facts=facts_out(found.facts),
            modifiers=[modifier_out(m) for m in equipment.item_modifiers(rules, item)],
            attacks=[a.removeprefix("pool:") for a in equipment.weapon_attacks(rules, item)],
            status=item.status,  # type: ignore[arg-type]  # checked by the database
            troupe_id=item.troupe_id,
            troupe_name=self.troupe(item.troupe_id).name if item.troupe_id else None,
            given_by_name=self.user_name(item.given_by),
            given_at=item.given_at,
            from_sheet=item.from_sheet,
            can_change=manages and item.status == "held",
            discarded=self.discarded(item) if item.status == "discarded" else None,
            expiry=self.expiry(item, character),
            out_of_use=self.out_of_use(character).get(item.id) if item.status == "held" else None,
        )

    def expiry(self, item: EquipmentItem, character: Character) -> ExpiryOut | None:
        home = equipment.home_of(character)
        if item.expiry_kind is None or item.status != "held" or home is None:
            return None
        if not item_expiry.applies(self.troupe(home)):
            return None
        cycle = (
            self.db.get_one(DowntimeCycle, item.expires_cycle_id) if item.expires_cycle_id else None
        )
        return ExpiryOut(
            kind=item.expiry_kind,  # type: ignore[arg-type]  # checked by the database
            on=item.expires_on,
            games_left=(
                item_expiry.games_left(self.db, item, item_expiry.now())
                if item.expiry_kind == "games"
                else None
            ),
            cycle_name=cycle.name if cycle else None,
            cycle_closes_at=cycle.closes_at if cycle else None,
            note=item.expiry_note,
        )

    def discarded(self, item: EquipmentItem) -> DiscardedOut | None:
        event = self.db.scalar(
            select(EquipmentEvent)
            .where(EquipmentEvent.item_id == item.id, EquipmentEvent.action == "discarded")
            .order_by(EquipmentEvent.created_at.desc(), EquipmentEvent.id.desc())
            .limit(1)
        )
        if event is None:
            return None
        return DiscardedOut(
            at=event.created_at, by_name=self.user_name(event.actor_id), note=event.reason
        )

    def detail(self, item: EquipmentItem, character: Character) -> EquipmentItemDetailOut:
        rules = self.rules_for(character)
        history = [
            EquipmentEventOut(
                id=e.id,
                action=e.action,
                at=e.created_at,
                actor_name=self.user_name(e.actor_id),
                troupe_name=self.troupe(e.troupe_id).name if e.troupe_id else None,
                from_character_id=e.from_character_id,
                from_name=e.from_name,
                to_character_id=e.to_character_id,
                to_name=e.to_name,
                reason=e.reason,
                summary=equipment.event_summary(
                    rules, e, self.troupe(e.troupe_id).name if e.troupe_id else None
                ),
                changes=e.changes,
                downtime=(
                    EventDowntimeOut(
                        cycle_id=source["cycle_id"],
                        cycle_name=source["cycle"],
                        response_id=source["response_id"],
                    )
                    if (source := e.changes.get("downtime"))
                    else None
                ),
            )
            for e in equipment.history(self.db, item)
        ]
        return EquipmentItemDetailOut(**self.item(item, character).model_dump(), history=history)


def troupe_item(db: DbSession, user: User, troupe: Troupe, item_id: uuid.UUID) -> EquipmentItem:
    """The item, held by a character the reader can see, or 404. One held by a
    character of another home troupe is refused by horatio.equipment."""
    item = db.get(EquipmentItem, item_id)
    if item is None or not can_view_character(db, user, db.get_one(Character, item.character_id)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such item.")
    equipment.require_home(troupe, db.get_one(Character, item.character_id))
    return item


def template_out(t: EquipmentTemplate) -> TroupeTemplateOut:
    return TroupeTemplateOut(
        id=t.id,
        name=t.name,
        kind=t.kind,
        grade=t.grade,
        qualities=[
            EquipmentItemQuality(name=q.name, detail=q.detail) for q in item_qualities(t.qualities)
        ],
        crafted=t.crafted,
        archaic=t.archaic,
        effects=[SpecialEffectModel(**e) for e in t.effects],
        description=t.description,
    )


# --- the troupe's Equipment tab -----------------------------------------------------------


@router.get("/troupes/{troupe_id}/equipment")
def troupe_equipment(
    troupe_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
    character_id: Annotated[list[uuid.UUID] | None, Query()] = None,
    kind: Kind | None = None,
    quality: Annotated[str | None, Query(max_length=100)] = None,
    grade: Grade | None = None,
    q: Annotated[str, Query(max_length=200)] = "",
    status: Annotated[list[Status] | None, Query()] = None,
    given_by: uuid.UUID | None = None,
    given_after: datetime | None = None,
    given_before: datetime | None = None,
    retired: bool = False,
    sort: Literal["holder", "name", "date"] = "holder",
) -> TroupeEquipmentOut:
    """The items the troupe's home characters hold, whichever troupe gave them, by
    holder (issue #284): those of some characters, of a kind, quality or grade, with
    words (`q`) in their name, description, qualities, special effects or staff
    note, given by someone between two times. `status` asks for those taken back
    or discarded as well or instead; `retired` for retired characters' too. Sorted
    by holder, name or the date given, newest first."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_EQUIPMENT)
    reader = Reader(db, user)
    asked = set(status or ["held"])
    found = equipment.troupe_items(
        db,
        troupe.id,
        character_ids=character_id or [],
        match=equipment.ItemMatch(kind=kind, quality=quality, grade=grade, text=q),
        statuses=STATUSES,
        given_by=given_by,
        given_after=given_after,
        given_before=given_before,
        retired=retired,
        sort=sort,
    )
    return TroupeEquipmentOut(
        troupe_name=troupe.name,
        items=[reader.item(item, character) for item, character in found if item.status in asked],
        characters=[
            EquipmentHolderOut(
                id=c.id,
                name=c.name,
                kind=c.kind,
                player_name=reader.player_name(c),
                splat=c.splat,
            )
            for c in equipment.home_characters(db, troupe.id)
        ],
        givers=[
            EquipmentGiverOut(id=u.id, name=u.display_name) for u in equipment.givers(db, troupe.id)
        ],
        not_shown=dict(Counter(item.status for item, _ in found if item.status not in asked)),
    )


@router.post("/troupes/{troupe_id}/equipment", status_code=status.HTTP_201_CREATED)
def give_equipment(
    troupe_id: uuid.UUID, body: GiveEquipmentIn, db: DbSession, user: CurrentUser
) -> EquipmentItemOut:
    """Give one of the troupe's home characters an item. One for a character whose
    home is elsewhere, or that breaks the rules between qualities, is refused with
    the reason."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_EQUIPMENT)
    character = visible_character(db, user, body.character_id)
    try:
        item = equipment.give(
            db,
            user,
            troupe,
            character,
            fields_in(body),
            template=body.template,
            expiry=expiry_in(body.expiry),
        )
    except EquipmentRefused as error:
        raise refusal(error) from None
    db.commit()
    return Reader(db, user).item(item, character)


@router.get("/troupes/{troupe_id}/equipment/templates")
def troupe_templates(
    troupe_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> list[TroupeTemplateOut]:
    """The troupe's own templates. The book's are with the rules (GET
    /rules/{splat}/equipment)."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_EQUIPMENT)
    return [template_out(t) for t in equipment.troupe_templates(db, troupe.id)]


@router.post("/troupes/{troupe_id}/equipment/templates", status_code=status.HTTP_201_CREATED)
def save_template(
    troupe_id: uuid.UUID, body: EquipmentTemplateIn, db: DbSession, user: CurrentUser
) -> TroupeTemplateOut:
    """Keep an item as one of the troupe's templates, checked as any item is."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_EQUIPMENT)
    try:
        template = equipment.save_template(db, user, troupe, body.splat, fields_in(body))
    except EquipmentRefused as error:
        raise refusal(error) from None
    db.commit()
    return template_out(template)


@router.delete(
    "/troupes/{troupe_id}/equipment/templates/{template_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def delete_template(
    troupe_id: uuid.UUID, template_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> None:
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_EQUIPMENT)
    template = db.get(EquipmentTemplate, template_id)
    if template is None or template.troupe_id != troupe.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such template.")
    equipment.delete_template(db, user, troupe, template)
    db.commit()


def expiry_choices(db: Session, troupe: Troupe) -> ItemExpiryOut:
    cycle = item_expiry.open_cycle(db, troupe)
    return ItemExpiryOut(
        on=troupe.items_expire,
        cycle_id=cycle.id if cycle else None,
        cycle_name=cycle.name if cycle else None,
        cycle_closes_at=cycle.closes_at if cycle else None,
    )


@router.get("/troupes/{troupe_id}/equipment/expiry")
def item_expiry_choices(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> ItemExpiryOut:
    """Whether the troupe lets items expire, and the downtime cycle an item can
    expire with: what the item editor offers."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_EQUIPMENT)
    return expiry_choices(db, troupe)


@router.put("/troupes/{troupe_id}/item-expiry")
def set_items_expire(
    troupe_id: uuid.UUID, body: ItemsExpireIn, db: DbSession, user: CurrentUser
) -> ItemExpiryOut:
    """Switch on or off "Items can expire". Off, no expiry shows or runs, and those
    already set wait until it is switched on again."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_HOUSE_RULES)
    if troupe.items_expire != body.on:
        troupe.items_expire = body.on
        audit.record(
            db, user, "house.items_expire", troupe_id=troupe.id, setting="on" if body.on else "off"
        )
    db.commit()
    return expiry_choices(db, troupe)


class ProductionSettingIn(BaseModel):
    on: bool


class ProductionSettingOut(BaseModel):
    on: bool


@router.put("/troupes/{troupe_id}/production")
def set_downtime_production(
    troupe_id: uuid.UUID, body: ProductionSettingIn, db: DbSession, user: CurrentUser
) -> ProductionSettingOut:
    """Switch on or off "Characters produce items in downtime" (horatio.production).
    On, the troupe's draft and open cycles' forms gain the Produce action, as new
    cycles' forms do. Off, nothing of it shows; items made stay as they are."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_HOUSE_RULES)
    production.set_on(db, user, troupe, body.on)
    db.commit()
    return ProductionSettingOut(on=troupe.downtime_production)


class BloodHeldOut(BaseModel):
    """Blood of a character one of the troupe's characters holds (horatio.production)."""

    item_id: uuid.UUID
    holder_id: uuid.UUID
    holder_name: str
    # Whose blood it is: the character staff linked, or the player's words.
    blood_of_id: uuid.UUID | None
    blood_of_name: str
    points: int | None
    spoils_on: date | None


@router.get("/troupes/{troupe_id}/blood-held")
def blood_held(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> list[BloodHeldOut]:
    """Who holds whose blood: Blood of a character made in downtime and held by the
    troupe's home characters."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_EQUIPMENT)
    return [
        BloodHeldOut(
            item_id=item.id,
            holder_id=holder.id,
            holder_name=holder.name,
            blood_of_id=item.blood_of_id,
            blood_of_name=item.blood_of_name,
            points=item.uses_left,
            spoils_on=item.expires_on if item.expiry_kind == "date" else None,
        )
        for item, holder in production.blood_held(db, troupe.id)
    ]


@router.get("/troupes/{troupe_id}/equipment/{item_id}")
def equipment_item(
    troupe_id: uuid.UUID, item_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> EquipmentItemDetailOut:
    """An item, with its history: where it came from and every change since."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_EQUIPMENT)
    item = troupe_item(db, user, troupe, item_id)
    return Reader(db, user).detail(item, db.get_one(Character, item.character_id))


@router.put("/troupes/{troupe_id}/equipment/{item_id}")
def change_equipment(
    troupe_id: uuid.UUID,
    item_id: uuid.UUID,
    body: ChangeEquipmentIn,
    db: DbSession,
    user: CurrentUser,
) -> EquipmentItemDetailOut:
    """Change an item, with a reason its holder's player is told."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_EQUIPMENT)
    item = troupe_item(db, user, troupe, item_id)
    try:
        equipment.change(
            db,
            user,
            troupe,
            item,
            fields_in(body),
            body.reason,
            expiry=expiry_in(body.expiry),
            change_expiry="expiry" in body.model_fields_set,
        )
    except EquipmentRefused as error:
        raise refusal(error) from None
    db.commit()
    return Reader(db, user).detail(item, db.get_one(Character, item.character_id))


@router.post("/troupes/{troupe_id}/equipment/{item_id}/restore")
def restore_equipment(
    troupe_id: uuid.UUID, item_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> EquipmentItemDetailOut:
    """Give a discarded item back to the character that discarded it, if that was a
    mistake. Its player is told."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_EQUIPMENT)
    item = troupe_item(db, user, troupe, item_id)
    equipment.restore(db, user, troupe, item)
    db.commit()
    return Reader(db, user).detail(item, db.get_one(Character, item.character_id))


@router.post("/troupes/{troupe_id}/equipment/{item_id}/take-back")
def take_back(
    troupe_id: uuid.UUID,
    item_id: uuid.UUID,
    body: TakeBackEquipmentIn,
    db: DbSession,
    user: CurrentUser,
) -> EquipmentItemDetailOut:
    """Take an item away from its holder, with a reason its player is told."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.MANAGE_EQUIPMENT)
    item = troupe_item(db, user, troupe, item_id)
    equipment.take_back(db, user, troupe, item, body.reason)
    db.commit()
    return Reader(db, user).detail(item, db.get_one(Character, item.character_id))


# --- a character's equipment --------------------------------------------------------------


@router.get("/characters/{character_id}/equipment")
def character_equipment(
    character_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> CharacterEquipmentOut:
    """What the character holds, for whoever sees its sheet; the staff note only for
    its home troupe's staff. On the Play View, so for the person an NPC is assigned to
    as well (#1341), who isn't its staff."""
    character = playable_character(db, user, character_id)
    reader = Reader(db, user)
    home = equipment.home_of(character)
    manages = home is not None and reader.manages(character)
    can_pass = (
        character.status == "active"
        and home is not None
        and reader.troupe(home).archived_at is None
        and (manages or equipment.is_player(user, character))
    )
    return CharacterEquipmentOut(
        items=[reader.item(item, character) for item in equipment.items_of(db, character)],
        home_troupe_id=home,
        home_troupe_name=reader.troupe(home).name if home is not None else None,
        can_give=manages,
        can_pass=can_pass,
        receivers=[
            EquipmentReceiverOut(
                id=r.character.id,
                name=r.character.name,
                kind=r.character.kind,
                player_name=reader.player_name(r.character),
                title=r.title,
            )
            for r in equipment.receivers(db, character, staff=manages)
        ]
        if can_pass
        else [],
    )


def holder_item(
    db: DbSession, user: User, character_id: uuid.UUID, item_id: uuid.UUID
) -> EquipmentItem:
    """The character's item, or 404."""
    character = visible_character(db, user, character_id)
    item = db.get(EquipmentItem, item_id)
    if item is None or item.character_id != character.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such item.")
    return item


@router.post("/characters/{character_id}/equipment/{item_id}/give")
def give_to(
    character_id: uuid.UUID, item_id: uuid.UUID, body: GiveToIn, db: DbSession, user: CurrentUser
) -> EquipmentItemOut:
    """Give the item to another character of the holder's home troupe, at once: by
    the holder's player, to the troupe's PCs and the NPCs holding a title there, or
    by its staff, to any home character. One for a character of another home troupe
    is refused."""
    item = holder_item(db, user, character_id, item_id)
    equipment.give_to(db, user, item, body.to_character_id, body.note)
    db.commit()
    return Reader(db, user).item(item, db.get_one(Character, item.character_id))


@router.post("/characters/{character_id}/equipment/{item_id}/discard")
def discard(
    character_id: uuid.UUID, item_id: uuid.UUID, body: DiscardIn, db: DbSession, user: CurrentUser
) -> EquipmentItemOut:
    """Discard the item, by the holder's player or its home troupe's staff. It is
    kept, with its history, for staff to restore."""
    item = holder_item(db, user, character_id, item_id)
    equipment.discard(db, user, item, body.note)
    db.commit()
    return Reader(db, user).item(item, db.get_one(Character, item.character_id))
