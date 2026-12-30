"""A troupe's named scenes for the Scene view, kept on the server (issue #231).

Every running staff member sees all of the troupe's scenes, opens any of them and
pins or unpins in it, so storytellers can share one for a big fight. A scene's
maker, the lead storyteller and the custodian rename or remove it. Removing a
scene only takes it off the list: its characters and their play are untouched, but
for its Quick NPCs (horatio.quick_npcs), made in it, which are retired with it.
"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Literal

from fastapi import HTTPException, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from horatio import audit, fights, motif_tags, npcs, play_tabs, quick_npcs, troupe_zones
from horatio.api.downtimes import staff_troupe
from horatio.api.motif_tags import MotifTagOut, MotifTagsIn, refused, tags_out
from horatio.api.play import PlayReference, PlayView, read_play, read_reference
from horatio.api.routing import APIRouter
from horatio.auth.deps import CurrentUser, DbSession
from horatio.auth.viewing import read_only
from horatio.models import (
    Character,
    CharacterTrait,
    Scene,
    SceneCharacter,
    SceneFight,
    SceneFightCard,
    StockNpc,
    TraitCategory,
    TraitDefinition,
    Troupe,
    TroupeMembership,
    User,
)
from horatio.permissions import TroupeAction, may, require_troupe_action, troupe_role
from horatio.rules import stock as stock_rules

router = APIRouter(prefix="/troupes/{troupe_id}/scenes", tags=["scenes"])

# Opening a scene counts as using it, but the page refreshes every few seconds
# while it is open; once in this long is enough.
USED_EVERY = timedelta(minutes=5)


class SceneName(BaseModel):
    name: str = Field(min_length=1, max_length=80)

    @field_validator("name")
    @classmethod
    def trimmed(cls, name: str) -> str:
        name = name.strip()
        if not name:
            raise ValueError("A scene needs a name.")
        return name


class NewScene(SceneName):
    # Characters to start with, in order, such as a scene kept on a device before
    # scenes were on the server. Any the troupe cannot run in Play are left out.
    characters: list[uuid.UUID] = Field(default_factory=list[uuid.UUID], max_length=200)


class SceneSummary(BaseModel):
    id: uuid.UUID
    name: str
    created_by_id: uuid.UUID
    created_by_name: str
    created_at: datetime
    last_used_at: datetime
    # How many characters are pinned.
    count: int
    # The one asking made it.
    mine: bool
    # The one asking may rename or remove it.
    can_change: bool


class StockPin(BaseModel):
    """A Stock NPC in the scene, whose card is the Stock one (issue #215): its
    trackers come from its Play View, as anyone's do."""

    character_id: uuid.UUID
    name: str
    rating: int
    # How many it stands for (issue #1056): a group's card has a row a member.
    count: int = 1
    # A Quick NPC, made for a scene and left out of the troupe's lists (#1299).
    quick: bool = False


class QuickNpcIn(BaseModel):
    """A Stock NPC to make in the scene and pin there at once (#1299): one of the
    book's kinds, as a custom kind needs setting up on the troupe's NPCs."""

    name: str = Field(min_length=1, max_length=200)
    npc_kind: str = "mortal"
    rating: int = Field(default=1, ge=1, le=20)
    # More than 1 makes a group, played on one card (issue #1056).
    count: int = Field(default=1, ge=1, le=stock_rules.GROUP_MAX)

    @field_validator("name")
    @classmethod
    def trimmed(cls, name: str) -> str:
        name = name.strip()
        if not name:
            raise ValueError("A Quick NPC needs a name.")
        return name


class FightCardOut(BaseModel):
    """A character's part in the round now (horatio.fights)."""

    character_id: uuid.UUID
    # It has actions in the round now.
    acts: bool
    acted: bool
    # Gave up both actions this round, for +5 initiative the next round it acts in.
    holding: bool
    # +5 initiative from a hold, for the next round it acts in: this one, if `acts`.
    bonus: bool
    # The Celerity rounds it acts in: staff's count, or else its sheet's.
    celerity_rounds: int
    sheet_celerity_rounds: int
    set_by_staff: bool
    # Attacks at it this round, by kind, against the most the book allows (`limits`).
    physical: int
    mental: int
    social: int


class FightOut(BaseModel):
    """A fight under way in the scene (issue #1369): its turn and round, 0 for the
    everyman round and 1 to 3 for the Celerity rounds, and a card a pinned character."""

    # The fight's own id: one ended and another started is a new fight.
    id: uuid.UUID
    turn: int
    round: int
    round_name: str
    # The turn's last round: the last Celerity round anyone in the fight acts in.
    last_round: int
    # Who started it, with a surprise action before the initiative order.
    started_by_id: uuid.UUID | None
    cards: list[FightCardOut]
    limits: dict[fights.Attack, int] = fights.LIMITS


class SceneOut(SceneSummary):
    # The pinned characters, in order.
    characters: list[uuid.UUID]
    # Those of them that are Stock NPCs.
    stock: list[StockPin]
    # The troupe's themes and moods staff tagged it with (horatio.motif_tags).
    tags: list[MotifTagOut] = []
    # The fight under way in it, if one is.
    fight: FightOut | None = None


class FightStart(BaseModel):
    # The character whose action started it, and takes a surprise action; none if
    # staff don't say.
    started_by: uuid.UUID | None = None


class FightNext(BaseModel):
    """Move the fight on from the turn and round the one asking sees: to the next round,
    or to the next turn's everyman round."""

    turn: int
    round: int
    to: Literal["round", "turn"] = "round"


class KeptTap(BaseModel):
    """What a tap on a fight's card was made in, for one the device kept while its page
    was reloaded (issue #1597) and sends again: it counts in that round or not at all."""

    fight_id: uuid.UUID
    turn: int
    round: int
    # For an attack sent once already with no answer seen: the count it was made at. If
    # the counter has moved from it, the tap was counted then, and isn't again.
    was: int | None = None


class FightCardIn(BaseModel):
    """A change to one card: any of these given. `celerity_rounds` given as null goes
    back to the sheet's. `attacked` counts one more attack of that kind, or one fewer
    with `by` -1. `kept` is for a tap sent again after a reload."""

    acted: bool | None = None
    holding: bool | None = None
    celerity_rounds: int | None = Field(default=None, ge=0, le=fights.LAST_ROUND)
    attacked: fights.Attack | None = None
    by: Literal[1, -1] = 1
    kept: KeptTap | None = None


class Cleared(BaseModel):
    removed: int


class KeptCard(BaseModel):
    """One character in the troupe's scenes, with what its card shows."""

    character_id: uuid.UUID
    play: PlayView
    # The Sheet and Pools reference a sheeted card's pools come from; None for a
    # Stock NPC, whose stat block is in its Play View.
    reference: PlayReference | None


class KeptScenes(BaseModel):
    """Every scene of the troupe, with each card's Play View, for a phone to keep for
    a game with no signal (issue #503): one request on weak signal, not one a card."""

    scenes: list[SceneOut]
    cards: list[KeptCard]


def may_change(db: Session, user: User, troupe: Troupe, scene: Scene) -> bool:
    return scene.created_by_id == user.id or may(
        user, troupe_role(db, user, troupe), TroupeAction.CHANGE_ANY_SCENE, troupe
    )


def troupe_scene(db: Session, troupe: Troupe, scene_id: uuid.UUID) -> Scene:
    scene = db.get(Scene, scene_id)
    if scene is None or scene.troupe_id != troupe.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such scene.")
    return scene


def changeable_scene(db: Session, user: User, troupe: Troupe, scene_id: uuid.UUID) -> Scene:
    scene = troupe_scene(db, troupe, scene_id)
    if not may_change(db, user, troupe, scene):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Only its maker or the lead storyteller can change a scene."
        )
    return scene


def pinned(db: Session, scene_id: uuid.UUID) -> list[uuid.UUID]:
    return list(
        db.scalars(
            select(SceneCharacter.character_id)
            .where(SceneCharacter.scene_id == scene_id)
            .order_by(SceneCharacter.position, SceneCharacter.created_at, SceneCharacter.id)
        )
    )


def pin_at_end(db: Session, scene_id: uuid.UUID, character_id: uuid.UUID) -> None:
    """Put a character after the others in the scene, unless it is there already.
    Holds the scene's row until the commit, so two pins at once take the next places
    one after the other (issue #407): each reading the last place before the other
    was saved, both took the same one, and the scene's order came out either way."""
    db.execute(select(Scene.id).where(Scene.id == scene_id).with_for_update())
    last = db.scalar(
        select(func.max(SceneCharacter.position)).where(SceneCharacter.scene_id == scene_id)
    )
    # Two storytellers pinning the same character at once pin it once.
    db.execute(
        insert(SceneCharacter)
        .values(
            scene_id=scene_id,
            character_id=character_id,
            position=0 if last is None else last + 1,
        )
        .on_conflict_do_nothing(index_elements=["scene_id", "character_id"])
    )


def members(db: Session, troupe_id: uuid.UUID, character_ids: list[uuid.UUID]) -> list[Character]:
    """Those of the characters in the troupe now: its NPCs and the PCs whose home or
    visiting troupe it is, as on its roster."""
    return list(
        db.scalars(
            select(Character)
            .join(TroupeMembership, TroupeMembership.character_id == Character.id)
            .where(
                TroupeMembership.troupe_id == troupe_id,
                TroupeMembership.left_at.is_(None),
                TroupeMembership.character_id.in_(character_ids),
            )
        )
    )


def runnable(db: Session, troupe_id: uuid.UUID, character_ids: list[uuid.UUID]) -> set[uuid.UUID]:
    """Those of the characters the troupe can run in Play: its members, but no PC whose
    troupe doesn't use the Play View for players, which has none (horatio.play_tabs).
    NPCs always."""
    found = members(db, troupe_id, character_ids)
    without = play_tabs.without_play_view(db, found)
    return {c.id for c in found if c.id not in without}


def summaries(db: Session, user: User, troupe: Troupe, scenes: list[Scene]) -> list[SceneSummary]:
    ids = [s.id for s in scenes]
    counts: dict[uuid.UUID, int] = {
        scene_id: count
        for scene_id, count in db.execute(
            select(SceneCharacter.scene_id, func.count())
            .where(SceneCharacter.scene_id.in_(ids))
            .group_by(SceneCharacter.scene_id)
        )
    }
    makers: dict[uuid.UUID, str] = {
        user_id: name
        for user_id, name in db.execute(
            select(User.id, User.display_name).where(User.id.in_({s.created_by_id for s in scenes}))
        )
    }
    lead = may(user, troupe_role(db, user, troupe), TroupeAction.CHANGE_ANY_SCENE, troupe)
    return [
        SceneSummary(
            id=s.id,
            name=s.name,
            created_by_id=s.created_by_id,
            created_by_name=makers.get(s.created_by_id, "Someone"),
            created_at=s.created_at,
            last_used_at=s.last_used_at,
            count=counts.get(s.id, 0),
            mine=s.created_by_id == user.id,
            can_change=lead or s.created_by_id == user.id,
        )
        for s in scenes
    ]


def sheet_celerity(db: Session, character_ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    """The Celerity rounds each character's sheet gives (horatio.fights); a Stock NPC,
    with no sheet, none."""
    rows: dict[uuid.UUID, list[tuple[str, str, int | None]]] = {}
    for character_id, category, name, rating in db.execute(
        select(
            CharacterTrait.character_id,
            TraitCategory.key,
            TraitDefinition.name,
            CharacterTrait.rating,
        )
        .join(TraitDefinition, CharacterTrait.trait_definition_id == TraitDefinition.id)
        .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
        .where(
            CharacterTrait.character_id.in_(character_ids),
            TraitDefinition.name.in_(["Celerity", fights.QUICKNESS]),
        )
    ):
        rows.setdefault(character_id, []).append((category, name, rating))
    return {c: fights.sheet_celerity_rounds(rows.get(c, [])) for c in character_ids}


def scene_fight(db: Session, scene_id: uuid.UUID, *, lock: bool = False) -> SceneFight | None:
    query = select(SceneFight).where(SceneFight.scene_id == scene_id)
    return db.scalar(query.with_for_update() if lock else query)


def fight_cards(
    db: Session, fight: SceneFight, characters: list[uuid.UUID]
) -> dict[uuid.UUID, tuple[SceneFightCard | None, fights.Card]]:
    """Each pinned character's card row, if it has one, and its part in the round."""
    rows = {
        c.character_id: c
        for c in db.scalars(select(SceneFightCard).where(SceneFightCard.fight_id == fight.id))
    }
    sheet = sheet_celerity(db, characters)
    out: dict[uuid.UUID, tuple[SceneFightCard | None, fights.Card]] = {}
    for character_id in characters:
        row = rows.get(character_id)
        rounds = sheet[character_id]
        if row is None:
            out[character_id] = (None, fights.Card(rounds=rounds))
            continue
        if row.celerity_rounds is not None:
            rounds = row.celerity_rounds
        out[character_id] = (
            row,
            fights.Card(
                rounds=rounds,
                acted=row.acted,
                holding=row.holding,
                bonus=row.bonus,
                physical=row.physical,
                mental=row.mental,
                social=row.social,
            ),
        )
    return out


def fight_out(db: Session, fight: SceneFight, characters: list[uuid.UUID]) -> FightOut:
    cards = fight_cards(db, fight, characters)
    sheet = sheet_celerity(db, characters)
    return FightOut(
        id=fight.id,
        turn=fight.turn,
        round=fight.round,
        round_name=fights.round_name(fight.round),
        last_round=fights.last_round([card.rounds for _, card in cards.values()]),
        started_by_id=fight.started_by_id,
        cards=[
            FightCardOut(
                character_id=character_id,
                acts=fights.acts_in(fight.round, card.rounds),
                acted=card.acted,
                holding=card.holding,
                bonus=card.bonus,
                celerity_rounds=card.rounds,
                sheet_celerity_rounds=sheet[character_id],
                set_by_staff=row is not None and row.celerity_rounds is not None,
                physical=card.physical,
                mental=card.mental,
                social=card.social,
            )
            for character_id, (row, card) in cards.items()
        ],
    )


def scene_out(db: Session, user: User, troupe: Troupe, scene: Scene) -> SceneOut:
    (summary,) = summaries(db, user, troupe, [scene])
    characters = pinned(db, scene.id)
    fight = scene_fight(db, scene.id)
    stock = [
        StockPin(character_id=character_id, name=name, rating=rating, count=count, quick=quick)
        for character_id, name, rating, count, quick in db.execute(
            select(
                Character.id, Character.name, StockNpc.rating, StockNpc.count, Character.quick_npc
            )
            .join(StockNpc, StockNpc.character_id == Character.id)
            .where(Character.id.in_(characters), Character.npc_form == "stock")
        )
    ]
    return SceneOut(
        **summary.model_dump(),
        characters=characters,
        stock=stock,
        tags=tags_out(motif_tags.of_scene(db, scene.id)),
        fight=fight_out(db, fight, characters) if fight else None,
    )


def used(scene: Scene) -> None:
    scene.last_used_at = datetime.now(UTC)


@router.get("")
def list_scenes(
    troupe_id: uuid.UUID, db: DbSession, user: CurrentUser, mine: bool = False
) -> list[SceneSummary]:
    """The troupe's scenes, the most lately used first; with `mine`, only those the
    one asking made."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.RUN_SCENES)
    query = select(Scene).where(Scene.troupe_id == troupe.id)
    if mine:
        query = query.where(Scene.created_by_id == user.id)
    scenes = list(db.scalars(query.order_by(Scene.last_used_at.desc(), Scene.id.desc())))
    return summaries(db, user, troupe, scenes)


@router.post("", status_code=status.HTTP_201_CREATED)
def create_scene(
    troupe_id: uuid.UUID, body: NewScene, db: DbSession, user: CurrentUser
) -> SceneOut:
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.RUN_SCENES)
    scene = Scene(troupe_id=troupe.id, name=body.name, created_by_id=user.id)
    db.add(scene)
    db.flush()
    allowed = runnable(db, troupe.id, body.characters)
    wanted = [c for c in dict.fromkeys(body.characters) if c in allowed]
    for position, character_id in enumerate(wanted):
        db.add(SceneCharacter(scene_id=scene.id, character_id=character_id, position=position))
    audit.record(db, user, "scene.created", troupe_id=troupe.id, scene_id=scene.id, name=scene.name)
    db.commit()
    return scene_out(db, user, troupe, scene)


@router.delete("")
def clear_scenes(
    troupe_id: uuid.UUID, unused_since: datetime, db: DbSession, user: CurrentUser
) -> Cleared:
    """Remove every scene in the troupe not used since `unused_since`."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.CHANGE_ANY_SCENE)
    if unused_since.tzinfo is None:
        unused_since = unused_since.replace(tzinfo=UTC)
    old = list(
        db.scalars(
            select(Scene).where(Scene.troupe_id == troupe.id, Scene.last_used_at < unused_since)
        )
    )
    quick_npcs.scenes_removing(db, user, old)
    removed = db.execute(
        delete(Scene).where(Scene.id.in_([s.id for s in old])).returning(Scene.id)
    ).all()
    if removed:
        audit.record(
            db,
            user,
            "scene.cleared",
            troupe_id=troupe.id,
            count=len(removed),
            since=troupe_zones.rule_day(troupe, unused_since).isoformat(),
        )
    db.commit()
    return Cleared(removed=len(removed))


@router.get("/kept")
def kept_scenes(troupe_id: uuid.UUID, db: DbSession, user: CurrentUser) -> KeptScenes:
    """The troupe's scenes and their cards, sheeted NPCs, Stock NPCs and PCs alike,
    for its running staff to keep on a phone. Opening them this way doesn't count
    as using them."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.RUN_SCENES)
    found = list(
        db.scalars(
            select(Scene)
            .where(Scene.troupe_id == troupe.id)
            .order_by(Scene.last_used_at.desc(), Scene.id.desc())
        )
    )
    scenes = [scene_out(db, user, troupe, s) for s in found]
    stock = {p.character_id for s in scenes for p in s.stock}
    cards: list[KeptCard] = []
    for character_id in dict.fromkeys(c for s in scenes for c in s.characters):
        try:
            play = read_play(character_id, db, user)
            reference = None if character_id in stock else read_reference(character_id, db, user)
        except HTTPException:
            continue  # gone from the troupe since it was pinned: its card says so online
        cards.append(KeptCard(character_id=character_id, play=play, reference=reference))
    return KeptScenes(scenes=scenes, cards=cards)


@router.get("/{scene_id}")
def read_scene(
    troupe_id: uuid.UUID, scene_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> SceneOut:
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.RUN_SCENES)
    scene = troupe_scene(db, troupe, scene_id)
    # Not while the custodian views as someone: that changes nothing (horatio.auth.viewing).
    if datetime.now(UTC) - scene.last_used_at > USED_EVERY and not read_only(db):
        used(scene)
        db.commit()
    return scene_out(db, user, troupe, scene)


@router.patch("/{scene_id}")
def rename_scene(
    troupe_id: uuid.UUID, scene_id: uuid.UUID, body: SceneName, db: DbSession, user: CurrentUser
) -> SceneOut:
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.RUN_SCENES)
    scene = changeable_scene(db, user, troupe, scene_id)
    if body.name != scene.name:
        audit.record(
            db,
            user,
            "scene.renamed",
            troupe_id=troupe.id,
            scene_id=scene.id,
            old=scene.name,
            name=body.name,
        )
        scene.name = body.name
        used(scene)
        db.commit()
    return scene_out(db, user, troupe, scene)


@router.delete("/{scene_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_scene(
    troupe_id: uuid.UUID, scene_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> Response:
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.RUN_SCENES)
    scene = changeable_scene(db, user, troupe, scene_id)
    audit.record(db, user, "scene.removed", troupe_id=troupe.id, scene_id=scene.id, name=scene.name)
    quick_npcs.scenes_removing(db, user, [scene])
    db.delete(scene)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put("/{scene_id}/tags")
def tag_scene(
    troupe_id: uuid.UUID, scene_id: uuid.UUID, body: MotifTagsIn, db: DbSession, user: CurrentUser
) -> SceneOut:
    """Tag the scene with these of the troupe's themes and moods, and no others."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.RUN_SCENES)
    scene = troupe_scene(db, troupe, scene_id)
    try:
        tags = motif_tags.retag(db, troupe.id, "scene", scene.id, body.ids)
    except motif_tags.TagError as error:
        raise refused(error) from None
    if tags is not None:
        audit.record(
            db,
            user,
            "scene.tagged",
            troupe_id=troupe.id,
            scene_id=scene.id,
            name=scene.name,
            tags=", ".join(m.name for m in tags) or "no themes or moods",
        )
        used(scene)
        db.commit()
    return scene_out(db, user, troupe, scene)


@router.put("/{scene_id}/characters/{character_id}")
def pin(
    troupe_id: uuid.UUID,
    scene_id: uuid.UUID,
    character_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
) -> SceneOut:
    """Pin a character at the end of the scene; nothing changes if it is there."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.RUN_SCENES)
    scene = troupe_scene(db, troupe, scene_id)
    if character_id not in runnable(db, troupe.id, [character_id]):
        if members(db, troupe.id, [character_id]):
            raise HTTPException(status.HTTP_409_CONFLICT, play_tabs.NO_PLAY_VIEW)
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such character in this troupe.")
    pin_at_end(db, scene.id, character_id)
    used(scene)
    db.commit()
    return scene_out(db, user, troupe, scene)


@router.post("/{scene_id}/quick-npcs", status_code=status.HTTP_201_CREATED)
def make_quick_npc(
    troupe_id: uuid.UUID, scene_id: uuid.UUID, body: QuickNpcIn, db: DbSession, user: CurrentUser
) -> SceneOut:
    """Make a Quick NPC, a Stock NPC for this scene, and pin it at the end of it, in one
    go (horatio.quick_npcs). Only staff who may manage the troupe's NPCs."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.RUN_SCENES)
    require_troupe_action(db, user, troupe, TroupeAction.MANAGE_NPCS)
    scene = troupe_scene(db, troupe, scene_id)
    kind = npcs.resolve_kind(body.npc_kind, None)
    npc = npcs.create_npc(
        db, user, troupe, npcs.splat_for(kind.key), body.name, False, kind.key, "stock"
    )
    npcs.set_stock(db, user, npc, kind.key, None, body.rating, [], "", body.count)
    quick_npcs.mark(npc, scene)
    audit.record(
        db,
        user,
        "npc.quick_made",
        troupe_id=troupe.id,
        character_id=npc.id,
        scene_id=scene.id,
        scene=scene.name,
    )
    pin_at_end(db, scene.id, npc.id)
    used(scene)
    db.commit()
    return scene_out(db, user, troupe, scene)


@router.delete("/{scene_id}/characters/{character_id}")
def unpin(
    troupe_id: uuid.UUID,
    scene_id: uuid.UUID,
    character_id: uuid.UUID,
    db: DbSession,
    user: CurrentUser,
) -> SceneOut:
    """Take a character off the scene. It stays in the troupe, as it was."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.RUN_SCENES)
    scene = troupe_scene(db, troupe, scene_id)
    db.execute(
        delete(SceneCharacter).where(
            SceneCharacter.scene_id == scene.id, SceneCharacter.character_id == character_id
        )
    )
    db.execute(
        delete(SceneFightCard).where(
            SceneFightCard.character_id == character_id,
            SceneFightCard.fight_id.in_(
                select(SceneFight.id).where(SceneFight.scene_id == scene.id)
            ),
        )
    )
    if (fight := scene_fight(db, scene.id)) and fight.started_by_id == character_id:
        fight.started_by_id = None
    used(scene)
    db.commit()
    return scene_out(db, user, troupe, scene)


def running_fight(db: Session, scene: Scene) -> SceneFight:
    """The scene's fight, held until the commit so two changes at once go one after the
    other."""
    fight = scene_fight(db, scene.id, lock=True)
    if fight is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "No fight is under way in this scene.")
    return fight


@router.post("/{scene_id}/fight", status_code=status.HTTP_201_CREATED)
def start_fight(
    troupe_id: uuid.UUID, scene_id: uuid.UUID, body: FightStart, db: DbSession, user: CurrentUser
) -> SceneOut:
    """Start a fight in the scene: turn 1, the everyman round, nobody acted yet."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.RUN_SCENES)
    scene = troupe_scene(db, troupe, scene_id)
    db.execute(select(Scene.id).where(Scene.id == scene.id).with_for_update())
    if scene_fight(db, scene.id) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "A fight is already under way here.")
    if body.started_by is not None and body.started_by not in pinned(db, scene.id):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "They aren't in the scene.")
    db.add(SceneFight(scene_id=scene.id, started_by_id=body.started_by))
    used(scene)
    db.commit()
    return scene_out(db, user, troupe, scene)


@router.delete("/{scene_id}/fight")
def end_fight(
    troupe_id: uuid.UUID, scene_id: uuid.UUID, db: DbSession, user: CurrentUser
) -> SceneOut:
    """End the fight: its turns, rounds and every card's part in them are gone. Nothing
    on the characters changes."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.RUN_SCENES)
    scene = troupe_scene(db, troupe, scene_id)
    db.execute(delete(SceneFight).where(SceneFight.scene_id == scene.id))
    db.commit()
    return scene_out(db, user, troupe, scene)


@router.post("/{scene_id}/fight/next")
def next_fight_round(
    troupe_id: uuid.UUID, scene_id: uuid.UUID, body: FightNext, db: DbSession, user: CurrentUser
) -> SceneOut:
    """Move the fight to the next round, or the next turn: who acted and the attacks
    start again, and a hold gives its +5 (horatio.fights). Refused if someone else
    moved it on first, so two storytellers pressing at once move it once."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.RUN_SCENES)
    scene = troupe_scene(db, troupe, scene_id)
    fight = running_fight(db, scene)
    if (fight.turn, fight.round) != (body.turn, body.round):
        raise HTTPException(status.HTTP_409_CONFLICT, "Someone has moved the fight on already.")
    characters = pinned(db, scene.id)
    cards = fight_cards(db, fight, characters)
    for character_id, (row, card) in cards.items():
        left = fights.leave_round(card, fight.round)
        if row is None:
            if left.bonus:
                db.add(SceneFightCard(fight_id=fight.id, character_id=character_id, bonus=True))
            continue
        row.acted, row.holding, row.bonus = False, False, left.bonus
        row.physical = row.mental = row.social = 0
    fight.turn, fight.round = fights.next_round(
        fight.turn, fight.round, [card.rounds for _, card in cards.values()], body.to
    )
    db.commit()
    return scene_out(db, user, troupe, scene)


@router.patch("/{scene_id}/fight/cards/{character_id}")
def change_fight_card(
    troupe_id: uuid.UUID,
    scene_id: uuid.UUID,
    character_id: uuid.UUID,
    body: FightCardIn,
    db: DbSession,
    user: CurrentUser,
) -> SceneOut:
    """Tick a card Acted or Holds (one takes back the other), count an attack at it, or
    set its Celerity rounds. A tap kept over a reload is refused if the fight has moved
    on from the round it was made in, and an attack already counted isn't counted again."""
    troupe = staff_troupe(db, user, troupe_id, TroupeAction.RUN_SCENES)
    scene = troupe_scene(db, troupe, scene_id)
    fight = running_fight(db, scene)
    kept = body.kept
    # Celerity rounds are set for the fight; everything else is of its round.
    lasting = "celerity_rounds" in body.model_fields_set
    if kept is not None and (
        kept.fight_id != fight.id
        or (not lasting and (kept.turn, kept.round) != (fight.turn, fight.round))
    ):
        raise HTTPException(status.HTTP_409_CONFLICT, "The fight has moved on since that tap.")
    if character_id not in pinned(db, scene.id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "They aren't in the scene.")
    row = db.scalar(
        select(SceneFightCard).where(
            SceneFightCard.fight_id == fight.id, SceneFightCard.character_id == character_id
        )
    )
    if row is None:
        row = SceneFightCard(
            fight_id=fight.id,
            character_id=character_id,
            acted=False,
            holding=False,
            bonus=False,
            physical=0,
            mental=0,
            social=0,
        )
        db.add(row)
    if body.acted is not None:
        row.acted = body.acted
        if body.acted:
            row.holding = False
    if body.holding is not None:
        row.holding = body.holding
        if body.holding:
            row.acted = False
    if "celerity_rounds" in body.model_fields_set:
        row.celerity_rounds = body.celerity_rounds
    if body.attacked is not None:
        count = getattr(row, body.attacked)
        if kept is None or kept.was is None or kept.was == count:
            setattr(row, body.attacked, max(count + body.by, 0))
    db.commit()
    return scene_out(db, user, troupe, scene)
