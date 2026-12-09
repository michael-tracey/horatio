"""Content warnings on a scheduled game (issue #1380).

The book asks storytellers to warn players before a game if a plot may upset them,
and to let anyone step out at any time (MET: VTM Vol. II Issue 1, pp. 148, 150).
Running staff put the warnings on the game in the words players' lines and veils use
(horatio.lines_veils): staff are offered those words, and can write their own.

Players read them on the game and at check-in, with who to tell when they step out
of a scene. Staff see, on the game's night, whose lines or veils they touch among
those checked in, only where they may read that player's lines and veils anyway
(horatio.permissions.can_see_lines_veils): this never widens who sees them.

Before the game, a player whose line or veil a new warning touches is told in the
bell, privately: the notice names neither. Once the game is on, a warning added is
told to everyone checked in.
"""

import re
import uuid
from dataclasses import dataclass, field

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from horatio import audit, checkin, lines_veils, notifications, permissions
from horatio.models import Character, GameAttendance, ScheduledGame, Troupe, User

# As many as a player keeps of their lines, and as long.
MAX_ITEMS = lines_veils.MAX_ITEMS
MAX_LENGTH = lines_veils.MAX_LENGTH


def clean(items: list[str]) -> list[str]:
    """`items` trimmed, without blanks or the same one twice (in any case)."""
    kept: list[str] = []
    for item in items:
        item = " ".join(item.split())
        if not item or item.lower() in (k.lower() for k in kept):
            continue
        if len(item) > MAX_LENGTH:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"Keep each content warning to {MAX_LENGTH} characters.",
            )
        kept.append(item)
    if len(kept) > MAX_ITEMS:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, f"Give at most {MAX_ITEMS} content warnings."
        )
    return kept


def words(text: str) -> list[str]:
    """`text`'s words, in small letters, a plural's s taken off: "Big spiders!" is
    ["big", "spider"]."""
    found = re.findall(r"[a-z0-9]+", text.lower())
    return [w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w for w in found]


def touches(warning: str, item: str) -> bool:
    """Whether a warning touches a line or veil: the same words, or the one's words
    run on in the other ("spiders" touches "giant spiders", and "harm to children"
    touches "children")."""
    a, b = words(warning), words(item)
    if not a or not b:
        return False
    short, long = (a, b) if len(a) <= len(b) else (b, a)
    return any(long[i : i + len(short)] == short for i in range(len(long) - len(short) + 1))


def touched_by(warnings: list[str], items: list[str]) -> list[str]:
    """Those of `items` any of `warnings` touches, in their order."""
    return [item for item in items if any(touches(w, item) for w in warnings)]


@dataclass
class Touched:
    """Someone checked in whose lines or veils tonight's warnings touch."""

    player: User
    characters: list[str] = field(default_factory=list[str])
    lines: list[str] = field(default_factory=list[str])
    veils: list[str] = field(default_factory=list[str])


def here(db: Session, game: ScheduledGame) -> list[tuple[Character, User]]:
    """The characters checked in to the game, with their players."""
    rows = db.execute(
        select(Character, User)
        .join(GameAttendance, GameAttendance.character_id == Character.id)
        .join(User, Character.player_id == User.id)
        .where(GameAttendance.game_id == game.id, checkin.ATTENDED)
        .order_by(Character.name)
    )
    return [(character, player) for character, player in rows]


def touched(db: Session, viewer: User, game: ScheduledGame) -> list[Touched]:
    """Whose lines or veils the game's warnings touch among those checked in, by
    player, for `viewer`: only players whose lines and veils they may read."""
    if not game.content_warnings:
        return []
    by_player: dict[uuid.UUID, Touched] = {}
    for character, player in here(db, game):
        found = by_player.get(player.id)
        if found is None:
            if not permissions.can_see_lines_veils(db, viewer, player):
                continue
            found = by_player[player.id] = Touched(
                player=player,
                lines=touched_by(game.content_warnings, player.lines),
                veils=touched_by(game.content_warnings, player.veils),
            )
        found.characters.append(character.name)
    return sorted(
        (t for t in by_player.values() if t.lines or t.veils),
        key=lambda t: t.player.display_name.lower(),
    )


def suggestions(db: Session, troupe: Troupe) -> list[str]:
    """The words the troupe's players' lines and veils use, each once, most given
    first, for staff to warn of. Whose they are isn't said."""
    found = lines_veils.troupe_list(db, troupe)
    kept: dict[str, str] = {}
    for g in sorted(found.lines + found.veils, key=lambda g: (-g.count, g.text.lower())):
        kept.setdefault(g.text.lower(), g.text)
    return list(kept.values())


def tell(db: Session, troupe: Troupe) -> str:
    """Who to tell on stepping out of a scene: the lead storyteller, by name."""
    lead = db.get(User, troupe.lead_user_id)
    return lead.display_name if lead else ""


def on_now(game: ScheduledGame) -> bool:
    """The game has started and not ended, or staff have opened its check-in."""
    at = checkin.now()
    return game.starts_at <= at < game.ends_at or checkin.is_open(game, at)


def set_warnings(
    db: Session, actor: User, troupe: Troupe, game: ScheduledGame, items: list[str]
) -> None:
    """The game's content warnings, now `items`. Those new to it are told: before the
    game, to each of the troupe's players whose line or veil one touches; once it is
    on, to everyone checked in. A game that has ended tells no one."""
    kept = clean(items)
    before = list(game.content_warnings)
    if kept == before:
        return
    known = {b.lower() for b in before}
    added = [w for w in kept if w.lower() not in known]
    game.content_warnings = kept
    db.flush()
    audit.record(
        db,
        actor,
        "troupe.game_warnings",
        troupe_id=troupe.id,
        warnings=", ".join(kept) or "none",
        starts_at=game.starts_at.isoformat(),
    )
    if not added or game.ends_at <= checkin.now():
        return
    link = f"/troupes/{troupe.id}"
    if on_now(game):
        players = list(dict.fromkeys(p.id for _, p in here(db, game)))
        whom = tell(db, troupe) or "a storyteller"
        notifications.notify(
            db,
            players,
            "game.content_warning",
            f"Staff added a content warning to tonight's game of {troupe.name}: "
            f"{', '.join(added)}. You can step out of any scene: tell {whom}.",
            link,
            troupe_id=troupe.id,
        )
        return
    players = [
        p.id
        for p in lines_veils.players(db, troupe)
        if touched_by(added, p.lines) or touched_by(added, p.veils)
    ]
    notifications.notify(
        db,
        players,
        "game.content_warning_touches",
        f"A content warning on {troupe.name}'s game on {checkin.when(db, game)} touches one of"
        " your lines or veils. Read it with the game on the troupe's page.",
        link,
        troupe_id=troupe.id,
    )
