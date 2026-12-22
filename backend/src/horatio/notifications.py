"""What is waiting for someone's attention, for the bell in the menu bar.

Two kinds of item come through one list:

- Tasks: work waiting on the person, such as approvals to decide. They are
  worked out afresh from what is waiting each time, so they appear and go
  exactly as the work does, for everyone who can do it, and cannot be
  dismissed, only done.
- Messages: stored `Notification` rows about something that happened, such as
  downtime results arriving. They are written by `notify` when it happens and
  stay until the person reads them.

A new kind of task is a new function in `TASK_SOURCES`; a new kind of message
is a call to `notify` wherever the event happens. Either kind needs a topic in
horatio.notification_choices, which says where it comes: a message comes to the
bell unless the person turns it off there, a task always. Either may also come by
email or by push to those who choose it (horatio.notification_emails,
horatio.web_push): `notify` sees to that for messages; a task emails and pushes when
its work arrives (`approval_waiting`, `troupe_request_waiting`, `teaching_asked`,
`blog_article_waiting`).
"""

import uuid
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

from horatio import clan_names, discord_dms, notification_choices, notification_emails, web_push
from horatio.announcement_emails import ANNOUNCEMENT_LINK
from horatio.models import (
    Approval,
    BlogPost,
    BondReport,
    Character,
    DisciplinePurchase,
    HomeTroupeChange,
    Notification,
    Post,
    Quest,
    QuestRequest,
    Teaching,
    TraitDefinition,
    Troupe,
    TroupeRequest,
    TroupeStaff,
    User,
)
from horatio.permissions import TROUPE_POLICY, TroupeAction, member_troupe_ids
from horatio.pictures import picture_url, post_picture_url


@dataclass(frozen=True)
class Item:
    # "approval:<id>" for a task; the stored notification's id for a message.
    id: str
    kind: str
    # Work waiting on the person: it goes when done, not when read.
    task: bool
    troupe_id: uuid.UUID | None
    troupe_name: str | None
    summary: str
    link: str
    at: datetime
    read: bool
    # The picture of the character it is about, if any (horatio.pictures); for a
    # published announcement, the announcement's own picture (#832), whose files are
    # "/600.webp" and "/1200.webp" rather than a character's sizes.
    picture: str | None = None
    # The player the summary names in parentheses, whose name the app links to their
    # profile (#1131): for teaching, the student's player.
    player_id: uuid.UUID | None = None
    player_name: str | None = None


def troupes_where(db: Session, user: User, action: TroupeAction) -> list[Troupe]:
    """Running troupes where `user` holds a role allowed `action`. Being custodian
    alone does not count: the custodian is not pestered with every troupe's work."""
    roles = [r.value for r in TROUPE_POLICY[action]]
    staffed = select(TroupeStaff.troupe_id).where(
        TroupeStaff.user_id == user.id, TroupeStaff.role.in_(roles)
    )
    query = select(Troupe).where(Troupe.archived_at.is_(None))
    if "lead_storyteller" in roles:
        query = query.where(or_(Troupe.lead_user_id == user.id, Troupe.id.in_(staffed)))
    else:
        query = query.where(Troupe.id.in_(staffed))
    return list(db.scalars(query))


def approvers(db: Session, troupe: Troupe) -> list[uuid.UUID]:
    """Who decides the running troupe's approvals: the people `troupes_where` finds
    it for."""
    return staff_for(db, troupe, TroupeAction.APPROVE_CHANGES)


def staff_for(db: Session, troupe: Troupe, action: TroupeAction) -> list[uuid.UUID]:
    """The troupe's staff whose role is allowed `action`, the lead first."""
    roles = [r.value for r in TROUPE_POLICY[action]]
    staff = db.scalars(
        select(TroupeStaff.user_id).where(
            TroupeStaff.troupe_id == troupe.id, TroupeStaff.role.in_(roles)
        )
    )
    lead = [troupe.lead_user_id] if "lead_storyteller" in roles else []
    return list(dict.fromkeys([*lead, *staff]))


def approval_tasks(db: Session, user: User) -> list[Item]:
    """Requests waiting in troupes where the person approves changes."""
    troupes = {t.id: t for t in troupes_where(db, user, TroupeAction.APPROVE_CHANGES)}
    if not troupes:
        return []
    # One answered with a quest still under way waits on the quest, not on them.
    questing = select(Quest.id).where(
        Quest.id == Approval.quest_id, Quest.status.in_(("draft", "active"))
    )
    rows = list(
        db.execute(
            select(Approval, Character)
            .join(Character, Approval.character_id == Character.id)
            .where(
                Approval.troupe_id.in_(troupes),
                Approval.status == "pending",
                ~questing.exists(),
            )
        )
    )
    # A drink reported to a troupe that stopped tracking bonds waits unseen
    # (horatio.bonds.hidden_approvals).
    return approval_items(
        db,
        troupes,
        [
            (approval, about)
            for approval, about in rows
            if not (
                approval.kind == "bond_drink" and troupes[approval.troupe_id].blood_bonds == "off"
            )
        ],
    )


def approval_items(
    db: Session, troupes: dict[uuid.UUID, Troupe], rows: list[tuple[Approval, Character]]
) -> list[Item]:
    """Waiting approvals as tasks, saying what each asks for."""
    disciplines = {
        approval_id: (name, bought)
        for approval_id, name, bought in db.execute(
            select(DisciplinePurchase.approval_id, TraitDefinition.name, DisciplinePurchase)
            .join(TraitDefinition, DisciplinePurchase.trait_definition_id == TraitDefinition.id)
            .where(DisciplinePurchase.approval_id.in_([a.id for a, _ in rows]))
        )
    }
    moves = {
        approval_id: from_troupe
        for approval_id, from_troupe in db.execute(
            select(HomeTroupeChange.approval_id, HomeTroupeChange.from_troupe_id).where(
                HomeTroupeChange.approval_id.in_([a.id for a, _ in rows])
            )
        )
    }
    drinks = [a.id for a, _ in rows if a.kind == "bond_drink"]
    # Which of the reports to do with blood bonds are of a meeting, not a drink.
    meetings = (
        set(
            db.scalars(
                select(BondReport.approval_id).where(
                    BondReport.approval_id.in_(drinks), BondReport.kind == "meeting"
                )
            )
        )
        if drinks
        else set[uuid.UUID | None]()
    )
    items: list[Item] = []
    for approval, about in rows:
        character = about.name
        troupe = troupes[approval.troupe_id]
        if approval.kind == "exception" and approval.id in disciplines:
            name, bought = disciplines[approval.id]
            detail = f": {bought.detail}" if bought.detail else ""
            summary = (
                f"{character} asks for {name}{detail} {bought.from_rating} → {bought.to_rating}"
                " by exception"
            )
        elif approval.kind == "merit_flaw" and approval.id in disciplines:
            name, bought = disciplines[approval.id]
            summary = f"{character} asks {merit_flaw_ask(name, bought)}"
        elif approval.id in disciplines and disciplines[approval.id][1].free_change:
            name, bought = disciplines[approval.id]
            detail = f": {bought.detail}" if bought.detail else ""
            summary = (
                f"{character} lowered {name}{detail} {bought.from_rating} → {bought.to_rating}"
                f" as a free change ({-bought.cost} XP back)"
            )
        elif approval.id in disciplines:
            name, bought = disciplines[approval.id]
            detail = f": {bought.detail}" if bought.detail else ""
            summary = (
                f"{character} bought {name}{detail} {bought.from_rating} → {bought.to_rating}"
                f" ({bought.cost} XP)"
            )
        elif approval.kind == "diablerie":
            summary = f"{character} says they committed diablerie"
        elif approval.kind == "bond_drink":
            if approval.id in meetings:
                summary = f"{character}'s player reports a meeting with their regnant or thrall"
            else:
                summary = f"{character}'s player reports a drink of vampire blood"
        elif approval.kind == "home_troupe_change":
            moving = moves.get(approval.id) is not None
            summary = f"{character} asks to {'move' if moving else 'make'} {troupe.name} its home"
        else:
            summary = f"{character} is waiting for approval"
        items.append(
            Item(
                id=f"approval:{approval.id}",
                kind=f"approval.{approval.kind}",
                task=True,
                troupe_id=troupe.id,
                troupe_name=troupe.name,
                summary=summary,
                link=f"/troupes/{troupe.id}/approvals",
                at=approval.created_at,
                read=False,
                picture=picture_url(about.id, about.picture_id),
            )
        )
    return items


def merit_flaw_ask(name: str, bought: DisciplinePurchase) -> str:
    """What a merit or flaw request asks, as "to remove Calm Heart (no XP back)"."""
    label = f"{name}: {bought.detail}" if bought.detail else name
    if bought.to_rating > bought.from_rating:
        paid = f"{bought.cost} XP" if bought.cost >= 0 else f"gives {-bought.cost} XP"
        return f"to add {label} ({paid})"
    if bought.free_change and bought.cost > 0:
        return f"to buy off {label} as a free change ({bought.cost} XP)"
    if bought.free_change:
        return f"to remove {label} as a free change ({-bought.cost} XP back)"
    if bought.cost:
        return f"to buy off {label} ({bought.cost} XP)"
    return f"to remove {label} (no XP back)"


def troupe_request_tasks(db: Session, user: User) -> list[Item]:
    """New troupes people have asked for: the custodian's own work."""
    if not user.is_custodian:
        return []
    rows = db.execute(
        select(TroupeRequest, User.display_name)
        .join(User, TroupeRequest.requester_id == User.id)
        .where(TroupeRequest.status == "pending")
    )
    return [
        Item(
            id=f"troupe_request:{request.id}",
            kind="troupe_request",
            task=True,
            troupe_id=None,
            troupe_name=None,
            summary=f"{requester} asks for a new troupe, {request.name}",
            link="/custodian/troupe-management#requests",
            at=request.created_at,
            read=False,
        )
        for request, requester in rows
    ]


def blog_article_item(article: BlogPost, author: str) -> Item:
    """An article, or a published one's changes, waiting for the custodian to publish
    or return (horatio.blog). It opens Custodian › Blog with that article open."""
    changes = article.status == "published" and article.revision_submitted_at is not None
    title = article.revision["title"] if changes and article.revision else article.title
    what = "changes to the blog article" if changes else "the blog article"
    at = article.revision_submitted_at if changes else article.submitted_at
    assert at is not None
    return Item(
        id=f"blog_article:{article.id}",
        kind="blog_article",
        task=True,
        troupe_id=None,
        troupe_name=None,
        summary=f"{author} asks you to publish {what} “{title}”",
        link=f"/custodian/blog#article-{article.id}",
        at=at,
        read=False,
    )


def blog_article_tasks(db: Session, user: User) -> list[Item]:
    """Articles sent for the blog, and published ones' changes: the custodian's own
    work. Each goes once it is published or returned, or its author withdraws it."""
    if not user.is_custodian:
        return []
    rows = db.execute(
        select(BlogPost, User.display_name)
        .join(User, BlogPost.author_id == User.id)
        .where(
            or_(
                BlogPost.status == "submitted",
                (BlogPost.status == "published") & BlogPost.revision_submitted_at.is_not(None),
            )
        )
    )
    return [blog_article_item(article, author) for article, author in rows]


def quest_request_tasks(db: Session, user: User) -> list[Item]:
    """Open quest requests in troupes running quests: every one for the storytellers
    and assistant storytellers, and a narrator's own (horatio.quests). Each goes once
    it is answered."""
    running = {t.id: t for t in troupes_where(db, user, TroupeAction.MANAGE_QUESTS)}
    narrating = {
        t.id: t
        for t in troupes_where(db, user, TroupeAction.ANSWER_ASSIGNED_RESPONSES)
        if t.id not in running
    }
    troupes = {t_id: t for t_id, t in (running | narrating).items() if t.quests_enabled}
    if not troupes:
        return []
    rows = db.execute(
        select(QuestRequest, Character)
        .join(Character, QuestRequest.character_id == Character.id)
        .where(QuestRequest.troupe_id.in_(troupes), QuestRequest.status.in_(("new", "working")))
    )
    return [
        Item(
            id=f"quest_request:{request.id}",
            kind="quest_request",
            task=True,
            troupe_id=request.troupe_id,
            troupe_name=troupes[request.troupe_id].name,
            summary=f"{about.name} asks for a quest: {request.objective[:80]}",
            link=f"/troupes/{request.troupe_id}/quests",
            at=request.created_at,
            read=False,
            picture=picture_url(about.id, about.picture_id),
        )
        for request, about in rows
        if request.troupe_id in running or request.assigned_to_user_id == user.id
    ]


def teaching_item(db: Session, asked: Teaching, teacher: Character) -> Item:
    """Teaching asked of a character, as the bell shows it: who would learn what from
    them, with the student's player (#1131), and the Willpower it costs. It opens the
    teacher's Play View, where their player confirms or refuses it."""
    from horatio import teaching  # imports this module

    what, player = teaching.what_asked(db, asked)
    return Item(
        id=f"teaching:{asked.id}",
        kind="teaching",
        task=True,
        troupe_id=asked.troupe_id,
        troupe_name=db.get_one(Troupe, asked.troupe_id).name,
        summary=f"{teacher.name}: {what}? It costs {asked.willpower} Willpower.",
        link=f"/play/characters/{teacher.id}?tab=tracker",
        at=asked.created_at,
        read=False,
        picture=picture_url(teacher.id, teacher.picture_id),
        player_id=player.id if player else None,
        player_name=player.display_name if player else None,
    )


def teaching_tasks(db: Session, user: User) -> list[Item]:
    """Teaching asked of the person's characters, at the cost of their Willpower
    (horatio.teaching): theirs to confirm or refuse."""
    from horatio import teaching  # imports this module

    return [teaching_item(db, t, teacher) for t, teacher in teaching.waiting_for(db, user)]


TASK_SOURCES: list[Callable[[Session, User], list[Item]]] = [
    approval_tasks,
    troupe_request_tasks,
    blog_article_tasks,
    quest_request_tasks,
    teaching_tasks,
]


def approval_waiting(db: Session, approval: Approval) -> None:
    """A request has just been made: email the troupe's approvers who want that,
    except whoever asked. The bell's task needs nothing; it appears by itself."""
    troupe = db.get_one(Troupe, approval.troupe_id)
    if troupe.archived_at is not None:
        return
    about = db.get_one(Character, approval.character_id)
    [item] = approval_items(db, {troupe.id: troupe}, [(approval, about)])
    people = [p for p in approvers(db, troupe) if p != approval.requested_by]
    notification_emails.queue(db, people, item.kind, item.summary, item.link, troupe_id=troupe.id)
    web_push.queue(db, people, item.kind, item.summary, item.link, troupe_id=troupe.id)
    discord_dms.queue(db, people, item.kind, item.summary, item.link, troupe_id=troupe.id)


def teaching_asked(db: Session, asked: Teaching, asker: User) -> None:
    """Teaching has just been asked of a player's character, at the cost of its
    Willpower (#1097): push it to that player if they want that. Not when they asked it
    of their own character. The bell's task needs nothing; it appears by itself."""
    if asked.status != "asked" or asked.teacher_id is None:
        return
    teacher = db.get_one(Character, asked.teacher_id)
    if teacher.kind != "pc" or teacher.player_id is None or teacher.player_id == asker.id:
        return
    item = teaching_item(db, asked, teacher)
    web_push.queue(
        db, [teacher.player_id], item.kind, item.summary, item.link, troupe_id=asked.troupe_id
    )
    discord_dms.queue(
        db, [teacher.player_id], item.kind, item.summary, item.link, troupe_id=asked.troupe_id
    )


def troupe_request_waiting(db: Session, request: TroupeRequest, requester: User) -> None:
    """Someone has just asked for a new troupe: email and push to the custodians who
    want that."""
    custodians = list(db.scalars(select(User.id).where(User.is_custodian, User.id != requester.id)))
    summary = f"{requester.display_name} asks for a new troupe, {request.name}"
    link = "/custodian/troupe-management#requests"
    notification_emails.queue(db, custodians, "troupe_request", summary, link)
    web_push.queue(db, custodians, "troupe_request", summary, link)
    discord_dms.queue(db, custodians, "troupe_request", summary, link)


def blog_article_waiting(db: Session, article: BlogPost, author: User) -> None:
    """An article, or a published one's changes, has just been sent for the blog:
    email and push to the custodians who want that, but not to its author."""
    custodians = list(db.scalars(select(User.id).where(User.is_custodian, User.id != author.id)))
    item = blog_article_item(article, author.display_name)
    notification_emails.queue(db, custodians, "blog_article", item.summary, item.link)
    web_push.queue(db, custodians, "blog_article", item.summary, item.link)
    discord_dms.queue(db, custodians, "blog_article", item.summary, item.link)


def signed_up(db: Session, user: User) -> None:
    """Someone has just made themselves an account: tell the custodians, in the bell.
    It links to them under Custodian › People, found by their handle; their email
    is left out, as the People page is where the custodian sees it (#757)."""
    custodians = db.scalars(select(User.id).where(User.is_custodian, User.id != user.id))
    notify(
        db,
        custodians,
        "account.signed_up",
        f"{user.display_name} (@{user.handle}) signed up.",
        f"/custodian/people?q={user.handle}",
    )


# Read messages older than this many are left out of the list.
READ_MESSAGES_SHOWN = 20


def messages(db: Session, user: User) -> list[Item]:
    query = (
        select(Notification, Troupe.name, Character.picture_id)
        .outerjoin(Troupe, Notification.troupe_id == Troupe.id)
        .outerjoin(Character, Notification.character_id == Character.id)
    )
    rows = list(
        db.execute(
            query.where(Notification.user_id == user.id, Notification.read_at.is_(None)).order_by(
                Notification.created_at.desc(), Notification.id.desc()
            )
        )
    ) + list(
        db.execute(
            query.where(Notification.user_id == user.id, Notification.read_at.is_not(None))
            .order_by(Notification.created_at.desc(), Notification.id.desc())
            .limit(READ_MESSAGES_SHOWN)
        )
    )
    shown = announcement_pictures(db, user, [n for n, _, _ in rows])
    return [
        Item(
            id=str(n.id),
            kind=n.kind,
            task=False,
            troupe_id=n.troupe_id,
            troupe_name=troupe_name,
            summary=n.summary,
            link=n.link,
            at=n.created_at,
            read=n.read_at is not None,
            picture=shown.get(n.id)
            or (picture_url(n.character_id, picture) if n.character_id else None),
        )
        for n, troupe_name, picture in rows
    ]


# Where a published announcement's notice links: horatio.posts.link.


def announcement_pictures(
    db: Session, user: User, notices: list[Notification]
) -> dict[uuid.UUID, str]:
    """The picture to show beside each notice of a published announcement that has
    one (#832), by the notice's id. Looked up as the bell is read, so a picture
    changed or removed since shows as it is now, and only while the person is still
    in the troupe: its pictures are for members (horatio.api.posts.post_picture)."""
    about: dict[uuid.UUID, uuid.UUID] = {}
    for n in notices:
        found = ANNOUNCEMENT_LINK.match(n.link) if n.kind == "announcement.published" else None
        if found:
            about[n.id] = uuid.UUID(found.group(1))
    if not about:
        return {}
    posts = {
        p.id: p
        for p in db.scalars(
            select(Post).where(
                Post.id.in_(set(about.values())),
                Post.kind == "announcement",
                Post.status == "published",
                Post.picture_id.is_not(None),
            )
        )
    }
    members = member_troupe_ids(db, user)
    shown: dict[uuid.UUID, str] = {}
    for notice, post_id in about.items():
        post = posts.get(post_id)
        if post is not None and post.troupe_id in members:
            url = post_picture_url(post.troupe_id, post.picture_id)
            if url:
                shown[notice] = url
    return shown


def for_user(db: Session, user: User) -> list[Item]:
    """Tasks first, oldest first so the longest waiting is on top; then messages,
    newest first, unread before read."""
    tasks = sorted(
        (item for source in TASK_SOURCES for item in source(db, user)), key=lambda i: i.at
    )
    return tasks + messages(db, user)


def notify(
    db: Session,
    user_ids: Iterable[uuid.UUID],
    kind: str,
    summary: str,
    link: str,
    *,
    troupe_id: uuid.UUID | None = None,
    character_id: uuid.UUID | None = None,
    email: bool = True,
    content: discord_dms.Content | None = None,
    channel_post: bool = False,
) -> None:
    """Leave a message for each of `user_ids` who has this kind come to the bell, in
    the same transaction as the event, an email for those who want it by email
    (horatio.notification_choices; unless `email` is False: the caller emails apart
    from the bell, as horatio.posts does), a push to the devices of those who
    want it by push (horatio.web_push), and a Discord message for those who want it
    there (horatio.discord_dms), carrying `content` for each who chose that, and none
    where the troupe's Discord posts it to the character's own channel too
    (`channel_post`). A kind no topic there covers is refused.
    The clan stored as Assamite is named as the troupe calls it then, and stays so
    (horatio.clan_names)."""
    topic = notification_choices.topic_for(kind)
    user_ids = list(dict.fromkeys(user_ids))
    troupe = db.get(Troupe, troupe_id) if troupe_id is not None else None
    summary = clan_names.shown(summary, clan_names.troupe_name(troupe))
    people = {u.id: u for u in db.scalars(select(User).where(User.id.in_(user_ids)))}
    for user_id in user_ids:
        person = people.get(user_id)
        if person is None or not notification_choices.chosen(person, topic, "bell"):
            continue
        db.add(
            Notification(
                user_id=user_id,
                kind=kind,
                troupe_id=troupe_id,
                character_id=character_id,
                summary=summary,
                link=link,
            )
        )
    db.flush()
    if email:
        notification_emails.queue(db, user_ids, kind, summary, link, troupe_id=troupe_id)
    web_push.queue(db, user_ids, kind, summary, link, troupe_id=troupe_id)
    discord_dms.queue(
        db,
        user_ids,
        kind,
        summary,
        link,
        troupe_id=troupe_id,
        character_id=character_id,
        content=content,
        channel_post=channel_post,
    )


def mark_read(db: Session, user: User, ids: Iterable[uuid.UUID] | None = None) -> None:
    """Mark the person's messages read: these, or all of them."""
    query = update(Notification).where(
        Notification.user_id == user.id, Notification.read_at.is_(None)
    )
    if ids is not None:
        query = query.where(Notification.id.in_(list(ids)))
    db.execute(query.values(read_at=datetime.now(UTC)))
