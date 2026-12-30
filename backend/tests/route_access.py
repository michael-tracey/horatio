"""Every route that changes something, and who may use it (#1564).

A new route goes under its policy here, or tests/test_route_access.py fails; so does one
listed here that is gone. Read who may use it from its code, not from what the test
would let pass. The tests then hold each route to its policy: those a policy `refuses`
are sent to the route and must be turned away.

A route is written as its method and its path under /api. One that is staff's has the
line of `TROUPE_POLICY` it asks (horatio.permissions), so who may use it follows from
there. A `#` note says where a route lets in someone more, or fewer, than its policy.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Literal

from horatio.permissions import TROUPE_POLICY, Role, TroupeAction

# The people the tests send, by their names in tests.route_access_world.World. `rival`
# leads another troupe; `player` plays the character asked about, and `other` another
# in the same troupe; `custodian_off` is the custodian without custodian access.
OUTSIDERS = frozenset({"stranger", "rival"})
STAFF = {
    "lead": Role.LEAD_STORYTELLER,
    "storyteller": Role.STORYTELLER,
    "assistant": Role.ASSISTANT_STORYTELLER,
    "narrator": Role.NARRATOR,
}
EVERYONE = OUTSIDERS | {"player", "other", "custodian_off"} | set(STAFF)


@dataclass(frozen=True)
class Policy:
    """Who may use a route."""

    lets_in: str
    refuses: frozenset[str]
    # The line of TROUPE_POLICY the route asks, for staff's routes.
    action: TroupeAction | None = None
    # The character a route about one is tried on.
    of: Literal["pc", "npc", "ghoul"] = "pc"


def staff(action: TroupeAction, of: Literal["pc", "npc", "ghoul"] = "pc") -> Policy:
    """The staff TROUPE_POLICY gives `action` to, in the troupe the route is about (or
    its character's), and the custodian with custodian access on."""
    unfit = {name for name, role in STAFF.items() if role not in TROUPE_POLICY[action]}
    return Policy(
        f"staff who may {action.value}",
        OUTSIDERS | {"player", "other", "custodian_off"} | unfit,
        action,
        of,
    )


# No sign-in is needed. Each says why: a new one needs as good a reason.
PUBLIC = Policy("anyone", frozenset())
# Whoever is signed in, for their own account or something new of their own.
ACCOUNT = Policy("anyone signed in", frozenset())
# Something of one person's, found by its id: theirs alone.
OWN = Policy("whose it is", EVERYONE - {"player"})
OWN_OR_UPKEEP = Policy("whose it is, and the custodian", EVERYONE - {"player", "custodian_off"})
# The blog's (horatio.blog): the staff of any troupe write for it, and the custodian.
BLOG_WRITER = Policy(
    "staff of any troupe, and the custodian", frozenset({"stranger", "player", "other"})
)
# An article is its author's, who here is the narrator.
AUTHOR = Policy("the article's author", EVERYONE - {"narrator"})
AUTHOR_OR_UPKEEP = Policy(
    "the article's author, and the custodian", EVERYONE - {"narrator", "custodian_off"}
)
# A troupe's staff, and the players of its active characters.
MEMBER = Policy("the troupe's members", OUTSIDERS | {"custodian_off"})
# The players of the characters in it, and the troupe's running staff.
PARTY = Policy("those in it, and running staff", OUTSIDERS | {"other", "narrator", "custodian_off"})
# A character's player, and no one else: not its staff. An NPC's is the staff who run it,
# and in its downtimes and on the Play View whoever it is assigned to.
PLAYER = Policy("the character's player", EVERYONE - {"player"})
PLAYER_OR_STAFF = Policy(
    "the character's player, and running staff", OUTSIDERS | {"other", "narrator", "custodian_off"}
)
# Changing the sheet (#1677): its player, and the custodian with custodian access on; and
# while it is being built for a troupe, that troupe's running staff. The character asked
# about has a home, so none of its staff do.
SHEET = Policy("the character's player, and the custodian with access on", EVERYONE - {"player"})
LEAD = Policy("the lead storyteller", EVERYONE - {"lead"})
# Running staff; a narrator only what is assigned to them.
ASSIGNED = Policy(
    "running staff, and the narrator it is assigned to",
    OUTSIDERS | {"player", "other", "narrator", "custodian_off"},
)
# The custodian with custodian access on.
CUSTODIAN = Policy("the custodian, with access on", EVERYONE)
# The custodian, with custodian access on or off.
UPKEEP = Policy("the custodian", EVERYONE - {"custodian_off"})

GROUPS: tuple[tuple[Policy, Iterable[str]], ...] = (
    (
        PUBLIC,
        (
            # Makes the account.
            "POST /auth/signup",
            # Signs in; limited by horatio.auth.attempts.
            "POST /auth/login",
            # Signs in.
            "POST /auth/passkey/options",
            # Signs in.
            "POST /auth/passkey",
            # Signs in; needs the half-done sign-in's cookie.
            "POST /auth/second-step",
            # The same.
            "POST /auth/second-step/passkey/options",
            # The same.
            "POST /auth/second-step/passkey",
            # Ends the cookie's own session, if it has one.
            "POST /auth/logout",
            # The emailed token is the permission.
            "POST /auth/reset",
            # Emails the address's own account, and says the same if there is none.
            "POST /auth/forgot",
            # Signs in by Discord.
            "POST /auth/discord/start",
            # Needs the cookie of a sign-in Discord confirmed.
            "POST /auth/discord/sign-up",
            # Discord's own signature is the permission.
            "POST /discord/interactions",
            # The emailed token is the permission.
            "POST /auth/email-change/{token}",
            # The emailed token is the permission.
            "POST /unsubscribe/{token}",
            # Ends the browser's own viewing, if it has one.
            "POST /view-as/stop",
        ),
    ),
    (
        ACCOUNT,
        (
            "POST /auth/password",
            # Of a troupe's games: its members.
            "POST /calendar/links",
            "POST /characters",
            "POST /custodian-access/stop",
            "POST /rules/{splat}/equipment/check",
            "POST /notifications/read",
            "PUT /notification-settings",
            "PUT /notification-settings/discord",
            "PUT /notification-settings/discord-content",
            "PUT /notification-settings/devices",
            "POST /account/discord/link",
            "DELETE /account/discord",
            "POST /auth/discord/confirm",
            "PUT /handle",
            "PUT /profile",
            "PUT /profile/lines-veils",
            "POST /troupe-requests",
            "PATCH /preferences",
            "POST /preferences/sunrise",
            # The claim link's token is the permission.
            "POST /claims/{token}",
            # Keeps nothing for someone who is not a member.
            "PUT /troupes/{troupe_id}/recent-tabs",
            "POST /characters/import/review",
            "POST /characters/import",
            "POST /characters/import/bundle/review",
            "POST /characters/import/bundle",
            "POST /two-step/app",
            "POST /two-step/app/confirm",
            "POST /two-step/passkeys/options",
            "POST /two-step/passkeys",
            "POST /two-step/app/remove",
            "POST /two-step/recovery-codes",
            "POST /account/sessions/sign-out-others",
            # Seen by no one else until they write for the blog (horatio.api.blog_authors).
            "PUT /blog/author",
            "POST /blog/author/picture",
            "PUT /blog/author/picture/crop",
            "DELETE /blog/author/picture",
        ),
    ),
    (
        OWN,
        (
            "PUT /notification-settings/own-channel",
            "DELETE /notification-settings/devices/{device_id}",
            "POST /teachings/{teaching_id}/confirm",
            "POST /teachings/{teaching_id}/refuse",
            "PUT /letters/{letter_id}",
            "DELETE /letters/{letter_id}",
            "POST /letters/{letter_id}/send",
            "POST /letters/{letter_id}/burn",
            "POST /requests/{request_id}/withdraw",
            "DELETE /troupe-requests/{request_id}",
            "POST /quest-requests/{request_id}/withdraw",
            "POST /two-step/passkeys/{passkey_id}/remove",
            "POST /two-step/passkeys/{passkey_id}/replace/options",
            "POST /two-step/passkeys/{passkey_id}/replace",
            "POST /account/sessions/{session_id}/sign-out",
        ),
    ),
    (
        OWN_OR_UPKEEP,
        (
            "POST /players/{user_id}/email-change",
            "POST /players/{user_id}/email-change/resend",
            "DELETE /players/{user_id}/email-change",
        ),
    ),
    (
        BLOG_WRITER,
        ("POST /blog/articles",),
    ),
    (
        AUTHOR,
        (
            "PUT /blog/articles/{article_id}",
            "DELETE /blog/articles/{article_id}",
            "POST /blog/articles/{article_id}/submit",
            "POST /blog/articles/{article_id}/withdraw",
            "DELETE /blog/articles/{article_id}/revision",
            "POST /blog/articles/{article_id}/picture",
            "DELETE /blog/articles/{article_id}/picture",
            "POST /blog/articles/{article_id}/body-pictures",
        ),
    ),
    (
        AUTHOR_OR_UPKEEP,
        (
            "PUT /blog/articles/{article_id}/slug",
            "PUT /blog/articles/{article_id}/tags",
        ),
    ),
    (
        UPKEEP,
        (
            "POST /troupes",
            "POST /troupes/{troupe_id}/settle",
            "POST /troupes/{troupe_id}/reopen",
            "POST /clan-logos",
            "DELETE /clan-logos/{logo_id}",
            "POST /custodian-access/passkey/options",
            "POST /custodian-access",
            "POST /players/{user_id}/password-reset",
            "DELETE /players/{user_id}/password-reset",
            "POST /players/{user_id}/suspension",
            "POST /players/{user_id}/suspension/lift",
            "POST /backups",
            "POST /troupe-requests/{request_id}/approve",
            "POST /troupe-requests/{request_id}/decline",
            "PUT /appearance/loading-animation",
            "POST /accounts/merge",
            "PUT /site/getting-ready",
            "PUT /site/mail",
            "POST /site/mail/test",
            "POST /site/discord/check",
            "PUT /site/email-design",
            "POST /site/email-design/header",
            "DELETE /site/email-design/header",
            "POST /site/email-design/test",
            "POST /blog/articles/{article_id}/publish",
            "POST /blog/articles/{article_id}/return",
            "POST /blog/articles/{article_id}/unpublish",
            "PUT /blog/articles/{article_id}/featured",
            "POST /blog/tags",
            "PUT /blog/tags/{tag_id}",
            "PUT /blog/tags/{tag_id}/retired",
            "POST /blog/tags/{tag_id}/merge",
            "PUT /blog/tag-order",
            "POST /tools/dark-pack/fetch",
            "POST /tools/dark-pack/upload",
            "DELETE /tools/dark-pack",
            "POST /tools/vtes-symbols/fetch",
            "DELETE /tools/vtes-symbols",
            "POST /tools/crypt-templates",
            "DELETE /tools/crypt-templates",
            "POST /throttled/unblock",
            "POST /two-step/reset/{user_id}",
            "POST /blog/authors/{handle}/clear",
        ),
    ),
    (
        CUSTODIAN,
        (
            "PUT /troupes/{troupe_id}/lead",
            "PUT /audit/settings",
            "POST /troupes/{troupe_id}/locations/import",
            "POST /characters/{character_id}/move",
            "POST /characters/{character_id}/move-to-troupe",
            "POST /players/{user_id}/view-as",
            "POST /characters/{character_id}/backstory/import",
            "POST /yorick-imports/{troupe_id}/page",
            "DELETE /yorick-imports/{troupe_id}/page",
            "POST /yorick-imports/{troupe_id}/dry-run",
            "POST /yorick-imports/{troupe_id}/import",
            "PUT /yorick-imports/{troupe_id}/staff",
            "PUT /yorick-imports/{troupe_id}/names",
            "POST /yorick-imports/{troupe_id}/names/file",
            "PUT /yorick-imports/{troupe_id}/by-hand",
            "PUT /yorick-imports/{troupe_id}/decisions/{legacy_id}",
            "POST /boon-imports/{troupe_id}",
            "POST /tools/npc-picks/{troupe_id}",
        ),
    ),
    (
        MEMBER,
        (
            "PUT /troupes/{troupe_id}/games/{game_id}/rsvp",
            "DELETE /troupes/{troupe_id}/games/{game_id}/rsvp",
            "POST /posts/{post_id}/read",
            "POST /troupes/{troupe_id}/posts/read",
            "POST /posts/{post_id}/dismiss",
            "POST /troupes/{troupe_id}/address-lookups",
        ),
    ),
    (
        PARTY,
        (
            "POST /shared-backgrounds/{shared_id}/entries",
            "DELETE /shared-background-entries/{entry_id}",
            "POST /conversations/{conversation_id}/characters",
            "DELETE /conversations/{conversation_id}/characters/{character_id}",
            "PUT /conversations/{conversation_id}/name",
            "POST /conversations/{conversation_id}/prompts/{prompt_id}",
            "POST /conversations/{conversation_id}/end",
            "POST /conversations/{conversation_id}/unhold",
            "POST /conversation-requests/{request_id}/join",
            "POST /conversation-requests/{request_id}/keep",
            "POST /conversation-requests/{request_id}/turn-away",
            "POST /conversation-requests/{request_id}/withdraw",
            "PUT /conversation-requests/{request_id}/word",
            "PUT /conversations/{conversation_id}/draft",
            "DELETE /conversations/{conversation_id}/draft",
            "POST /conversations/{conversation_id}/draft/pictures",
            "DELETE /conversations/{conversation_id}/draft/pictures/{name}",
            "POST /conversations/{conversation_id}/draft/send",
        ),
    ),
    (
        PLAYER,
        (
            # And the custodian, with access on.
            "PATCH /characters/{character_id}",
            "PUT /characters/{character_id}/pronouns",
            "PUT /characters/{character_id}/building-troupe",
            # An NPC: staff who may delete_npcs.
            "DELETE /characters/{character_id}",
            "POST /characters/{character_id}/retire",
            "POST /characters/{character_id}/creation/complete",
            "POST /characters/{character_id}/xp/self-entered",
            "PUT /characters/{character_id}/xp-plan",
            "POST /characters/{character_id}/diablerie/ask",
            "DELETE /characters/{character_id}/diablerie/ask",
            "POST /characters/{character_id}/troupes",
            "DELETE /characters/{character_id}/troupes/{troupe_id}",
            "POST /characters/{character_id}/home-troupe/preview",
            "POST /characters/{character_id}/home-troupe/xp-preview",
            "POST /characters/{character_id}/home-troupe",
            "DELETE /characters/{character_id}/home-troupe",
            "PUT /characters/{character_id}/downtime/answers",
            "POST /characters/{character_id}/downtime/vessel",
            "POST /characters/{character_id}/downtime/hunt",
            "POST /characters/{character_id}/downtime/submit",
            "POST /characters/{character_id}/location-requests",
            "POST /characters/{character_id}/haven",
            "PUT /characters/{character_id}/haven/draft",
            "PUT /characters/{character_id}/haven",
            "POST /characters/{character_id}/haven/picture",
            "DELETE /characters/{character_id}/haven/picture",
            "POST /characters/{character_id}/requests",
            "PUT /characters/{character_id}/play/notepad",
            "POST /characters/{character_id}/quest-requests",
            "POST /characters/{character_id}/quests/{quest_id}/join",
            "POST /characters/{character_id}/quests/{quest_id}/share",
            "PUT /characters/{character_id}/quests/{quest_id}/tale",
            "PUT /characters/{character_id}/backstory",
            "PUT /characters/{character_id}/backstory/draft",
            "DELETE /characters/{character_id}/backstory/draft",
            "POST /characters/{character_id}/backstory/resubmit",
            "PUT /characters/{character_id}/backstory/answers/{question_id}",
            "POST /characters/{character_id}/backstory/sets/{set_id}/build",
            "POST /characters/{character_id}/downtime/nominations",
            "PUT /characters/{character_id}/downtime/nominations/{nomination_id}",
            "DELETE /characters/{character_id}/downtime/nominations/{nomination_id}",
            "PUT /characters/{character_id}/downtime/remembrances/{remembrance_id}",
            "DELETE /characters/{character_id}/downtime/remembrances/{remembrance_id}",
            "POST /characters/{character_id}/bonds/reports",
            "POST /characters/{character_id}/bonds/{bond_id}/meetings",
            "POST /characters/{character_id}/bonds/reports/{report_id}/withdraw",
            "POST /characters/{character_id}/bonds/reports/{report_id}/answer",
            "POST /characters/{character_id}/vaulderies",
            "POST /characters/{character_id}/vaulderies/{vaulderie_id}/withdraw",
            "PUT /characters/{character_id}/jyhad-card/text",
        ),
    ),
    (
        SHEET,
        (
            "PUT /characters/{character_id}/creation/picks",
            "PUT /characters/{character_id}/creation/categories/{category}",
            "POST /characters/{character_id}/creation/picks/remove",
            "PUT /characters/{character_id}/traits",
            "PUT /characters/{character_id}/weakness-detail",
            "PUT /characters/{character_id}/traits/choices",
            "PUT /characters/{character_id}/primary-path",
            "POST /characters/{character_id}/traits/change",
            "DELETE /characters/{character_id}/disciplines/{approval_id}",
            "POST /characters/{character_id}/cart",
        ),
    ),
    (
        PLAYER_OR_STAFF,
        (
            "POST /troupes/{troupe_id}/games/{game_id}/attendance",
            "PUT /troupes/{troupe_id}/games/{game_id}/absentee/{character_id}",
            "DELETE /troupes/{troupe_id}/games/{game_id}/absentee/{character_id}",
            # Its player until a home troupe accepts it, and then staff.
            "PUT /characters/{character_id}/domitor",
            "PUT /characters/{character_id}/leaving",
            # Works out a price; changes nothing.
            "POST /characters/{character_id}/quote",
            "PUT /characters/{character_id}/power-choices",
            "POST /characters/{character_id}/opened",
            "POST /characters/{character_id}/unavailable",
            "POST /characters/{character_id}/xp-plan/price",
            "POST /characters/{character_id}/equipment/{item_id}/give",
            "POST /characters/{character_id}/equipment/{item_id}/discard",
            "POST /characters/{character_id}/picture",
            "PUT /characters/{character_id}/picture/crop",
            "DELETE /characters/{character_id}/picture",
            "PUT /characters/{character_id}/retainers",
            "PATCH /characters/{character_id}/retainers",
            "DELETE /characters/{character_id}/retainers/{retainer_id}",
            "POST /characters/{character_id}/retainers/{retainer_id}/followers",
            "PUT /characters/{character_id}/identities",
            "POST /characters/{character_id}/titles",
            "PUT /characters/{character_id}/titles/active",
            "DELETE /characters/{character_id}/titles/{name}",
            "POST /characters/{character_id}/status",
            "POST /characters/{character_id}/status/{held_id}/remove",
            "PUT /characters/{character_id}/influence/{entry_id}",
            "PUT /characters/{character_id}/sire",
            "PUT /characters/{character_id}/traits/detail",
            "POST /characters/{character_id}/conversations",
            "PUT /characters/{character_id}/signet",
            "POST /characters/{character_id}/letters",
            "POST /characters/{character_id}/play/modifiers",
            "PATCH /characters/{character_id}/play/modifiers/{modifier_id}",
            "DELETE /characters/{character_id}/play/modifiers/{modifier_id}",
            "POST /characters/{character_id}/play/taps",
            "PUT /characters/{character_id}/play/status/choice",
            "POST /characters/{character_id}/play/status",
            "POST /characters/{character_id}/play/soothing",
            "POST /characters/{character_id}/play/reset",
            "PUT /characters/{character_id}/play/taps/{tap_id}/influence",
            "POST /characters/{character_id}/play/counters",
            "DELETE /characters/{character_id}/play/counters/{counter_id}",
            "POST /characters/{character_id}/play/effects/{effect_id}/end",
            "POST /characters/{character_id}/play/effects/{effect_id}/acknowledge",
            "POST /characters/{character_id}/play/effects/{effect_id}/dispute",
            "POST /characters/{character_id}/play/effects-made/{effect_id}/end",
            "POST /characters/{character_id}/play/others/{other_id}/learn",
            "POST /characters/{character_id}/play/others/{other_id}/status/{held_id}/remove",
            "PUT /troupes/{troupe_id}/characters/{character_id}/represented-by",
            "POST /characters/{character_id}/play-boons",
            "POST /characters/{character_id}/play-boons/{boon_id}/settle",
            "POST /characters/{character_id}/play-boons/{boon_id}/gallant",
            "POST /characters/{character_id}/projects",
            "POST /projects/{project_id}/drop",
        ),
    ),
    (
        ASSIGNED,
        (
            "POST /responses/{response_id}/accept",
            "POST /responses/{response_id}/decline",
            "PUT /responses/{response_id}",
            "POST /responses/{response_id}/quest-result",
            "POST /responses/{response_id}/production",
            "POST /responses/{response_id}/package",
            "POST /responses/{response_id}/items",
            "PUT /responses/{response_id}/items/{row_id}",
            "DELETE /responses/{response_id}/items/{row_id}",
            "POST /quest-requests/{request_id}/accept",
            "POST /quest-requests/{request_id}/answer",
            "POST /quest-requests/{request_id}/read",
            "PUT /quests/{quest_id}",
            "POST /quests/{quest_id}/accept",
            "POST /quests/{quest_id}/read",
            "POST /quests/{quest_id}/requirements",
            "PUT /quests/{quest_id}/requirements/{requirement_id}",
            "DELETE /quests/{quest_id}/requirements/{requirement_id}",
            "POST /quests/{quest_id}/log",
        ),
    ),
    (
        LEAD,
        ("PUT /troupes/{troupe_id}/staff-two-step",),
    ),
    (
        staff(TroupeAction.MANAGE_HOUSE_RULES),
        (
            # Its name and abbreviation are RENAME's, its description EDIT_DESCRIPTION's.
            "PATCH /troupes/{troupe_id}",
            "POST /troupes/{troupe_id}/throw-images/{which}",
            "PUT /troupes/{troupe_id}/throw-images/name",
            "DELETE /troupes/{troupe_id}/throw-images",
            "PUT /troupes/{troupe_id}/game-xp",
            "PUT /troupes/{troupe_id}/item-expiry",
            "PUT /troupes/{troupe_id}/production",
            "PUT /troupes/{troupe_id}/retainer-rules",
            "POST /troupes/{troupe_id}/house-checks",
            "PUT /troupes/{troupe_id}/house-checks/{check_id}",
            "DELETE /troupes/{troupe_id}/house-checks/{check_id}",
            "POST /troupes/{troupe_id}/house-checks/preview",
            "PUT /troupes/{troupe_id}/checks/{key:path}",
            "POST /troupes/{troupe_id}/costs",
            "PUT /troupes/{troupe_id}/costs/{cost_id}",
            "DELETE /troupes/{troupe_id}/costs/{cost_id}",
            "PUT /troupes/{troupe_id}/creation/{category}",
            "DELETE /troupes/{troupe_id}/creation/{category}",
            "POST /troupes/{troupe_id}/allowances",
            "PUT /troupes/{troupe_id}/allowances/{rule_id}",
            "DELETE /troupes/{troupe_id}/allowances/{rule_id}",
            "PUT /troupes/{troupe_id}/starting-blood",
            "PUT /troupes/{troupe_id}/diablerie-flaws",
            "PUT /troupes/{troupe_id}/golconda",
            "PUT /troupes/{troupe_id}/rare-disciplines",
            "PUT /troupes/{troupe_id}/npc-specializations",
            "PUT /troupes/{troupe_id}/stock-npcs",
            "PUT /troupes/{troupe_id}/feeding",
            "PUT /troupes/{troupe_id}/clan-names",
            "PUT /troupes/{troupe_id}/clan-weaknesses",
            "PUT /troupes/{troupe_id}/clan-rarity",
            "PUT /troupes/{troupe_id}/default-bloodlines",
            "PUT /troupes/{troupe_id}/status-ban-clans",
            "PUT /troupes/{troupe_id}/free-changes",
            "POST /troupes/{troupe_id}/house-traits",
            "PUT /troupes/{troupe_id}/house-traits/{house_trait_id}",
            "POST /troupes/{troupe_id}/house-traits/preview",
            "PUT /troupes/{troupe_id}/house-traits/{house_trait_id}/archived",
            "DELETE /troupes/{troupe_id}/house-traits/{house_trait_id}",
            "PUT /troupes/{troupe_id}/book-traits",
            "PUT /troupes/{troupe_id}/discipline-teachers",
            "POST /troupes/{troupe_id}/teacher-rules",
            "PUT /troupes/{troupe_id}/teacher-rules/{rule_id}",
            "DELETE /troupes/{troupe_id}/teacher-rules/{rule_id}",
            "POST /troupes/{troupe_id}/teacher-rules/preview",
            "PUT /troupes/{troupe_id}/influence-lookback",
            "PUT /troupes/{troupe_id}/location-options/{key}",
            "PUT /troupes/{troupe_id}/location-limit",
            "POST /troupes/{troupe_id}/location-qualities",
            "PUT /troupes/{troupe_id}/location-qualities/{quality_id}",
            "PUT /troupes/{troupe_id}/location-qualities/{quality_id}/archived",
            "PUT /troupes/{troupe_id}/specializations/{category}",
            "PUT /troupes/{troupe_id}/languages",
            "PUT /troupes/{troupe_id}/xp-range",
            "PUT /troupes/{troupe_id}/getting-ready",
            "PUT /troupes/{troupe_id}/quest-settings",
            "PUT /troupes/{troupe_id}/backstory-settings",
            "POST /troupes/{troupe_id}/backstory-template",
            "POST /troupes/{troupe_id}/backstory-sets",
            "PATCH /backstory-sets/{set_id}",
            "POST /backstory-sets/{set_id}/questions",
            "PATCH /backstory-questions/{question_id}",
            "POST /troupes/{troupe_id}/written-rules",
            "PUT /troupes/{troupe_id}/written-rules/{rule_id}",
            "DELETE /troupes/{troupe_id}/written-rules/{rule_id}",
            "PUT /troupes/{troupe_id}/written-rules-public",
            "PUT /troupes/{troupe_id}/player-nominations",
            "PUT /troupes/{troupe_id}/remembrances",
            "PUT /troupes/{troupe_id}/blood-bonds",
            "PUT /troupes/{troupe_id}/boon-ledger",
            "PUT /troupes/{troupe_id}/boon-harpy",
            "PUT /troupes/{troupe_id}/boon-ban",
            "PUT /troupes/{troupe_id}/boon-players",
            "PUT /troupes/{troupe_id}/boon-review",
            "PUT /troupes/{troupe_id}/boon-talons-setting",
            "POST /troupes/{troupe_id}/keywords",
            "PUT /troupes/{troupe_id}/keywords/{key}",
            "PUT /troupes/{troupe_id}/keywords/{key}/retired",
            "PUT /troupes/{troupe_id}/keyword-order",
            "DELETE /troupes/{troupe_id}/keywords",
            "POST /troupes/{troupe_id}/settings-share/review",
            "POST /troupes/{troupe_id}/settings-share/apply",
        ),
    ),
    (
        staff(TroupeAction.ARCHIVE),
        ("POST /troupes/{troupe_id}/archive",),
    ),
    (
        staff(TroupeAction.MANAGE_STAFF),
        (
            "PUT /troupes/{troupe_id}/staff",
            "DELETE /troupes/{troupe_id}/staff/{user_id}",
        ),
    ),
    (
        staff(TroupeAction.EDIT_PROFILE),
        (
            "PUT /troupes/{troupe_id}/profile",
            "PUT /troupes/{troupe_id}/profile/public",
            "POST /troupes/{troupe_id}/games",
            "DELETE /troupes/{troupe_id}/games/{game_id}",
            "POST /troupes/{troupe_id}/portrait",
            "PUT /troupes/{troupe_id}/portrait/crop",
            "DELETE /troupes/{troupe_id}/portrait",
            "POST /troupes/{troupe_id}/banner",
            "DELETE /troupes/{troupe_id}/banner",
            "PUT /troupes/{troupe_id}/setting/public",
        ),
    ),
    (
        staff(TroupeAction.RUN_CHECKIN),
        (
            "PUT /troupes/{troupe_id}/games/{game_id}/checkin",
            "DELETE /troupes/{troupe_id}/games/{game_id}/checkin",
            "PUT /troupes/{troupe_id}/games/{game_id}/venue",
            "PUT /troupes/{troupe_id}/games/{game_id}/content-warnings",
            "POST /troupes/{troupe_id}/games/{game_id}/venue/give",
            "DELETE /troupes/{troupe_id}/games/{game_id}/attendance/{character_id}",
        ),
    ),
    (
        staff(TroupeAction.AWARD_XP),
        (
            "POST /troupes/{troupe_id}/games/{game_id}/xp",
            "POST /troupes/{troupe_id}/xp-awards",
        ),
    ),
    (
        staff(TroupeAction.MANAGE_NPCS, of="npc"),
        (
            "POST /characters/{character_id}/archive",
            "POST /characters/{character_id}/unarchive",
            "PUT /characters/{character_id}/npc/stock",
            "PUT /characters/{character_id}/npc/stock/items/{item_id}",
            "PUT /characters/{character_id}/npc/numbers",
            "POST /characters/{character_id}/npc/sheeted",
            "PUT /characters/{character_id}/npc/ratings",
            "PUT /characters/{character_id}/npc/detail",
            "PUT /characters/{character_id}/npc/picks",
            "POST /characters/{character_id}/npc/picks/off",
            "POST /characters/{character_id}/npc/picks/refit",
            "POST /characters/{character_id}/in-character",
            "PUT /in-character-messages/{message_id}",
            "DELETE /in-character-messages/{message_id}",
        ),
    ),
    (
        staff(TroupeAction.AWARD_XP, of="pc"),
        (
            # Its player too, for XP they entered themself.
            "POST /characters/{character_id}/xp/{entry_id}/correction",
            "POST /characters/{character_id}/xp",
            "POST /characters/{character_id}/xp/debt",
        ),
    ),
    (
        staff(TroupeAction.APPROVE_CHANGES, of="pc"),
        (
            "POST /characters/{character_id}/give",
            "POST /characters/{character_id}/diablerie",
            "DELETE /characters/{character_id}/retainers/{retainer_id}/neglected",
            "POST /characters/{character_id}/house-traits",
            "POST /characters/{character_id}/house-traits/{house_trait_id}/remove",
            "POST /characters/{character_id}/backstory/feedback",
            "POST /characters/{character_id}/backstory/approve",
            # Not its own player, though they are its troupe's staff.
            "POST /characters/{character_id}/teaching",
            "POST /characters/{character_id}/teaching/{teaching_id}/end",
        ),
    ),
    (
        staff(TroupeAction.APPROVE_CHANGES),
        (
            "POST /approvals/{approval_id}/approve",
            "POST /approvals/{approval_id}/decline",
        ),
    ),
    (
        staff(TroupeAction.MANAGE_EQUIPMENT),
        (
            "POST /troupes/{troupe_id}/equipment",
            "POST /troupes/{troupe_id}/equipment/templates",
            "DELETE /troupes/{troupe_id}/equipment/templates/{template_id}",
            "PUT /troupes/{troupe_id}/equipment/{item_id}",
            "POST /troupes/{troupe_id}/equipment/{item_id}/restore",
            "POST /troupes/{troupe_id}/equipment/{item_id}/take-back",
        ),
    ),
    (
        staff(TroupeAction.MANAGE_CYCLES),
        (
            "POST /troupes/{troupe_id}/cycles",
            "PATCH /cycles/{cycle_id}",
            "PUT /cycles/{cycle_id}/questions",
            "POST /cycles/{cycle_id}/open",
            "POST /cycles/{cycle_id}/close",
            "POST /cycles/{cycle_id}/participants",
            "DELETE /cycles/{cycle_id}/participants/{participant_id}",
            "POST /cycles/{cycle_id}/participants/{participant_id}/accept-late",
            "POST /cycles/{cycle_id}/reminders",
            "PUT /cycles/{cycle_id}/feeding/clans/{clan}",
            "POST /cycles/{cycle_id}/rack",
            "PUT /cycles/{cycle_id}/rack/{card_id}",
            "DELETE /cycles/{cycle_id}/rack/{card_id}",
            "POST /cycles/{cycle_id}/complete",
            "POST /nominations/{nomination_id}/remove",
            "POST /nominations/{nomination_id}/restore",
            "PUT /nominations/{nomination_id}/star",
            "PUT /nominations/{nomination_id}/text",
            "POST /cycles/{cycle_id}/nominations/publish",
            "POST /projects/{project_id}/confirm",
            "POST /projects/{project_id}/quest-request",
            "POST /projects/{project_id}/sheet-changed",
        ),
    ),
    (
        staff(TroupeAction.ADJUST_ALLOWANCES),
        (
            "POST /cycles/{cycle_id}/participants/{participant_id}/adjustments",
            "PUT /cycles/{cycle_id}/participants/{participant_id}/upkeep-waivers",
            "POST /cycles/{cycle_id}/participants/{participant_id}/feeding-adjustments",
            "PUT /cycles/{cycle_id}/participants/{participant_id}/feeding-numbers",
            "POST /responses/{response_id}/effects",
            "DELETE /responses/{response_id}/effects/{effect_id}",
        ),
    ),
    (
        staff(TroupeAction.ASSIGN_RESPONSES),
        (
            "PUT /cycles/{cycle_id}/participants/{participant_id}/feeding-answer",
            "PUT /responses/{response_id}/assignment",
            "PUT /cycles/{cycle_id}/responses/assignment",
            "PUT /responses/{response_id}/named-link",
            "PUT /responses/{response_id}/not-against",
            "PUT /responses/{response_id}/pairing",
            "PUT /responses/{response_id}/investigation",
            "DELETE /responses/{response_id}/investigation",
            "POST /responses/{response_id}/identity-test",
            "DELETE /responses/{response_id}/identity-test",
            "POST /cycles/{cycle_id}/google-doc",
        ),
    ),
    (
        staff(TroupeAction.MANAGE_LOCATIONS),
        (
            "POST /troupes/{troupe_id}/feeding-territories",
            "PUT /troupes/{troupe_id}/feeding-territories/{territory_id}",
            "DELETE /troupes/{troupe_id}/feeding-territories/{territory_id}",
            "POST /troupes/{troupe_id}/feeding-territories/{territory_id}/restore",
            "POST /troupes/{troupe_id}/feeding-territories/{territory_id}/holders",
            "PUT /troupes/{troupe_id}/feeding-territories/{territory_id}/holders/{period_id}",
            "DELETE /troupes/{troupe_id}/feeding-territories/{territory_id}/holders/{period_id}",
            "POST /locations/{location_id}/holders",
            "PUT /locations/{location_id}/holders/{period_id}",
            "DELETE /locations/{location_id}/holders/{period_id}",
            "POST /troupes/{troupe_id}/locations",
            "PATCH /locations/{location_id}",
            "DELETE /locations/{location_id}",
            "POST /locations/{location_id}/picture",
            "DELETE /locations/{location_id}/picture",
            "POST /locations/{location_id}/breaches",
            "POST /locations/{location_id}/breaches/{breach_id}/punished",
            "POST /locations/{location_id}/breaches/{breach_id}/unpunished",
            "PUT /quest-requests/{request_id}/location",
            "POST /locations/{location_id}/quest-plan",
            "POST /troupes/{troupe_id}/location-quests",
            "POST /locations/{location_id}/negatives/remove",
            "POST /locations/{location_id}/forfeit",
            "POST /troupes/{troupe_id}/world-maps/areas",
            "POST /troupes/{troupe_id}/world-maps/areas/{area_id}/refresh",
        ),
    ),
    (
        staff(TroupeAction.MANAGE_RANDOM_TABLES),
        ("PUT /troupes/{troupe_id}/random-tables",),
    ),
    (
        staff(TroupeAction.ANSWER_ASSIGNED_RESPONSES),
        ("POST /troupes/{troupe_id}/random-tables/{name}/roll",),
    ),
    (
        staff(TroupeAction.DELIVER_RESPONSES),
        (
            "POST /cycles/{cycle_id}/deliver",
            "POST /cycles/{cycle_id}/send-test-only",
            "POST /deliveries/{delivery_id}/retry",
            "POST /deliveries/{delivery_id}/mark-sent",
        ),
    ),
    (
        staff(TroupeAction.ADJUST_ALLOWANCES, of="pc"),
        (
            "POST /characters/{character_id}/background-changes",
            "POST /characters/{character_id}/background-changes/{change_id}/give-back",
        ),
    ),
    (
        staff(TroupeAction.VIEW_MEMBER_CHARACTERS),
        (
            "POST /troupes/{troupe_id}/characters/search",
            "POST /conversations/{conversation_id}/fix",
            "POST /letters/{letter_id}/hold",
            "POST /letters/{letter_id}/release",
            "POST /letters/{letter_id}/stop",
            "POST /letters/{letter_id}/deliver",
            "POST /letters/{letter_id}/break-seal",
            "POST /letters/{letter_id}/waylay",
            "PUT /letters/{letter_id}/hidden",
            "POST /letters/{letter_id}/end",
            "PUT /letters/{letter_id}/secret-readers/{character_id}",
            "DELETE /letters/{letter_id}/secret-readers/{character_id}",
            "POST /troupes/{troupe_id}/letters/deliver",
            "POST /troupes/{troupe_id}/letters/extra",
            "POST /conversations/{conversation_id}/close",
            "POST /conversations/{conversation_id}/keep-open",
            "POST /conversations/{conversation_id}/reopen",
            "POST /troupes/{troupe_id}/conversations/histories/exports",
            "PUT /conversations/{conversation_id}/messages/{message_id}/hidden",
        ),
    ),
    (
        staff(TroupeAction.MANAGE_NPCS),
        (
            "POST /troupes/{troupe_id}/quick-npcs/{character_id}/keep",
            "POST /troupes/{troupe_id}/npcs",
            "POST /troupes/{troupe_id}/npcs/pasted/review",
            "POST /troupes/{troupe_id}/npcs/pasted",
            "PUT /troupes/{troupe_id}/npcs/{character_id}/whos-who",
            "POST /troupes/{troupe_id}/character-imports/review",
            "POST /troupes/{troupe_id}/character-imports",
        ),
    ),
    (
        staff(TroupeAction.MANAGE_NPCS, of="pc"),
        (
            "POST /characters/{character_id}/npc-copy",
            "POST /characters/{character_id}/retire-as-npc",
        ),
    ),
    (
        staff(TroupeAction.MANAGE_TITLES),
        (
            "POST /troupes/{troupe_id}/titles",
            "PUT /troupes/{troupe_id}/titles/{name}",
            "PUT /troupes/{troupe_id}/titles/{name}/one-holder",
            "DELETE /troupes/{troupe_id}/titles/{name}",
            "PUT /troupes/{troupe_id}/characters/{character_id}/titles",
            "PUT /troupes/{troupe_id}/seats",
            "PUT /troupes/{troupe_id}/court-order",
            "PUT /troupes/{troupe_id}/court-history/{holding_id}/in-game",
        ),
    ),
    (
        staff(TroupeAction.CHANGE_STATUS, of="pc"),
        (
            "POST /characters/{character_id}/status/resolve",
            "PUT /characters/{character_id}/status/bans",
            "POST /characters/{character_id}/status/suppress",
            "POST /characters/{character_id}/status/suppressions/{suppression_id}/lift",
            "PUT /characters/{character_id}/status/sect-dates",
            "POST /characters/{character_id}/status/lost-patronage",
        ),
    ),
    (
        staff(TroupeAction.MANAGE_CONDITIONS, of="pc"),
        (
            "POST /characters/{character_id}/conditions",
            "POST /characters/{character_id}/conditions/{condition_id}/end",
        ),
    ),
    (
        staff(TroupeAction.MANAGE_INFLUENCE_LOG),
        (
            "POST /troupes/{troupe_id}/influence-log",
            "PUT /influence-entries/{entry_id}",
            "DELETE /influence-entries/{entry_id}",
            "POST /influence-entries/{entry_id}/merge",
            "POST /responses/{response_id}/influence-entry",
            "DELETE /responses/{response_id}/influence-entry",
            "POST /influence-entries/{entry_id}/resolution",
            "POST /troupes/{troupe_id}/influence-blocks",
            "DELETE /influence-effects/{effect_id}",
            "POST /responses/{response_id}/discovery-block",
            "DELETE /responses/{response_id}/discovery-block",
            "DELETE /influence-blocks/{block_id}",
            "POST /cycles/{cycle_id}/npc-influence",
        ),
    ),
    (
        staff(TroupeAction.MANAGE_SHARED_BACKGROUNDS),
        (
            "POST /troupes/{troupe_id}/shared-backgrounds",
            "PATCH /shared-backgrounds/{shared_id}",
            "DELETE /shared-backgrounds/{shared_id}",
        ),
    ),
    (
        staff(TroupeAction.MANAGE_QUESTS),
        (
            "POST /quests/{quest_id}/scenarios/{number}/resources",
            "PUT /quest-requests/{request_id}/assignment",
            "POST /troupes/{troupe_id}/quests",
            "PUT /quests/{quest_id}/assignment",
            "PUT /quests/{quest_id}/tags",
            "POST /quests/{quest_id}/requirements/{requirement_id}/met",
            "DELETE /quests/{quest_id}/requirements/{requirement_id}/met",
            "POST /quests/{quest_id}/send",
            "POST /quests/{quest_id}/members",
            "DELETE /quests/{quest_id}/members/{character_id}",
            "POST /quests/{quest_id}/scenarios/{number}/result",
            "POST /quests/{quest_id}/scenarios/{number}/run",
            "POST /quests/{quest_id}/close",
            "PUT /quests/{quest_id}/tale",
        ),
    ),
    # An area or a pin, also a player whose character may edit that domain
    # (horatio.domain_editors) or place that location.
    (
        staff(TroupeAction.MANAGE_MAPS),
        (
            "POST /troupes/{troupe_id}/maps",
            "PUT /troupes/{troupe_id}/maps/order",
            "PATCH /maps/{map_id}",
            "DELETE /maps/{map_id}",
            "POST /maps/{map_id}/image",
            "POST /maps/{map_id}/areas",
            "PATCH /maps/{map_id}/areas/{area_id}",
            "DELETE /maps/{map_id}/areas/{area_id}",
            "POST /maps/{map_id}/pins",
            "PATCH /maps/{map_id}/pins/{pin_id}",
            "DELETE /maps/{map_id}/pins/{pin_id}",
            "POST /maps/{map_id}/pins/{pin_id}/picture",
            "DELETE /maps/{map_id}/pins/{pin_id}/picture",
            "PUT /maps/{map_id}/areas/{area_id}/editors/{character_id}",
            "DELETE /maps/{map_id}/areas/{area_id}/editors/{character_id}",
            "POST /maps/{map_id}/areas/{area_id}/borders",
            "PUT /maps/{map_id}/areas/{area_id}/borders/{period_id}",
            "DELETE /maps/{map_id}/areas/{area_id}/borders/{period_id}",
            "PUT /troupes/{troupe_id}/clan-colours",
            "PUT /troupes/{troupe_id}/sect-colours",
            "POST /locations/{location_id}/placement/from-address",
        ),
    ),
    (
        staff(TroupeAction.MANAGE_CONNECTORS),
        (
            "PUT /troupes/{troupe_id}/connectors/{kind}",
            "POST /troupes/{troupe_id}/discord/invite",
            "POST /troupes/{troupe_id}/discord/servers/invite",
            "PUT /troupes/{troupe_id}/discord/servers",
            "DELETE /troupes/{troupe_id}/discord/servers/{guild_id}",
            "DELETE /troupes/{troupe_id}/discord",
            "PUT /troupes/{troupe_id}/discord/managed",
            "POST /troupes/{troupe_id}/discord/characters/{character_id}/channel",
            "POST /troupes/{troupe_id}/discord/characters/{character_id}/match",
            "POST /troupes/{troupe_id}/discord/channels",
            "POST /troupes/{troupe_id}/discord/check",
            "POST /troupes/{troupe_id}/discord/characters/{character_id}/fix",
            "PUT /troupes/{troupe_id}/discord/emoji",
            "POST /troupes/{troupe_id}/discord/emoji/push",
            "PUT /troupes/{troupe_id}/in-character-channel",
            "PUT /troupes/{troupe_id}/post-channels",
            "POST /troupes/{troupe_id}/google-drive/connect",
            "PUT /troupes/{troupe_id}/google-drive/folder",
            "DELETE /troupes/{troupe_id}/google-drive",
        ),
    ),
    (
        staff(TroupeAction.MANAGE_CONVERSATIONS, of="pc"),
        ("PUT /characters/{character_id}/conversations/limits",),
    ),
    (
        staff(TroupeAction.MANAGE_CONVERSATIONS),
        (
            "POST /conversations/{conversation_id}/approve",
            "POST /conversations/{conversation_id}/refuse",
            "PUT /troupes/{troupe_id}/conversations/settings",
            "POST /letters/{letter_id}/approve",
            "POST /letters/{letter_id}/refuse",
            "PUT /troupes/{troupe_id}/letters/settings",
            "PUT /troupes/{troupe_id}/between-characters/stopped/{user_id}",
            "DELETE /troupes/{troupe_id}/between-characters/stopped/{user_id}",
        ),
    ),
    (
        staff(TroupeAction.ANSWER_REQUESTS),
        (
            "POST /requests/{request_id}/claim",
            "POST /requests/{request_id}/close",
        ),
    ),
    (
        staff(TroupeAction.HAND_ON_REQUESTS),
        ("POST /requests/{request_id}/hand",),
    ),
    (
        staff(TroupeAction.VIEW_MEMBER_CHARACTERS, of="pc"),
        ("PUT /characters/{character_id}/visible-note",),
    ),
    (
        staff(TroupeAction.RESET_GAMES),
        ("POST /troupes/{troupe_id}/play/reset",),
    ),
    (
        staff(TroupeAction.GIVE_NPCS, of="npc"),
        (
            "POST /characters/{character_id}/give-to-player",
            "POST /characters/{character_id}/claim-link",
            "DELETE /characters/{character_id}/claim-link",
        ),
    ),
    (
        staff(TroupeAction.ASSIGN_NPCS),
        (
            "POST /troupes/{troupe_id}/npc-assignments",
            "POST /troupes/{troupe_id}/npc-assignments/take-back",
        ),
    ),
    (
        staff(TroupeAction.RUN_SCENES),
        (
            "POST /troupes/{troupe_id}/scenes",
            "PATCH /troupes/{troupe_id}/scenes/{scene_id}",
            "DELETE /troupes/{troupe_id}/scenes/{scene_id}",
            "PUT /troupes/{troupe_id}/scenes/{scene_id}/tags",
            "PUT /troupes/{troupe_id}/scenes/{scene_id}/tactics",
            "PUT /troupes/{troupe_id}/stat-blocks/{character_id}/lines",
            "DELETE /troupes/{troupe_id}/stat-blocks/{character_id}/lines",
            "PUT /troupes/{troupe_id}/scenes/{scene_id}/characters/{character_id}",
            "POST /troupes/{troupe_id}/scenes/{scene_id}/quick-npcs",
            "DELETE /troupes/{troupe_id}/scenes/{scene_id}/characters/{character_id}",
            "POST /troupes/{troupe_id}/scenes/{scene_id}/fight",
            "DELETE /troupes/{troupe_id}/scenes/{scene_id}/fight",
            "POST /troupes/{troupe_id}/scenes/{scene_id}/fight/next",
            "PATCH /troupes/{troupe_id}/scenes/{scene_id}/fight/cards/{character_id}",
        ),
    ),
    (
        staff(TroupeAction.CHANGE_ANY_SCENE),
        ("DELETE /troupes/{troupe_id}/scenes",),
    ),
    (
        staff(TroupeAction.WRITE_SETTING),
        (
            "PUT /troupes/{troupe_id}/setting",
            "POST /troupes/{troupe_id}/setting/entries",
            "PUT /troupes/{troupe_id}/setting/entries/{entry_id}",
            "DELETE /troupes/{troupe_id}/setting/entries/{entry_id}",
            "PUT /troupes/{troupe_id}/setting/order",
            "POST /troupes/{troupe_id}/story-bible/notes",
            "PUT /troupes/{troupe_id}/story-bible/notes/{note_id}",
            "DELETE /troupes/{troupe_id}/story-bible/notes/{note_id}",
            "PUT /troupes/{troupe_id}/story-bible/order",
        ),
    ),
    (
        staff(TroupeAction.MANAGE_CYCLES, of="pc"),
        ("POST /characters/{character_id}/remembrances/open",),
    ),
    (
        staff(TroupeAction.MANAGE_BONDS),
        (
            "POST /troupes/{troupe_id}/bonds/known",
            "POST /troupes/{troupe_id}/bonds/drinks",
            "POST /troupes/{troupe_id}/bonds/{bond_id}/drinks",
            "POST /troupes/{troupe_id}/bonds/{bond_id}/meetings",
            "POST /troupes/{troupe_id}/bonds/{bond_id}/confirm-change",
            "POST /troupes/{troupe_id}/bonds",
            "POST /troupes/{troupe_id}/bonds/{bond_id}/break",
            "PUT /troupes/{troupe_id}/bonds/{bond_id}/known",
            "PUT /troupes/{troupe_id}/bonds/{bond_id}/fade",
            "POST /troupes/{troupe_id}/bonds/{bond_id}/clear-kept",
            "PATCH /troupes/{troupe_id}/bonds/{bond_id}/entries/{entry_id}",
            "POST /troupes/{troupe_id}/bonds/{bond_id}/entries/{entry_id}/remove",
            "POST /troupes/{troupe_id}/bonds/reports/{report_id}/decide",
            "POST /troupes/{troupe_id}/vaulderies",
            "POST /troupes/{troupe_id}/vaulderies/{vaulderie_id}/decide",
            "POST /troupes/{troupe_id}/vaulderies/{vaulderie_id}/remove",
            "POST /troupes/{troupe_id}/vinculum/ties",
            "POST /troupes/{troupe_id}/vinculum/ties/{tie_id}/remove",
        ),
    ),
    # The Harpy, and those it gives access, too, as far as the troupe lets them
    # (horatio.boon_harpy, horatio.boon_talons); and `boon-reports-told` is each staff
    # member's own choice, so not the custodian's.
    (
        staff(TroupeAction.MANAGE_BOONS),
        (
            "POST /troupes/{troupe_id}/boons",
            "PATCH /troupes/{troupe_id}/boons/{boon_id}",
            "POST /troupes/{troupe_id}/boons/{boon_id}/trade",
            "POST /troupes/{troupe_id}/boons/{boon_id}/pass-on",
            "POST /troupes/{troupe_id}/boons/{boon_id}/settle",
            "POST /troupes/{troupe_id}/boons/{boon_id}/void",
            "POST /troupes/{troupe_id}/boons/{boon_id}/reopen",
            "POST /troupes/{troupe_id}/boon-audits",
            "POST /troupes/{troupe_id}/boon-audits/{audit_id}/give",
            "POST /troupes/{troupe_id}/boons/{boon_id}/gallant",
            "PUT /troupes/{troupe_id}/boon-reports-told",
            "PUT /troupes/{troupe_id}/boon-auto-accept",
            "POST /troupes/{troupe_id}/boons/{boon_id}/accept",
            "POST /troupes/{troupe_id}/boons/accept",
            "POST /troupes/{troupe_id}/boons/{boon_id}/reject",
            "POST /troupes/{troupe_id}/boons/{boon_id}/flags",
            "POST /troupes/{troupe_id}/boon-flags/{flag_id}/clear",
            "POST /troupes/{troupe_id}/boons/{boon_id}/link",
            "POST /troupes/{troupe_id}/boonbreakers",
            "POST /troupes/{troupe_id}/boonbreakers/{mark_id}/appeals",
            "POST /troupes/{troupe_id}/boons/{boon_id}/status-loss",
            "PUT /troupes/{troupe_id}/boon-weights",
            "PUT /troupes/{troupe_id}/boon-talons/{character_id}",
            "DELETE /troupes/{troupe_id}/boon-talons/{character_id}",
        ),
    ),
    (
        staff(TroupeAction.MANAGE_BOONS, of="pc"),
        ("POST /characters/{character_id}/apology-boon",),
    ),
    (
        staff(TroupeAction.APPROVE_CHANGES, of="ghoul"),
        (
            "POST /characters/{character_id}/embrace/plan",
            "POST /characters/{character_id}/embrace",
            "POST /characters/{character_id}/embrace/died",
        ),
    ),
    (
        staff(TroupeAction.PROPOSE_NEWS),
        (
            # News only: an announcement needs WRITE_POSTS.
            "POST /troupes/{troupe_id}/posts",
            # Reading the map first: 404 to those outside the troupe.
            "POST /maps/{map_id}/story-address",
        ),
    ),
    (
        staff(TroupeAction.WRITE_POSTS),
        (
            # A narrator too, for news they proposed, until it is accepted.
            "PUT /posts/{post_id}",
            "POST /posts/{post_id}/unpin",
            "POST /posts/{post_id}/accept",
            "POST /posts/{post_id}/schedule",
            "POST /posts/{post_id}/unschedule",
            "POST /posts/{post_id}/publish",
            "POST /posts/{post_id}/unpublish",
            "POST /posts/{post_id}/decline",
            "POST /posts/{post_id}/duplicate",
            "DELETE /posts/{post_id}",
            "POST /posts/{post_id}/picture",
            "DELETE /posts/{post_id}/picture",
            "POST /posts/{post_id}/discord/retry",
            "POST /posts/{post_id}/discord/mark-sent",
            "POST /troupes/{troupe_id}/agencies",
            "PUT /agencies/{agency_id}",
            "POST /agencies/{agency_id}/retire",
            "POST /agencies/{agency_id}/restore",
            "POST /agencies/{agency_id}/picture",
            "DELETE /agencies/{agency_id}/picture",
            "POST /agencies/{agency_id}/portrait",
            "PUT /agencies/{agency_id}/portrait/crop",
            "DELETE /agencies/{agency_id}/portrait",
        ),
    ),
)

# Each route once; tests/test_route_access.py checks none is listed under two policies.
LISTED = [route for _, routes in GROUPS for route in routes]
ACCESS: dict[str, Policy] = {route: policy for policy, routes in GROUPS for route in routes}
