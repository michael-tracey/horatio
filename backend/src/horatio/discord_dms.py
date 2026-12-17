"""Notifications as Discord messages (#1484): a direct message from Horatio's bot to
a person who linked their Discord account and turned it on, on Account ›
Notifications. Which topics come that way is their choice there, off until chosen
(`discord_<topic>`, horatio.notification_choices); so is whether a topic that has
something to say, a letter or a downtime's results, carries it (`discord_full_<topic>`).
The rest, and staff work always, are a line and a link to Horatio.

`queue` keeps a `DiscordNotice` for each person who has that kind come to Discord, in
the same transaction as what happened, as horatio.web_push does for phones, and
holds it for the end of their quiet hours (#1196) as a push is. The delivery worker
(horatio.delivery) calls `send_due`, which opens the person's direct messages with
the bot and sends what is due, each notice locked while it goes.

What a message says is never more than the person could read in Horatio as it went:
the caller works it out for each person with the same code as the page (a letter as
`api.letters.letter_out` gives it them: an alias or "Unsigned", never its real
sender; "A letter in Arabic", never its words, for a character who doesn't know
the language). A long one is split over Discord's 2,000-character messages, at most
`MOST_MESSAGES`, and cut after that, with a link to read the rest in Horatio.

Where the troupe's Discord connector already posts the same thing to the character's
own channel (#1077: downtime results and quest news), and the player keeps that
channel on, no message comes as well: the caller says it is such a post
(`channel_post`).

Discord lets a bot message only someone who shares a server with it and allows
messages from that server's members. When it refuses, what waits for the person is
dropped, and the bell says so once, with why (`users.discord_refused`), until a
message goes again or they turn Discord on again.
"""

import logging
import uuid
from collections.abc import Callable, Iterable
from datetime import datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from horatio import delivery, notification_choices, preferences, suspensions, web_push
from horatio.config import get_settings
from horatio.connectors import SendError, discord
from horatio.models import Character, DiscordNotice, Troupe, User

log = logging.getLogger(__name__)

# How long a message stays news: one that couldn't go in that time isn't sent.
KEEP_FOR = timedelta(hours=24)
# How many times a message is tried before it is dropped.
MAX_ATTEMPTS = 4
# The most Discord messages one notification takes; past that it is cut.
MOST_MESSAGES = 4
# Discord's code for a user its bot may not message (no shared server, or direct
# messages from that server's members turned off).
CANNOT_MESSAGE = 50007

# What a caller gives for what a notification says, person by person: the text, or
# None where it has nothing for them.
Content = Callable[[User], str | None]


def configured() -> bool:
    """Whether this server can send Discord messages: its bot is set up."""
    return discord.configured()


def url(link: str) -> str:
    return f"{get_settings().public_url.rstrip('/')}{link}"


def posted_to_own_channel(db: Session, user: User, character_id: uuid.UUID) -> bool:
    """Whether the troupe's Discord connector posts to the character's own channel for
    `user`, its player: on and out of test mode, with a channel for it, which they keep
    on (#1077)."""
    character = db.get(Character, character_id)
    if character is None or character.player_id != user.id or character.home_troupe_id is None:
        return False
    found = next(
        (
            c
            for c in delivery.enabled_connectors(db, character.home_troupe_id)
            if c.kind == "discord" and not c.test_mode
        ),
        None,
    )
    if found is None or not (found.settings.get("channels") or {}).get(str(character.id)):
        return False
    return notification_choices.own_channel_on(user, character.id)


def queue(
    db: Session,
    user_ids: Iterable[uuid.UUID],
    kind: str,
    summary: str,
    link: str,
    *,
    troupe_id: uuid.UUID | None = None,
    character_id: uuid.UUID | None = None,
    content: Content | None = None,
    channel_post: bool = False,
) -> None:
    """Keep the notification to send to each of `user_ids` who has this kind come to
    Discord: at once, or once their quiet hours end. With `content`, what it says goes
    too, for those who chose that. With `channel_post`, the troupe's connector posts it
    to the character's own channel too, so nothing goes to whoever has that channel on.
    Nothing is kept while the bot isn't set up."""
    topic = notification_choices.topic_for(kind)
    ids = list(dict.fromkeys(user_ids))
    if "discord" not in topic.routes or not ids or not configured():
        return
    people = db.scalars(
        select(User).where(
            User.id.in_(ids),
            User.discord_user_id.is_not(None),
            User.merged_into_id.is_(None),
            ~suspensions.suspended_user(),
        )
    )
    at = delivery.now()
    troupe = db.get_one(Troupe, troupe_id).name if troupe_id is not None else None
    for user in people:
        if not (
            notification_choices.discord_on(user)
            and notification_choices.chosen(user, topic, "discord")
        ):
            continue
        if (
            channel_post
            and character_id is not None
            and posted_to_own_channel(db, user, character_id)
        ):
            continue
        said = content(user) if content and notification_choices.with_content(user, topic) else None
        held = web_push.held_for(user, topic, at)
        db.add(
            DiscordNotice(
                user_id=user.id,
                topic=topic.name,
                troupe=troupe,
                summary=summary,
                link=link,
                content=said or None,
                due_at=held or at,
                held_until=held,
            )
        )
    db.flush()


def drop(db: Session, user: User) -> None:
    """Drop what waits to go to `user` on Discord: they turned it off."""
    db.execute(delete(DiscordNotice).where(DiscordNotice.user_id == user.id))


def retime(db: Session, user: User) -> None:
    """Re-time the messages waiting for the end of `user`'s quiet hours, after they
    change them: for the new end, or to go now, once they're over."""
    at = delivery.now()
    ends = web_push.quiet_until(preferences.read(user), at)
    for notice in db.scalars(
        select(DiscordNotice).where(
            DiscordNotice.user_id == user.id, DiscordNotice.held_until.is_not(None)
        )
    ):
        notice.held_until = ends or at
        notice.due_at = ends or at
    db.flush()


# --- what a message says ---------------------------------------------------------------


def messages(notice: DiscordNotice) -> list[str]:
    """The Discord messages for a notice: its troupe and line, and the link to it in
    Horatio, then what it says, if it carries that; split at Discord's limit, at most
    `MOST_MESSAGES`, the last cut with a link to read the rest in Horatio. The link is
    in angle brackets, so Discord shows no preview of it."""
    where = url(notice.link)
    head = f"**{notice.troupe}** · {notice.summary}" if notice.troupe else notice.summary
    text = f"{head}\n<{where}>"
    if notice.content:
        text = f"{text}\n\n{notice.content.strip()}"
    parts = discord.split(text)
    if len(parts) <= MOST_MESSAGES:
        return parts
    rest = f"…\n\nRead the rest in Horatio: <{where}>"
    kept = parts[: MOST_MESSAGES - 1]
    last = parts[MOST_MESSAGES - 1][: discord.LIMIT - len(rest)].rstrip()
    return [*kept, f"{last}{rest}"]


# --- sending ---------------------------------------------------------------------------


def open_dm(user: User) -> str:
    """The direct-message channel between the bot and `user`, opened if need be."""
    assert user.discord_user_id is not None
    found = discord.request(
        "POST", "/users/@me/channels", json={"recipient_id": user.discord_user_id}
    )
    return str(found.json()["id"])


def send_one(user: User, notice: DiscordNotice) -> None:
    """Send one notice to `user`'s direct messages. Raises SendError."""
    channel = open_dm(user)
    for part in messages(notice):
        discord.request(
            "POST",
            f"/channels/{channel}/messages",
            # Never ping anyone, whatever the text says.
            json={"content": part, "allowed_mentions": {"parse": []}},
        )


def wanted(db: Session, user: User | None, notice: DiscordNotice, at: datetime) -> bool:
    """Whether the notice should still go: the person still has its topic come to
    Discord, with their account linked, isn't suspended, and it isn't too old to be
    news, counting from the end of the quiet hours it waited for."""
    topic = notification_choices.BY_NAME.get(notice.topic)
    return (
        topic is not None
        and user is not None
        and user.merged_into_id is None
        and (notice.held_until or notice.created_at) > at - KEEP_FOR
        and notification_choices.discord_on(user)
        and notification_choices.chosen(user, topic, "discord")
        and suspensions.current(db, user.id) is None
    )


def refusal(error: SendError) -> str:
    """Why Discord refused a message to the person, in words for them."""
    if error.code == CANNOT_MESSAGE:
        return (
            "Discord won't let Horatio's bot message you. You need to be on a Discord"
            " server with it, such as your troupe's, and allow direct messages from that"
            " server's members (in the server's Privacy Settings)."
        )
    if error.status == 404:
        return "Discord couldn't find your Discord account. Link it again under Account › Sign-in."
    return f"Discord refused it: {error.reason}"


def refused(db: Session, user: User, error: SendError) -> None:
    """Discord refused a message to `user`: drop what waits for them, and tell them
    once, in the bell, until one goes again."""
    from horatio import notifications  # imports this module

    db.execute(delete(DiscordNotice).where(DiscordNotice.user_id == user.id))
    if user.discord_refused is not None:
        return
    user.discord_refused = refusal(error)
    notifications.notify(
        db,
        [user.id],
        "discord.dm_refused",
        f"Horatio couldn't send you a Discord message. {user.discord_refused}",
        "/account/notifications#discord",
    )


def send_due(db: Session, at: datetime | None = None, limit: int = 100) -> int:
    """Send the Discord messages that are due, each in a transaction of its own, locked
    so two workers never send one twice. Returns how many were tried."""
    if not configured():
        return 0
    at = at or delivery.now()
    tried = 0
    while tried < limit:
        notice = db.scalar(
            select(DiscordNotice)
            .where(DiscordNotice.due_at <= at)
            .order_by(DiscordNotice.due_at, DiscordNotice.created_at, DiscordNotice.id)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if notice is None:
            break
        user = db.get(User, notice.user_id)
        if not wanted(db, user, notice, at):
            db.delete(notice)
            db.commit()
            continue
        assert user is not None
        tried += 1
        try:
            send_one(user, notice)
        except SendError as error:
            attempts = notice.attempts + 1
            if error.retry and attempts < MAX_ATTEMPTS:
                notice.attempts = attempts
                wait = delivery.backoff(attempts)
                if error.retry_after:
                    wait = max(wait, timedelta(seconds=error.retry_after))
                notice.due_at = at + wait
            elif error.status in (403, 404):
                refused(db, user, error)
            else:
                log.warning("Discord message to %s dropped: %s", user.id, error.reason)
                db.delete(notice)
        else:
            user.discord_refused = None
            db.delete(notice)
        db.commit()
    return tried
