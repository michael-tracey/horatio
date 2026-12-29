"""What an NPC made from a player character takes with it (#1712), as staff tick when
they make it (horatio.npc_copies): its titles, status, equipment, boons and blood bonds.
What is ticked moves to the NPC; what isn't stays with the retired character.

Only what is the home troupe's moves: its titles there, its standing boons in that
ledger and its bonds that troupe keeps, for the NPC is in no other troupe. Boons and
bonds are left alone while the troupe tracks neither.

**Nothing here tells a player.** What moved is in the copy's own log entries, which
staff alone read, and never in the original's log as its player sees it. A boon's log
says it in a line only staff see. What a player could work out for themselves, such as
equipment gone from the sheet, the dialog tells staff before they tick it.

**Names.** The other side of a boon or a bond, the Harpy, and everyone on the Who's Who
sees the name of who holds it. So an NPC that takes titles, boons or bonds is named as
the original is, without "[NPC]" (`shows`): the other side sees what it saw before.

**Titles** pass over before retiring gives them up: the original's holding ends as
retired, and the NPC's begins as given, so title history reads as it happened.

**Bonds** pass before Final Death is felt (horatio.bonds.final_death), so one that moved
neither fades nor ends: its regnant, or its thrall, is still in play. One already fading
since its regnant died is felt again.
"""

from dataclasses import dataclass

from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

from horatio import bonds, boons, equipment, titles
from horatio.models import (
    BloodBond,
    Boon,
    Boonbreaker,
    Character,
    CharacterTitle,
    EquipmentItem,
    HeldStatus,
    StatusBanMark,
    StatusSuppression,
    Troupe,
    User,
)


@dataclass(frozen=True)
class Ticked:
    """The boxes staff ticked, all off to start."""

    titles: bool = False
    status: bool = False
    equipment: bool = False
    boons: bool = False
    bonds: bool = False

    @property
    def shows(self) -> bool:
        """Players other than its own see the name of who holds one of these."""
        return self.titles or self.boons or self.bonds


@dataclass(frozen=True)
class Held:
    """What the character has that an NPC of it could take."""

    # The titles it holds in the troupe, and the active one.
    titles: list[str]
    active: str | None
    status: list[HeldStatus]
    equipment: list[EquipmentItem]
    boons: list[Boon]
    bonds: list[BloodBond]


def held(db: Session, character: Character, troupe: Troupe) -> Held:
    rows = list(
        db.scalars(
            select(CharacterTitle).where(
                CharacterTitle.troupe_id == troupe.id, CharacterTitle.character_id == character.id
            )
        )
    )
    order = titles.court_order(db, troupe.id)
    return Held(
        titles=sorted((r.name for r in rows), key=lambda n: titles.court_key(order, n)),
        active=next((r.name for r in rows if r.active), None),
        status=list(
            db.scalars(
                select(HeldStatus)
                .where(HeldStatus.character_id == character.id)
                .order_by(HeldStatus.id)
            )
        ),
        equipment=list(
            db.scalars(
                select(EquipmentItem)
                .where(EquipmentItem.character_id == character.id, EquipmentItem.status == "held")
                .order_by(EquipmentItem.id)
            )
        ),
        boons=list(
            db.scalars(
                select(Boon)
                .where(
                    Boon.troupe_id == troupe.id,
                    Boon.state == "registered",
                    or_(Boon.debtor_id == character.id, Boon.creditor_id == character.id),
                )
                .order_by(Boon.id)
            )
        )
        if boons.tracked(troupe)
        else [],
        bonds=bonds.tracked_bonds(
            db,
            BloodBond.troupe_id == troupe.id,
            BloodBond.status.in_(bonds.OPEN),
            or_(BloodBond.thrall_id == character.id, BloodBond.regnant_id == character.id),
        ),
    )


def carry(
    db: Session, staff: User, character: Character, npc: Character, troupe: Troupe, ticked: Ticked
) -> str:
    """Move what is ticked from `character` to `npc`, and say what moved, for staff's
    log. Titles are only named here: `give_titles` gives them, once the character has
    given them up."""
    found = held(db, character, troupe)
    said: list[str] = []
    if ticked.titles and found.titles:
        said.append(f"titles ({titles.and_list(found.titles)})")
    if ticked.status and found.status:
        said.append(f"status ({len(found.status)})")
    if ticked.equipment and found.equipment:
        said.append(f"equipment ({len(found.equipment)})")
    if ticked.boons and found.boons:
        said.append(f"boons ({len(found.boons)})")
    if ticked.bonds and found.bonds:
        said.append(f"blood bonds ({len(found.bonds)})")
    carry_status_and_boons(db, staff, character, npc, troupe, found, ticked)
    if ticked.equipment:
        for item in found.equipment:
            item.character_id = npc.id
            equipment.record(db, item, "passed", staff, troupe, before=character, after=npc)
    if ticked.bonds:
        bonds.pass_to(db, character, npc, found.bonds)
    db.flush()
    return ", ".join(said)


def carry_status_and_boons(
    db: Session,
    staff: User,
    character: Character,
    npc: Character,
    troupe: Troupe,
    found: Held,
    ticked: Ticked,
) -> None:
    """Its status, and its standing boons. A Boonbreaker's mark goes with the boons, and
    the Disgraced it gave goes only with the mark."""
    mark = db.scalar(
        select(Boonbreaker).where(
            Boonbreaker.troupe_id == troupe.id,
            Boonbreaker.character_id == character.id,
            Boonbreaker.lifted_at.is_(None),
        )
    )
    marked = mark.held_status_id if mark is not None else None
    mark_goes = ticked.boons and (ticked.status or marked is None)
    if mark is not None and mark_goes:
        mark.character_id = npc.id
    if ticked.status:
        for row in found.status:
            if row.id != marked or mark_goes:
                row.character_id = npc.id
        for model in (StatusSuppression, StatusBanMark):
            db.execute(
                update(model).where(model.character_id == character.id).values(character_id=npc.id)
            )
    if ticked.boons:
        for boon in found.boons:
            side = "debtor" if boon.debtor_id == character.id else "creditor"
            boons.place(boon, side, boons.Party(npc, ""))
            # An edit's line, which the Harpy never reads (horatio.boon_harpy.in_sight).
            boons.event(
                db,
                staff,
                boon,
                "edited",
                "Went to the NPC made of the character.",
                {side: (character.name, f"{npc.name} (NPC)")},
            )


def give_titles(
    db: Session, staff: User, troupe: Troupe, npc: Character, names: list[str], active: str | None
) -> None:
    """The NPC holds the titles its original held in the troupe, now given up."""
    titles.pass_to(db, staff, troupe, npc, names, active)
