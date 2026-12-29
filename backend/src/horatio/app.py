import asyncio
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from pathlib import Path, PurePosixPath

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse

from horatio import (
    content_security,
    delivery,
    link_previews,
    location_pictures,
    map_placement,
    map_tile_upkeep,
    map_tiles,
    nul_text,
    secret_links,
)
from horatio.api import (
    account_merges,
    account_security,
    appearance,
    approvals,
    audit,
    auth,
    backstories,
    backups,
    badges,
    blog,
    blog_authors,
    blog_public,
    blog_tags,
    bond_web,
    bonds,
    book_traits,
    boon_audits,
    boon_changes,
    boon_export,
    boon_gallant,
    boon_imports,
    boon_reports_told,
    boon_reviews,
    boon_settings,
    boon_standings,
    boon_statistics,
    boon_status,
    boon_talons,
    boonbreakers,
    boons,
    builds,
    calendar,
    cart,
    character_backup,
    character_log,
    character_moves,
    character_titles,
    characters,
    checkin,
    chronicle,
    clan_logos,
    conditions,
    connectors,
    conversation_history,
    conversation_messages,
    conversations,
    court,
    creation,
    custodian_access,
    cycle_archive,
    dark_pack,
    discord,
    discord_account,
    discord_confirm,
    discord_interactions,
    discord_sign_in,
    downtime_effects,
    downtimes,
    email_changes,
    embrace,
    equipment,
    feeding,
    free_changes,
    game_requests,
    game_xp,
    games,
    google_drive,
    havens,
    house_checks,
    house_rules,
    house_traits,
    in_character,
    influence_charts,
    influence_effects,
    influence_history,
    influence_log,
    influence_lookups,
    jyhad_card,
    keywords,
    letters,
    lines_veils,
    location_quests,
    locations,
    map_news,
    map_past,
    maps,
    membership,
    motif_tags,
    nominations,
    notification_settings,
    notifications,
    npc_assignments,
    npc_gifts,
    npc_influence,
    npcs,
    pasted_npcs,
    pictures,
    place_history,
    placement,
    play,
    play_boons,
    play_others,
    players,
    posts,
    power_choices,
    preferences,
    printing,
    projects,
    public_pictures,
    public_troupes,
    quests,
    recent_tabs,
    remembrances,
    responses,
    retainer_rules,
    retainers,
    roster,
    rules,
    scenes,
    search,
    sect_status,
    setting_style,
    setup,
    shared_backgrounds,
    sharing,
    sheets,
    sire_lines,
    site_email,
    site_services,
    specializations,
    stat_blocks,
    story_bible,
    suspensions,
    system,
    targets,
    teachers,
    throttled,
    throw_images,
    titles,
    tools,
    trait_exceptions,
    troupe_equipment,
    troupe_profiles,
    troupe_requests,
    troupe_settings_share,
    troupes,
    two_step,
    unsubscribe,
    viewing,
    vinculum,
    vtes_symbols,
    waiting,
    whos_who,
    world_maps,
    written_rules,
    xp_awards,
    xp_plans,
    xp_range,
    yorick_imports,
)
from horatio.api import location_pictures as location_picture_routes
from horatio.auth import custodian_access as access_on
from horatio.auth.deps import DbSession
from horatio.auth.two_step import two_step_first
from horatio.auth.viewing import read_only_while_viewing
from horatio.config import get_settings
from horatio.db import answered


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Run the delivery worker alongside the API (horatio.delivery), and apart from it
    its slow round, for long jobs such as closing conversations, and its maintenance."""
    interval = get_settings().delivery_interval
    maintenance = get_settings().maintenance_interval
    workers = (
        [
            asyncio.create_task(delivery.send_forever(interval)),
            asyncio.create_task(delivery.slow_forever(max(interval, 60))),
        ]
        if interval > 0
        else []
    )
    if interval > 0 and maintenance > 0:
        workers.append(asyncio.create_task(delivery.maintain_forever(maintenance)))
    # World maps' tiles a restart left half taken (horatio.map_tiles).
    try:
        await asyncio.to_thread(map_tiles.resume)
    except Exception:
        logging.getLogger(__name__).exception("Taking up world maps' tiles again")
    # Clearing out and refreshing world maps' tiles, now and daily (horatio.map_tile_upkeep).
    workers.append(asyncio.create_task(map_tile_upkeep.upkeep_forever()))
    # Locations' pictures no location has any more, now and daily (horatio.location_pictures).
    workers.append(asyncio.create_task(location_pictures.tidy_forever()))
    # Addresses a restart left waiting to be placed on world maps (horatio.map_placement).
    try:
        await asyncio.to_thread(map_placement.resume)
    except Exception:
        logging.getLogger(__name__).exception("Placing addresses left waiting")
    yield
    for worker in workers:
        worker.cancel()


app = FastAPI(title="Horatio", lifespan=lifespan)

SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
CSRF_HEADER = "X-Horatio"
# Called by another service, not a browser: Discord's interactions, which carry its
# signature instead (horatio.api.discord_interactions).
NOT_FROM_BROWSERS = {"/api/discord/interactions"}


@app.middleware("http")
async def require_csrf_header(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    """Refuse state-changing requests that lack the `X-Horatio` header.

    Sign-in is a cookie, so a page on another site could otherwise make a
    signed-in player's browser send requests here. Browsers will not add a
    custom header to a cross-site request without CORS permission, which this
    API never grants, so requiring one blocks that. SameSite=Lax cookies are a
    second line of defence. Discord's interactions (`NOT_FROM_BROWSERS`) carry no
    cookie, and are let in by Discord's signature alone.
    """
    if (
        request.method not in SAFE_METHODS
        and CSRF_HEADER not in request.headers
        and request.url.path not in NOT_FROM_BROWSERS
    ):
        return JSONResponse({"detail": f"Missing the {CSRF_HEADER} header."}, status_code=403)
    return await call_next(request)


@app.middleware("http")
async def refuse_nul(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    """Refuse a request with a NUL character in its path, query or JSON body (#1294).

    PostgreSQL text can't hold one, so it would otherwise fail with a 500 wherever the
    text was saved. A JSON string can only carry it escaped, as `\\u0000`, so the body
    is read for that only when the escape is in it. A form's text is refused by a
    dependency of every API route (horatio.nul_text.refuse_in_form), which reads the
    form FastAPI has read; a file's bytes may hold anything, so an upload isn't looked
    at here.
    """
    refused = JSONResponse({"detail": nul_text.REFUSED}, status_code=422)
    if nul_text.NUL in request.scope["path"] or any(
        nul_text.NUL in key or nul_text.NUL in value
        for key, value in request.query_params.multi_items()
    ):
        return refused
    content_type = request.headers.get("content-type", "")
    json_body = request.method not in SAFE_METHODS and (not content_type or "json" in content_type)
    # JSON that can't be read is FastAPI's to refuse as it reads it.
    if json_body and nul_text.json_holds_nul(await request.body()):
        return refused
    return await call_next(request)


# Sent on every answer (horatio.app.send_security_headers). In production nginx sends
# the same, on its own error pages too (deploy/nginx-horatio.conf.j2).
# - No other site may show Horatio in a frame (issue #1061): a deceptive page laid over
#   it could trick a signed-in player into clicking a real button. Nothing in Horatio
#   frames its own pages; the email design's preview is a sandboxed srcdoc, which
#   these don't touch.
# - A page loads and runs only what horatio.content_security lists (issue #1563), and
#   nothing is run as a script that wasn't sent as one.
# - No page tells anyone, Horatio included, the address it was opened at (issue
#   #1060): a reset, claim, unsubscribe or calendar link's address is its secret
#   (horatio.secret_links), and the browser would otherwise send it as the Referer of
#   the page's every request.
SECURITY_HEADERS = {
    "Content-Security-Policy": content_security.POLICY,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
}


API_DOCS_POLICIES = content_security.api_docs_policies(app)


@app.middleware("http")
async def send_security_headers(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    """Add SECURITY_HEADERS to every answer: the app's pages, the API, and its errors.

    Added after the CSRF check, so it wraps it and that refusal carries them too. An
    answer that set a policy of its own keeps it: index.html, whose inline scripts are
    let in, and an SVG, which may do nothing at all.
    """
    response = await call_next(request)
    if request.url.path in API_DOCS_POLICIES:
        response.headers["Content-Security-Policy"] = API_DOCS_POLICIES[request.url.path]
    for name, value in SECURITY_HEADERS.items():
        response.headers.setdefault(name, value)
    return response


@app.middleware("http")
async def offer_custodian_access(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    """Mark a refusal that custodian access would have let through, so the app offers
    the custodian to switch it on (horatio.auth.custodian_access)."""
    response = await call_next(request)
    if response.status_code in (403, 404) and access_on.wanted(request):
        response.headers[access_on.HEADER] = "needed"
    return response


# uvicorn logs every request's path, and production keeps its logs in Cloud Logging.
logging.getLogger("uvicorn.access").addFilter(secret_links.RedactSecrets())


# While the custodian views as someone, nothing changes (horatio.auth.viewing). Someone
# who must set up two-step sign-in does that first (horatio.auth.two_step). A use of
# custodian access moves its end on once answered (horatio.auth.custodian_access). A
# form with a NUL in its text is refused (horatio.nul_text).
api = APIRouter(
    dependencies=[
        Depends(nul_text.refuse_in_form),
        Depends(read_only_while_viewing),
        Depends(two_step_first),
        # Entered before `kept`, so left after it, which still uses the session.
        Depends(answered, scope="function"),
        Depends(access_on.kept, scope="function"),
    ],
)
for module in (
    auth,
    troupes,
    troupe_profiles,
    throw_images,
    games,
    checkin,
    game_xp,
    calendar,
    characters,
    clan_logos,
    dark_pack,
    creation,
    custodian_access,
    sheets,
    power_choices,
    cart,
    xp_plans,
    trait_exceptions,
    embrace,
    membership,
    approvals,
    rules,
    equipment,
    troupe_equipment,
    downtimes,
    feeding,
    responses,
    downtime_effects,
    roster,
    builds,
    character_log,
    audit,
    printing,
    pictures,
    public_pictures,
    npcs,
    pasted_npcs,
    retainer_rules,
    retainers,
    titles,
    character_titles,
    sect_status,
    conditions,
    notifications,
    notification_settings,
    house_checks,
    house_rules,
    free_changes,
    house_traits,
    book_traits,
    teachers,
    influence_log,
    influence_charts,
    influence_effects,
    influence_history,
    influence_lookups,
    npc_influence,
    shared_backgrounds,
    sire_lines,
    locations,
    location_quests,
    location_picture_routes,
    havens,
    maps,
    map_news,
    map_past,
    place_history,
    placement,
    specializations,
    connectors,
    discord,
    discord_account,
    discord_confirm,
    discord_sign_in,
    discord_interactions,
    conversations,
    letters,
    conversation_history,
    conversation_messages,
    players,
    game_requests,
    lines_veils,
    email_changes,
    suspensions,
    backups,
    badges,
    troupe_requests,
    xp_awards,
    xp_range,
    preferences,
    unsubscribe,
    system,
    appearance,
    play,
    play_others,
    character_moves,
    npc_gifts,
    npc_assignments,
    in_character,
    account_merges,
    scenes,
    stat_blocks,
    waiting,
    setup,
    viewing,
    whos_who,
    quests,
    backstories,
    setting_style,
    motif_tags,
    site_services,
    site_email,
    written_rules,
    nominations,
    remembrances,
    bonds,
    vinculum,
    bond_web,
    boon_settings,
    boons,
    boon_changes,
    play_boons,
    boon_audits,
    boon_export,
    boon_gallant,
    boon_reports_told,
    boon_reviews,
    boonbreakers,
    boon_standings,
    boon_statistics,
    boon_status,
    boon_talons,
    court,
    chronicle,
    story_bible,
    recent_tabs,
    posts,
    blog,
    blog_public,
    blog_tags,
    targets,
    projects,
    keywords,
    troupe_settings_share,
    character_backup,
    yorick_imports,
    boon_imports,
    tools,
    throttled,
    two_step,
    account_security,
    vtes_symbols,
    jyhad_card,
    search,
    blog_authors,
    public_troupes,
    cycle_archive,
    google_drive,
    world_maps,
):
    api.include_router(module.router)
# The signed-in person's choice of throw pictures (#671), beside the troupe's own.
api.include_router(throw_images.mine_router)
api.include_router(setting_style.presets_router)
# A troupe asking two-step sign-in of its staff (#1057), beside its staff.
api.include_router(two_step.troupe_router)


app.include_router(api, prefix="/api")


# That Horatio answers, for a deploy to wait on. Without the API's checks, and async, so it
# takes no turn, thread or connection and answers however busy the rest is.
@app.get("/api/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


# World maps' tiles, fonts and icons (#1520): files anyone may read, as nginx serves
# the tiles, so without the API's checks, each of which asks the database.
app.include_router(world_maps.files_router, prefix="/api")
# The blog's feeds, the sitemap and robots.txt (#1162), at the site's top level and
# before the frontend's catch-all below.
app.include_router(sharing.router)


def serve_frontend(dist: Path, target: FastAPI = app) -> None:
    """Serve the built frontend: its files as they are, and index.html for every
    other path that is not the API, so the app's own routes load on refresh."""
    # Link previews need absolute addresses, so index.html names the site's.
    public_url = get_settings().public_url.rstrip("/")
    index = (dist / "index.html").read_text().replace("__HORATIO_PUBLIC_URL__", public_url)

    # index.html names the current build's files, so the browser checks for it
    # every time; those files' names change with their contents, so they never
    # need checking again. The rest keep their names from build to build (the
    # service worker, the manifest, the icons), so they are checked every time too.
    fresh = {"Cache-Control": "no-cache"}
    # The page itself, with the inline scripts it was built with let in. Worked out here,
    # before a public page's link preview puts anyone's words in it.
    page = {**fresh, "Content-Security-Policy": content_security.with_scripts(index)}
    hashed = {"Cache-Control": "public, max-age=31536000, immutable"}

    @target.get("/{path:path}", include_in_schema=False)
    def frontend(path: str, request: Request, db: DbSession) -> Response:
        if path.startswith("api/"):
            raise HTTPException(status_code=404)
        # A page moved for good, such as a merged tag's (#1184): search engines and
        # link previews follow it there.
        to = link_previews.moved(db, path)
        if to is not None:
            query = f"?{request.url.query}" if request.url.query else ""
            return RedirectResponse(to + query, status_code=301)
        # A public page's own link preview (horatio.link_previews).
        preview = link_previews.for_path(db, path)
        if preview is not None:
            return HTMLResponse(
                link_previews.with_preview(index, preview, public_url), headers=page
            )
        candidate = (dist / path).resolve()
        if (
            path
            and candidate.is_file()
            and candidate.is_relative_to(dist.resolve())
            and candidate != (dist / "index.html").resolve()
        ):
            return FileResponse(candidate, headers=hashed if path.startswith("assets/") else fresh)
        # A file that is gone (an old build's page, after a deploy) is not an app
        # route: answering with index.html would hand the browser HTML where it
        # asked for a script.
        if path.startswith("assets/") or (path != "index.html" and PurePosixPath(path).suffix):
            raise HTTPException(status_code=404)
        return HTMLResponse(index, headers=page)


_frontend_dist = get_settings().frontend_dist
if _frontend_dist and (Path(_frontend_dist) / "index.html").is_file():
    serve_frontend(Path(_frontend_dist))
