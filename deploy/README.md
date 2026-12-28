# Deploying Horatio

Horatio runs at **https://horatio.lotslarp.org** on the shared GCE docker host
(`docker-host`, from the `infra` repo), beside codex-mysterium's API and the
lotslarp Discord bot. It deploys the way they do: Cloud Build builds the image
into Artifact Registry in the `lotslarp` project, and an Ansible playbook runs it
on the host.

```
             horatio.lotslarp.org  (DNS only, not proxied by Cloudflare)
                        │
host nginx :443 ── Let's Encrypt certificate, renewed by certbot's timer
                        │
       horatio-api  127.0.0.1:8100   the app, serving the built frontend too
                        │   docker network "horatio"
       horatio-db   Postgres 18      data in /opt/docker-apps/horatio/postgres
```

| File | What it does |
|---|---|
| `../Dockerfile` | One image: builds the frontend, serves it from the API |
| `cloudbuild.yaml` | Builds and pushes the image (what is uploaded: `../.gcloudignore`) |
| `deploy.sh` | Builds, then runs `playbook.yml` against the host |
| `playbook.yml` | Postgres, migrations, the app, nginx and TLS, nightly backups |
| `production.env.example` | The settings to copy to `production.env` (gitignored) |
| `check-nginx.sh` | Checks a new nginx config on the host before it replaces the one in use (the playbook runs it) |
| `map-files.sh` | Fetches world maps' fonts, icons and `pmtiles` program (the image runs it) |
| `check-host.sh` | Says how the host is, what fills its disk, and whether there is room to deploy; changes nothing |
| `ssh-host.sh` | Opens a shell on the host, or runs one command there |
| `custodian.sh` | Makes an account the custodian, or with `--remove` stops it being one |
| `import-influence-log.sh` | Imports a troupe's influence log from the old spreadsheet |

## Before the first deploy

1. **Infra** (the `infra` repo, `terraform/horatio.tf`): the Artifact Registry
   repository, the backup bucket, the maps bucket and the DNS record for
   `horatio.lotslarp.org`. Apply it there with `tofu apply`, and wait for the name to resolve to the host
   (`dig +short horatio.lotslarp.org`). Let's Encrypt checks it over HTTP.
2. **Tools** on the deploying machine: `gcloud` (signed in, with access to the
   `lotslarp` project), `jq`, `ansible` with the `community.docker` collection,
   and the host's SSH key at `~/.ssh/ansible_gce_key`. These are the same tools as for
   the other apps.
3. **Settings:** `cp deploy/production.env.example deploy/production.env` and
   fill it in. The sample is blank. The notes above each setting say what it's
   for, where to get the value and what to watch out for.
   - **Required:** `HORATIO_DB_PASSWORD`, `HORATIO_PUBLIC_URL` (here
     `https://horatio.lotslarp.org`) and `HORATIO_LETSENCRYPT_EMAIL`. `deploy.sh`
     stops if any of them is empty. Never change the database password after the
     first deploy.
   - **Two-step sign-in:** `HORATIO_TOTP_KEY`. Make it once with
     `cd backend && uv run python -m horatio.auth.two_step` and paste the line it
     prints. It seals authenticator apps' secrets; keep it, as a new one stops every
     app set up with the old. Passkeys need nothing more: they belong to the host of
     `HORATIO_PUBLIC_URL` (override with `HORATIO_WEBAUTHN_RP_ID` and
     `HORATIO_WEBAUTHN_ORIGIN` only if the site has another address).
   - **Every custodian must set up two-step sign-in at their next request after
     the deploy, with or without `HORATIO_TOTP_KEY`.** On an https site passkeys are
     always on, so there is always a way to set one up; without the key, a passkey is
     the only way. Have a phone, or a computer with a password manager or Touch ID /
     Windows Hello, ready. Only a site with neither https nor the key holds no one
     to it.
   - **Optional:** email (SMTP), Discord and phone notifications stay off until
     their settings are filled in. For phone notifications, make the key with
     `cd backend && uv run python -m horatio.web_push` and paste the line it
     prints (`HORATIO_VAPID_PRIVATE_KEY=...`). The sample walks through making the Discord app and bot, including
     the OAuth2 redirect to register (`<HORATIO_PUBLIC_URL>/api/discord/callback`).
     The custodian manual has the same steps: [Setting up Discord and
     email](../docs/manual/custodian.md#setting-up-discord-and-email).
   - **Optional, Discord's buttons** (#1465, the Archive and Keep buttons in private
     conversations): `HORATIO_DISCORD_PUBLIC_KEY`, the Public Key from the Discord
     application's **General Information** page. Deploy with it first, then set the
     same page's **Interactions Endpoint URL** to
     `<HORATIO_PUBLIC_URL>/api/discord/interactions` (here
     `https://horatio.lotslarp.org/api/discord/interactions`) and save: Discord checks
     the address at once, sending a request signed with its key, and refuses to save
     it until Horatio answers. Like every `HORATIO_*` setting it goes only in
     `production.env`, and the playbook copies it into the container's `app.env`.
     Without it, nothing else changes: the questions those buttons answer are
     answered on Horatio's pages instead. Horatio checks every request's signature
     against the key and refuses one that fails (401); the endpoint needs no sign-in
     and no `X-Horatio` header, and a source sending too many is held back.
   - **Closed conversations' histories** (#1466): before Horatio closes a private
     conversation's channel it saves every message, thread and picture in it to a
     Cloud Storage bucket. Make the bucket in the infra repo beside
     `lotslarp-horatio-backups` (uniform access, public access prevented, object
     versioning), and give the host's service account (`docker-host-sa`, the one
     `backup.sh` uploads with) `roles/storage.objectAdmin` on it. Then set
     `HORATIO_CONVERSATIONS_BUCKET` to its name in `production.env`; the playbook
     copies it into `app.env` like every `HORATIO_*` setting. The app gets the
     account's token from the metadata server, as `backup.sh` does, so there is no
     key. In the Discord developer portal, turn on the bot's **Message Content
     Intent** (Bot › Privileged Gateway Intents), or the saved messages have no
     words. Without the bucket, nothing closes: conversations due to close wait, and
     the troupe's Discord settings say why. The histories are not in the nightly
     backups; the bucket's object versioning keeps what is overwritten or deleted.
   - **Optional, Google Drive** (#1430, troupes saving each downtime cycle's archive
     as a Google Doc): `HORATIO_GOOGLE_CLIENT_ID`, `HORATIO_GOOGLE_CLIENT_SECRET` and
     `HORATIO_GOOGLE_TOKEN_KEY`; it stays off until all three are set. In Google
     Cloud (the sample and [Setting up Google
     Drive](../docs/manual/custodian.md#setting-up-google-drive) have the steps):
     enable the **Google Drive API**; on the OAuth consent screen (Google Auth
     Platform) make the app **External** and **publish it to production** (in
     Testing, connections stop after 7 days), and add only the
     `https://www.googleapis.com/auth/drive.file` scope; then make a **Web
     application** OAuth client with the authorised redirect URI
     `<HORATIO_PUBLIC_URL>/api/google/callback` (here
     `https://horatio.lotslarp.org/api/google/callback`). Make the token key with
     `cd backend && uv run python -m horatio.google_drive` and paste the line it
     prints; keep it, as a new one disconnects every troupe. Like every
     `HORATIO_*` setting, the three go only in `production.env`: the playbook
     copies them into the container's `app.env`, and Cloud Build, which only builds
     the image, needs nothing new.
   - **World maps** (#1520) are on, with nothing to set up or install; set
     `HORATIO_WORLD_MAPS=false` to switch them off. See [World maps](#world-maps).
     `HORATIO_MAPS_BUCKET` keeps their tiles in a bucket rather than on the host's
     disk: see [The maps bucket](#the-maps-bucket).
   - `HORATIO_PUBLIC_URL` must name the same host as `domain` in `playbook.yml`.

## Deploying

```bash
deploy/deploy.sh             # build the current checkout and deploy it
deploy/deploy.sh --no-build  # redeploy the latest image, e.g. after changing settings
```

A deploy:

1. builds and pushes the image, tagged with the commit and time;
2. writes the settings to the host (`/opt/docker-apps/horatio/app.env`, mode 600);
3. starts Postgres if it is not running;
4. migrates the database and reloads the rules in a one-off container. If this
   fails, the deploy stops and the running app is untouched;
5. replaces the app container and waits for `/api/health`;
6. checks the new nginx config with the rest of the host's (`check-nginx.sh`), and only
   then puts it in place and reloads nginx. If the check fails, the deploy stops and
   nginx keeps the config it had;
7. on the first deploy, gets the TLS certificate; after that, certbot renews it;
8. installs the nightly backup, and keeps the newest 5 images in Artifact
   Registry.

The first time, sign up on the site, then make yourself the custodian:

```bash
deploy/custodian.sh you@example.com
```

## Looking at it

`deploy/check-host.sh` shows the host's disks and what fills them, its memory, Horatio's
containers and newest backup, and whether there is room to deploy. Run it before a
deploy: it ends with 0 if there is room and 1 if there isn't.

```bash
deploy/ssh-host.sh                                   # or with a command, to run just that
docker ps --filter name=horatio
docker logs --tail 100 horatio-api                   # also in Cloud Logging (gcplogs)
docker exec -it horatio-db psql -U horatio horatio
```

## Links with a secret in them

A password reset, an email change, an NPC's claim, an unsubscribe, a calendar and a
check-in link each carry their secret in the path, and Discord's callback its code in
the query (#1060). Neither access log keeps them: nginx's (`/var/log/nginx/access.log`,
in the `horatio` format of `nginx-horatio.conf.j2`) and the app's (uvicorn's, in
`docker logs` and Cloud Logging) write `REDACTED` in the secret's place, and nginx
logs only the origin of a Referer. The patterns are in `horatio.secret_links` and
nginx's `map`; `tests/test_secret_links.py` finds every route with a token or code in
its path and fails until both cover it. Every answer also sends
`Referrer-Policy: no-referrer`, so a page opened from such a link never passes its
address on, to Horatio's own API or to another site.

nginx's error log still names the request when nginx itself fails it (a 502 while the
app restarts, say), secret and all; its format can't be changed.

Logs from before this change hold the secrets as they were. How long each stays good:
a reset link 24 hours and once; an email change 7 days; a claim link 30 days, or
until used; an unsubscribe link until the address changes; a calendar link until its
person resets it; a check-in code while check-in is open. To clear them, on the host:

```bash
sudo sh -c 'truncate -s 0 /var/log/nginx/access.log; rm -f /var/log/nginx/access.log.*'
```

Cloud Logging keeps the app's lines for its bucket's retention (30 days by default),
and single entries can't be deleted, so they age out. Who can read them is the GCP
project's Logging viewers.

## Compression and caching

nginx gzips the app's text responses (`nginx-horatio.conf.j2`): JSON, JavaScript,
CSS, SVG and the manifest, from 1 KB up. The app itself never compresses. A troupe's
rules catalogue goes from about 590 KB to 67 KB, and the built frontend's scripts
and styles from 2.8 MB to 0.8 MB. Ubuntu 22.04's nginx has no Brotli module, so it
is gzip only. To check it, after a deploy:

```bash
curl -s -o /dev/null -D - -w 'on the wire: %{size_download} bytes\n' \
  -H 'Accept-Encoding: gzip' https://horatio.lotslarp.org/sw.js
```

It shows `content-encoding: gzip`. (Use GET, as here: the app answers `curl -I`'s
HEAD with 405. The rules catalogue needs a signed-in session, so it answers a bare
curl with a short 401, too small to compress.)

**BREACH**, an attack that reads a secret out of a compressed HTTPS response by
having the victim's browser make the same request many times with guesses in it,
needs a response that carries both a secret and something the attacker put there.
Horatio has none it can use:

- the session token is only ever in a `Set-Cookie` header, which gzip does not touch,
  and there is no CSRF token: the app relies on the `X-Horatio` header instead;
- the links with a secret in them (a new password reset link, an NPC's claim link,
  a calendar link, a Discord invite) are made by POSTs, which another site cannot
  send with the `X-Horatio` header, and reset and claim links are shown only then;
- the one GET with a secret, `/api/calendar/links`, holds nothing but the two links;
- and the session cookie is `SameSite=Lax`, so another site's requests for the API
  are made signed out.

The built frontend's files under `/assets/` have the build's hash in their names,
so the app sends them with `Cache-Control: public, max-age=31536000, immutable`.
`index.html`, the service worker and the other files that keep their names from
build to build get `no-cache`: the browser checks each time, and nginx answers 304
when the file has not changed.

The rules catalogue, the rules browser and the equipment rules
(`/api/rules/{splat}`, `/api/rules/{splat}/browse`, `/api/rules/{splat}/equipment`)
come with `Cache-Control: private, no-cache` and an ETag of the rules' version
(`horatio.api.etags`, #643). The browser keeps them and asks each time with
`If-None-Match`; nginx passes that to the app, and the app answers 304, with no
body, while the rules hold. The ETag is weak (`W/"..."`): nginx 1.18 turns a strong
ETag weak when it gzips the answer (checked in a throwaway `nginx:1.18` container with
this config), and leaves a weak one as it is. To check it, signed in (copy the
session cookie from the browser):

```bash
curl -s -o /dev/null -D - -H 'Accept-Encoding: gzip' -b 'horatio_session=…' \
  https://horatio.lotslarp.org/api/rules/vampire
```

It shows `etag: W/"…"`; the same with `-H 'If-None-Match: W/"…"'` gives 304.

## Client addresses

The limits on failed sign-ins, sign-ups and reset links (`horatio.auth.attempts`,
#1059; `horatio.auth.resets`) count by the address a request comes from, and the
audit log keeps it with sign-in events and reset requests (#1066). nginx says what it
is in `X-Forwarded-For`, which it sets to the address that reached it
(`$remote_addr`): one address, never added to a header the client sent. uvicorn
believes the header only from the addresses in `FORWARDED_ALLOW_IPS`, so no one can
make up an address of their own by sending one, whether to nginx or to the app's
port. Anyone else's header is ignored, and the request counts as coming from
wherever it came from.

nginx reaches the app through its published port, `127.0.0.1:8100`. Docker hands
that connection on to the container from the gateway of the `horatio` network, so
that is the address nginx's requests arrive from. `playbook.yml` looks the gateway
up and sets `FORWARDED_ALLOW_IPS` to it on `horatio-api`; nothing else on the
network (Postgres) is believed.

Unset, uvicorn believes only loopback, which nginx never is from inside the
container: every request would then seem to come from the gateway, and the limits
would count the whole site as one address (and the audit log show the gateway's
address for everyone). If sign-ins are being turned away for everyone, check it
with `docker exec horatio-api printenv FORWARDED_ALLOW_IPS`.
The e2e suite runs with `HORATIO_AUTH_LIMITS=false`, as it signs everyone up from
one address; nothing else should.

## Limits on requests

nginx limits how many requests one person may send in a short time (#1601), so that one
busy or misbehaving browser doesn't slow the site for everyone else. The limits are in
`nginx-horatio.conf.j2`:

| Counted by | At once | A second, after that | Past it |
|---|---|---|---|
| Session (`horatio_session`) | 150 straight on, 600 in all | 20 | the 151st to 600th wait their turn in nginx; more are turned away |
| Address | 3,000 | 100 | turned away |

A session's allowance fills up again at its rate: 30 seconds after sending 600, it can
send 600 more. Every request counts for its address too, signed in or not, so making up a
new session for each gets no further than the address's limit. A cookie that couldn't be a
session's token isn't counted as a session.

**What isn't counted:** anything but the API, so the app's own pages and files; and the
API's pictures, map tiles, fonts and logos. `tests/test_nginx_limits.py` finds every such
route and fails until the config leaves it out, and no other.

**Where the numbers come from.** Measured on 27 December 2026 in Chromium, with the built
app on a developer's computer, in a troupe with the optional features on, 15 NPCs and a
scene of 16 characters. Only requests the limits count are here:

| What | Requests |
|---|---|
| A page, on average (the median of 96) | 13 |
| The heaviest: a scene with 16 characters | 55 |
| A character's page | 36 for staff, 33 for its player |
| A player's Play View | 16 |
| The 5 heaviest staff pages, each in a tab, reloaded at once | 150 |
| The 10 heaviest | 242 |
| The 20 heaviest | 564 over 32 seconds, never more than 113 in one |
| The 20 heaviest, left open | 99 a minute |
| Clicking through 30 of a troupe's tabs | 52 in 19 seconds |
| A phone back online in that scene, with taps waiting on 11 cards | 47, of which 11 send the taps |

- **One person:** a page, or five tabs, goes straight on. Twenty tabs at once fit, and those
  past the first 150 come through as fast as the app was answering them anyway. The
  most any page sends after it has opened is a small part of 20 a second.
- **A game of 40 on one Wi-Fi:** all 40 opening their Play View at once send 640. All 40
  opening the heaviest page there is send 2,200, still under 3,000. With 20 tabs open each,
  they would send 66 a second.

A new page that sends far more than these needs them measured again.

**What is turned away** gets a 429 with the usual security headers, a plain message, and
`X-Horatio-Too-Many: 1`, which nginx alone sends. That says the request never reached the
app, so it is safe to send again, a change too: the app does so three times over about
seven seconds before it shows the message (`frontend/src/api/tooMany.ts`). Taps waiting on
the Play View and in a scene's fight are kept until they are saved, however long that
takes. The app's own 429s (too many sign-ins, say) don't have the header and are never
sent again.

To see who has been turned away, on the host:

```bash
sudo awk '$9 == 429 {print $1}' /var/log/nginx/access.log | sort | uniq -c | sort -rn
```

It counts the app's own 429s too. The log never has a session in it.

If the app is ever served over IPv6, change the address's limit first: one person there
has many addresses. nginx listens on IPv4 alone now.

## Security headers

No other site may show Horatio in a frame (#1061): every answer carries
`frame-ancestors 'none'` in its `Content-Security-Policy`, and `X-Frame-Options: DENY`. And
no page passes its address on (#1060, "Links with a secret in them" above): every
answer carries `Referrer-Policy: no-referrer`. The app sends them (`horatio.app.SECURITY_HEADERS`), and nginx drops the app's copies and
sends its own with `always`, so its own error pages (a 502 while the app restarts, a
413) carry them too, beside HSTS. nginx gives a location the server's `add_header`s
only while it has none of its own, so a location that adds a header must repeat them
all. To check it, after a deploy:

```bash
curl -s -o /dev/null -D - https://horatio.lotslarp.org/ | grep -i -E 'content|frame|referrer|strict'
```

**What a page may load and run (#1563).** The rest of `Content-Security-Policy` lists it,
and says why, in `horatio.content_security`: scripts from Horatio's own files alone,
never inline but for the two built into `index.html`, whose hashes the app works out as it
starts. nginx passes on the policy the app sent, so a change to it needs only a new image;
its own answers (error pages, world maps' tiles) get the copy in `nginx-horatio.conf.j2`,
which `tests/test_content_security.py` keeps the same. `X-Content-Type-Options: nosniff`
goes with it, so an uploaded file can't be run as a script.

Something new that a page loads from another site (a picture host, a font) must be added
to that list, or the browser refuses it and says so in its console; the e2e suite fails
on any such refusal. The service worker keeps `index.html` with the policy it came with, so
a device that has the app installed takes a new policy with the next build.

## What is live

**Custodian → System** shows the commit the running image was built from (linked to
GitHub, and marked if uncommitted changes went in), when it was built, when the app
last started, and whether the database is on the newest migration that build has.
`deploy.sh` bakes the commit and build time into the image; a `--no-build` redeploy
keeps the image's own.

## Importing the influence log

LotsLarp's influence history is in the `Elite Infl.` and `UW Infl.` tabs of its old
spreadsheet. Download the spreadsheet as .xlsx (File → Download → Microsoft Excel),
or those two tabs as CSV into one folder, then:

```bash
deploy/import-influence-log.sh LotsLarp.xlsx --troupe "LotsLarp" --dry-run  # see what it would do
deploy/import-influence-log.sh LotsLarp.xlsx --troupe "LotsLarp"
```

It reports the rows it skipped and why, and the names that match no character in
the troupe, which it keeps as text. Running it again updates the entries it made
rather than adding them twice, so once the characters are in Horatio, run it again
to link their entries. Dates are midnight in `--timezone`, `America/New_York` unless
given.

## Importing characters from Yorick

A troupe's characters come across from Yorick in the app: the custodian uploads the
troupe's **Print Characters** page under **Custodian › Import from Yorick**
(`docs/manual/custodian.md`, "Importing characters from Yorick"). The page is kept
under the upload directory (`/uploads/yorick-imports/`, never served) until it is
imported, deleted, or 30 days old. nginx lets that one upload be up to 50 MB. The
import makes a backup in the server's backup directory first, as **Back up now** does.

## Dark Pack resources

The Dark Pack logo (About page) and the clans' symbols (game badges) come from
Paradox's free Dark Pack kit, which Horatio never ships. The custodian fetches them
on the server in **Custodian › Tools › Dark Pack resources**, which downloads the
kit (about 450 MB) and keeps only what Horatio uses in
`/opt/docker-apps/horatio/dark-pack`. The app container mounts that folder
read-write as `HORATIO_DARK_PACK_DIR`; the playbook creates it, owned by the app's
user, and never copies anything into it, so deploys leave it alone. A fetch needs
about 1 GB free there while it runs: the download, and the two zips inside it. It
connects directly, never through a proxy: if the app's environment sets
`HTTPS_PROXY` or `ALL_PROXY`, name the hosts fetched from in `NO_PROXY`.
**Custodian › Tools › VTES symbols** keeps KRCG's VTES symbols in its `vtes/`
folder. Without either the app runs as before, minus the logo and symbols. The
nightly backup packs up the folder too ([Backups](#backups)).

Before #534, `deploy.sh` copied the deploying machine's `dark-pack/` there on every
deploy and the app mounted it read-only. What those deploys copied stays and keeps
working, with nothing to import again; the first deploy after makes the folder the
app's own, so the Tools tab can replace or remove it.

## World maps

A troupe's map can be a real-world map of its city (#1518). Everything a player's
browser needs for one comes from Horatio itself, so no one's address reaches a third
party: the map's tiles, its style, its fonts and its icons. Only the server reaches
outside. World maps are on unless `HORATIO_WORLD_MAPS=false` is set in
`production.env` (#1534); with it, they aren't offered and the server asks neither
service anything:

- **Tiles.** When staff set up a world map, the app takes that city's vector tiles,
  once, from [Protomaps](https://docs.protomaps.com/basemaps/downloads)' daily build
  of OpenStreetMap (`build.protomaps.com`, newest build of the version the style
  suits, from `build-metadata.protomaps.dev/builds.json`), with the `pmtiles`
  program's `extract`, which reads only the parts of the ~140 GB build that it
  needs. A city is one PMTiles file, kept in [the maps bucket](#the-maps-bucket), or
  without one in `/var/www/horatio-map-tiles` on the host, mounted in the app as
  `HORATIO_MAP_TILES_DIR` (`/map-tiles`). It covers about
  80 by 80 km around the place named, so staff can scroll the region around it
  (#1604), or a degree of longitude where that is less. Measured on 22 Dec 2026:
  Toronto 96 MB in 15 seconds, New York 167 MB in 27, London 198 MB in 29, each
  with ~50 MB of memory; a slower connection takes longer. An area is at most a
  degree across each way, and one that already covers the region asked for is used
  again, so troupes that name the same city share it. The browser reads
  the file a piece at a time with range requests, under `/api/map-files/tiles/`,
  unlogged and cached for a year, as the file never changes. Without the bucket nginx
  serves those straight from the folder (`nginx-horatio.conf.j2`). The folder is
  outside `/opt/docker-apps/horatio` because nginx can't
  enter that, and readable by anyone on the host, as the tiles are OpenStreetMap's
  data for anyone. Without the bucket leave 200 MB free there for each city, and
  200 MB more: tiles fetched again are written beside the old ones first.
- **Style, fonts and icons.** The style is Protomaps' basemap style (light or dark,
  `backend/src/horatio/map_styles`), which the app serves with the area's tiles at
  `/api/world-maps/areas/<id>/style.json`. Its fonts (Noto Sans) and icons are in
  the image, at `/app/map-files` (`HORATIO_MAP_FILES_DIR`), with the `pmtiles`
  program: `map-files.sh` fetches each at a pinned version and checks its SHA-256
  as the image is built. The app serves them at `/api/map-files/fonts/…` and
  `/api/map-files/sprites/…`.
- **Addresses.** Placing a Haven from its address asks OpenStreetMap's
  [Nominatim](https://operations.osmfoundation.org/policies/nominatim/), within its
  usage policy: at most one request a second from the whole app, with a User-Agent
  naming Horatio, the site and its code (never a person), and each address asked
  once, its answer kept in the database (`address_lookups`). A lookup waits up to ten
  seconds for its turn, and says the service is busy past that; if Nominatim says it
  is overloaded, the app asks nothing for a minute. `HORATIO_NOMINATIM_URL` points it
  at a Nominatim of your own instead.

Every world map credits "Protomaps" and "© OpenStreetMap contributors"
(`/api/world-maps` gives both, and the style carries them for the map's attribution),
as OpenStreetMap's licence, the ODbL, asks. The licences of what the image carries
are in `/app/map-files/licences`: Noto Sans is under the SIL Open Font License, the
icons are Protomaps' (from the MIT-licensed tangrams/icons), and `pmtiles` and the
style are BSD-3-Clause.

The tiles are not in the nightly backup. A city's that are in neither the bucket nor
the folder, as when a database is restored on a new host without the bucket, or from
before they were last fetched again, are taken again the next time the app starts. A
taking interrupted by a restart starts again too.

### The maps bucket

With `HORATIO_MAPS_BUCKET` set in `production.env` (#1607), tiles are kept in that
private Cloud Storage bucket, under `tiles/`, instead of on the host's disk. The infra
repo makes it (`terraform/horatio.tf`, `lotslarp-horatio-maps`), and the host's service
account can already write to it. The app gets that account's token from the metadata
server, as `backup.sh` does, so there is no key.

- **Turning it on:** in the infra repo, `tofu plan`, then `tofu apply`. Check that
  the bucket is there (`gcloud storage buckets describe gs://lotslarp-horatio-maps`)
  and that the host has the disk space below (`deploy/check-host.sh`). Then set
  `HORATIO_MAPS_BUCKET=lotslarp-horatio-maps` and run `deploy/deploy.sh`.
- **What is on the disk moves by itself.** As the app starts it copies each city's file
  to the bucket, checks it arrived whole, and only then deletes it from the folder; maps
  show it from the folder until then. If that is interrupted, or the bucket can't be
  reached, the rest stays where it is and is tried again at the next start and daily. The
  app's log says "moved area … to the maps bucket" for each. A map somebody has open
  during that one deploy may need reloading.
- **Browsers never reach Google.** They ask Horatio's own address as before. The app
  reads the piece asked for from the bucket, and nginx keeps recent ones, in slices of
  256 KB, in `/var/cache/horatio-map-tiles` (at most 500 MB, `map_tiles_cache_size` in
  `playbook.yml`). It is safe to empty: `sudo find /var/cache/horatio-map-tiles -type f
  -delete`.
- **Disk space:** leave about 1 GB free: 500 MB for that cache, and up to 200 MB for
  each file being fetched, of which there can be two at once (a new city, and one being
  fetched again). While the tiles there now are moving, they take their space as well.
- **If the bucket can't be reached,** maps show the pieces nginx and the browser have,
  with everything on them, and the rest of Horatio works.
- **Locations' pictures are here too** (#1608), under `location-pictures/`, as
  `<picture id>/1200.webp` and `600.webp`. They are private: the app asks who may see
  one each time, and nginx never keeps one. Any uploaded before the bucket was set up move
  to it from the uploads folder by themselves, as tiles do.
- **A deleted file can be got back for 30 days.** The app only ever takes tiles again, so
  this is for pictures; see below. Clearing out tiles reaches nothing outside `tiles/`,
  and clearing out pictures nothing outside `location-pictures/`.
- **Going back:** first copy the pictures into the uploads folder, which is where the app
  looks for them without the bucket:
  `sudo gcloud storage cp -r gs://lotslarp-horatio-maps/location-pictures
  /opt/docker-apps/horatio/uploads/`, then `sudo chown -R 10001
  /opt/docker-apps/horatio/uploads/location-pictures`. Then empty the setting and
  redeploy. The app takes every city's tiles again into the folder; what is in the bucket
  stays there until you delete it.

**Getting a location's picture back.** The pictures in the bucket are not in the nightly
backup: the bucket itself keeps a deleted or replaced one for 30 days. Changing or
removing a picture, or the location, deletes its files at once, and once a day the app
deletes any no location has had for a day. To put one back:

1. Find its id, the part after `/pictures/` in the picture's old address. Without that,
   list what was deleted, with when, and look for the time it went:
   `gcloud storage ls --soft-deleted --recursive -l gs://lotslarp-horatio-maps/location-pictures/`.
2. Restore both its files:
   `gcloud storage restore "gs://lotslarp-horatio-maps/location-pictures/<picture id>/**"`.
3. Copy the larger to your own computer straight away, as the app clears it out again the
   next time it tidies up, at most a day later:
   `gcloud storage cp gs://lotslarp-horatio-maps/location-pictures/<picture id>/1200.webp .`
4. Upload it to the location again, from its page or the map.

A database restored from a backup names the pictures its locations had then. For any
changed since, do steps 1 and 2 for the ids it names (`select name, picture_id from
locations where picture_id is not null`) within 30 days of their going: they show again
by themselves, and are kept, as a location has them. Until then those locations show a
broken picture; staff can remove it or choose another. Without the bucket, pictures are in
the uploads folder, and so in the nightly backup of it.

The app keeps the tiles tidy by itself (#1536), when it starts and then once a day:
a city's tiles that no map has shown for 30 days are deleted, as are tiles that failed
to fetch, half-written files after a day, and any `<id>.pmtiles` the database doesn't
know of (nothing else is touched, in the folder or the bucket). Tiles a map shows are
fetched again from the newest build once their data is 6 months old, one city at a time,
into a temporary file that replaces the old one only once it is whole. In the bucket the
new one has a new name, and the old one goes a day or two later, so that maps open at
the time still find it. A storyteller can ask for newer data from the map's card in
Setup › The world, once a day per city. It logs what it removed and refreshed, with the sizes.
Tiles from before they covered the region around a city (#1604) are fetched again,
wider, the first time it runs, for every city a map shows: allow for that much more on
the disk. Until a city's wider tiles are whole, or if they can't be fetched, its maps
work as before, and it tries again the next day.
The `HORATIO_MAP_TILES_UPKEEP`, `_UNUSED_DAYS`, `_FAILED_DAYS` and `_REFRESH_MONTHS`
settings change this (`production.env.example`).

In development, `start-local.sh` sets world maps up by itself: it runs `map-files.sh`
into `~/.cache/horatio/map-files` when that is missing or out of date (once, about
40 MB to download), and keeps the tiles in `.local/map-tiles`. `HORATIO_MAP_FILES_DIR`
and `HORATIO_MAP_TILES_DIR` in `backend/.env` take their place;
`HORATIO_WORLD_MAPS=false` there switches world maps off. Addresses are looked up with
Nominatim from your machine.

The e2e suite reaches neither service (`e2e-local.sh` and CI's `frontend.yml`): its
tiles are taken from a small file of central Toronto's in the repository
(`frontend/e2e/world/`, `HORATIO_MAP_TILES_SOURCE`), its addresses from a made-up
gazetteer (`HORATIO_FAKE_ADDRESSES`), and the API's every outside request goes to a
proxy that isn't there, so one that is made fails the test that needed it.

## Backups

Every night at 03:17 (host time), `/opt/docker-apps/horatio/backup.sh`:

- dumps the database
- packs up the uploaded pictures (`/opt/docker-apps/horatio/uploads`, mounted in the
  app as `HORATIO_UPLOAD_DIR`) as `horatio-uploads-<time>.tar.gz`
- packs up the Dark Pack folder (`/opt/docker-apps/horatio/dark-pack`, with the VTES
  symbols in `vtes/`) as `horatio-dark-pack-<time>.tar.gz`, a few MB. It leaves out
  the folders a fetch works in, so one taken during a fetch holds only finished sets,
  and is skipped while the folder is missing or empty
- uploads them to `gs://lotslarp-horatio-backups`, which deletes copies after 30 days
- keeps the last week in `/opt/docker-apps/horatio/backups`

Its log is `/var/log/horatio-backup.log`.

The custodian can also make a backup and download any kept one in the app, under
**Custodian → Backups**. Those are named `horatio-<time>-manual.sql.gz`, kept beside the
nightly ones (the app container mounts the directory as `HORATIO_BACKUP_DIR`) and
pruned after a week the same way. Only the nightly ones go to the bucket. From the
host, `sudo /opt/docker-apps/horatio/backup.sh` takes a nightly-style backup now.

To restore one, stop the app, recreate the database and load the dump:

```bash
docker stop horatio-api
docker exec horatio-db dropdb -U horatio horatio
docker exec horatio-db createdb -U horatio horatio
gunzip -c horatio-YYYYMMDDTHHMMSSZ.sql.gz | docker exec -i horatio-db psql -U horatio horatio
docker start horatio-api
```

Pictures are restored from the night's `horatio-uploads-<time>.tar.gz` beside it:

```bash
sudo tar -xzf horatio-uploads-YYYYMMDDTHHMMSSZ.tar.gz -C /opt/docker-apps/horatio
sudo chown -R 10001 /opt/docker-apps/horatio/uploads
```

The Dark Pack resources and VTES symbols from `horatio-dark-pack-<time>.tar.gz`, if
there is one (they can also be fetched again in **Custodian › Tools**). Move the
folder aside first, so nothing fetched since stays mixed in:

```bash
sudo mv /opt/docker-apps/horatio/dark-pack /opt/docker-apps/horatio/dark-pack.before
sudo tar -xzf horatio-dark-pack-YYYYMMDDTHHMMSSZ.tar.gz -C /opt/docker-apps/horatio
sudo chown -R 10001 /opt/docker-apps/horatio/dark-pack
```

The app needs no restart: **Custodian › Tools** reads the restored sets back. Remove
`dark-pack.before` once they look right.

A backup from the bucket: `gcloud storage cp gs://lotslarp-horatio-backups/<name> .`.
