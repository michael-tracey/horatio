"""What a page of Horatio may load and run: its Content-Security-Policy (issue #1563).

`POLICY` goes on every answer (horatio.app.send_security_headers), and is the one place
the list is kept. In production nginx passes on the policy the app sent, and sends a copy
of `POLICY` with what it answers itself: its error pages and world maps' tiles
(deploy/nginx-horatio.conf.j2). tests/test_content_security.py holds the copy to this.

It is a second lock, behind showing people's words safely, not in place of it: were
someone's words ever put on a page as HTML, no script in them would run.

- **Scripts** come from Horatio's own files alone, with no `unsafe-inline` and no
  `unsafe-eval`. index.html's three short inline scripts (the theme, which asks for the
  fonts' stylesheet too, frontend/src/fonts.ts, the loading screen's motif, and the one that says so if the app's own don't load,
  frontend/src/loaders/indexHtml.tsx) are let in by their hashes, worked
  out from the built page as it is taken up (`with_scripts`), so a new build needs
  nothing changed here. `X-Content-Type-Options: nosniff`, beside this header, keeps a
  file someone uploaded from being run as one of Horatio's own scripts.
- **Styles** may be inline: the printing pages write their paper's size in a <style>, the
  editor adds its own, and emails, which the custodian previews, are styled no other way.
- **Google Fonts** gives the stylesheets and the fonts. They are under connect-src too
  because the service worker fetches them, to keep them for offline
  (frontend/vite.config.ts), and a worker's fetches count as connections.
- **Pictures** are Horatio's own; `blob:` one just chosen, before it is uploaded, and a
  map's icons; `data:` the paper's grain, the throws kept on a device, Jyhad cards' frames,
  and an email's pictures in its preview. Discord's are the faces shown to a storyteller
  confirming who a player is on its server.
- **Workers** are the service worker and MapLibre's, both files of the build. World maps'
  tiles, fonts and icons come from Horatio itself, whatever the server is set up to take
  them from (horatio.map_tiles).
- **Frames**: none. The email preview is a srcdoc, which frame-src doesn't govern; it
  takes on this policy as well as its sandbox.
"""

import re
from base64 import b64encode
from hashlib import sha256

from fastapi import FastAPI
from fastapi.openapi.docs import get_swagger_ui_html

FONT_STYLES = "https://fonts.googleapis.com"
FONTS = "https://fonts.gstatic.com"
DISCORD_PICTURES = "https://cdn.discordapp.com"

SOURCES: dict[str, tuple[str, ...]] = {
    "default-src": ("'none'",),
    "script-src": ("'self'",),
    "style-src": ("'self'", "'unsafe-inline'", FONT_STYLES),
    "img-src": ("'self'", "data:", "blob:", DISCORD_PICTURES),
    "font-src": ("'self'", FONTS),
    "connect-src": ("'self'", FONT_STYLES, FONTS),
    "worker-src": ("'self'",),
    "manifest-src": ("'self'",),
    "base-uri": ("'none'",),
    "form-action": ("'self'",),
    "frame-ancestors": ("'none'",),
}


def policy(**more: tuple[str, ...]) -> str:
    """The header's value, with `more` sources for some directives (script_src=...)."""
    added = {name.replace("_", "-"): sources for name, sources in more.items()}
    return "; ".join(
        " ".join((name, *sources, *added.get(name, ()))) for name, sources in SOURCES.items()
    )


POLICY = policy()

INLINE_SCRIPT = re.compile(r"<script>(.*?)</script>", re.S)


def script_hashes(page: str) -> tuple[str, ...]:
    """The hash of each inline script in a page of ours, as script-src names it."""
    return tuple(
        f"'sha256-{b64encode(sha256(script.encode()).digest()).decode()}'"
        for script in INLINE_SCRIPT.findall(page)
    )


def with_scripts(page: str) -> str:
    """The policy for a page of ours, letting its own inline scripts run. Only for a page
    as it was built, before anything of anyone's is put in it."""
    return policy(script_src=script_hashes(page))


# FastAPI's pages about the API, /docs and /redoc, load their viewers from jsDelivr.
JSDELIVR = "https://cdn.jsdelivr.net/npm"
FASTAPI_ICON = "https://fastapi.tiangolo.com"


def api_docs_policies(app: FastAPI) -> dict[str, str]:
    """The policies for /docs and /redoc, by path: they alone may load their viewer, from
    its own folder on jsDelivr. They show the API's outline and nothing anyone wrote."""
    found: dict[str, str] = {}
    if app.openapi_url and app.docs_url:
        # As FastAPI makes the page, for the hash of the script in it.
        page = get_swagger_ui_html(
            openapi_url=app.openapi_url,
            title=f"{app.title} - Swagger UI",
            oauth2_redirect_url=app.swagger_ui_oauth2_redirect_url,
        )
        viewer = f"{JSDELIVR}/swagger-ui-dist@5/"
        found[app.docs_url] = policy(
            script_src=(viewer, *script_hashes(bytes(page.body).decode())),
            style_src=(viewer,),
            img_src=(FASTAPI_ICON,),
        )
    if app.openapi_url and app.redoc_url:
        # ReDoc searches in a worker it makes from a blob, and shows its maker's logo.
        found[app.redoc_url] = policy(
            script_src=(f"{JSDELIVR}/redoc@2/",),
            img_src=(FASTAPI_ICON, "https://cdn.redoc.ly"),
            worker_src=("blob:",),
        )
    return found
