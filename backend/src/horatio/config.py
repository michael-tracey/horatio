from datetime import datetime
from functools import lru_cache

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Configuration, read from `HORATIO_*` environment variables."""

    model_config = SettingsConfigDict(env_prefix="HORATIO_", env_file=".env")

    # Matches compose.yaml at the repo root.
    database_url: str = "postgresql+psycopg://horatio:horatio@localhost:54329/horatio"

    # Sign-in sessions.
    session_cookie_name: str = "horatio_session"
    session_days: int = 30
    # Limits on failed sign-ins and on sign-ups (horatio.auth.attempts). Off only for
    # the e2e suite, which signs up hundreds of people from one address.
    auth_limits: bool = True
    # Whether the custodian must sign in with a second step (horatio.auth.two_step,
    # #1057). Off only for tests and the e2e suite, whose custodians are made by a
    # command partway through.
    two_step_for_custodians: bool = True
    # The key that encrypts the secret each authenticator app shares with Horatio
    # (horatio.auth.two_step), made with `python -m horatio.auth.two_step`, so a copy of
    # the database alone can't make anyone's codes. Unset, no authenticator app can be
    # set up, and Account says so. Changing it stops every authenticator app set up
    # with the old one, until its person sets it up again.
    totp_key: str | None = None
    # Passkeys (horatio.auth.passkeys): the site they belong to (the relying party id, a
    # host name) and the origin browsers sign them for. Unset, `public_url`'s host and
    # origin, which is right unless the site is reached at more than one address.
    # Changing the id stops every passkey made for the old one.
    webauthn_rp_id: str | None = None
    webauthn_origin: str | None = None
    # Secure cookies are only sent over HTTPS. Turn off only for local HTTP development.
    cookie_secure: bool = True

    # The built frontend (frontend/dist). When set, the API serves it too.
    frontend_dist: str | None = None

    # World maps (horatio.map_tiles and horatio.address_lookups, #1520): real-world maps
    # of a troupe's city, and placing a Haven from its address. The server alone
    # reaches outside for them: it takes a city's tiles from Protomaps once, and asks
    # OpenStreetMap's Nominatim for addresses; no one's browser ever does. On unless
    # switched off (#1534), for a server that can't keep tiles or mustn't reach out:
    # off, world maps aren't offered and nothing is asked of either. They also need
    # somewhere to keep the tiles, and the map files (fonts, icons and the `pmtiles`
    # program), which the image has at /app/map-files, and start-local.sh and
    # e2e-local.sh fetch for development (deploy/map-files.sh); without those, world
    # maps say they aren't set up here.
    world_maps: bool = True
    map_tiles_dir: str | None = None
    map_files_dir: str | None = None
    # The private Cloud Storage bucket for what maps show (horatio.map_storage, #1607),
    # reached as the server's own Google account. With it, tiles are kept there, and
    # `map_tiles_dir` only holds a file while it is taken. Unset, they stay in the folder.
    maps_bucket: str | None = None
    # The PMTiles archive cities' tiles are taken from: an https address or a file on
    # the server. Unset, the newest of Protomaps' daily builds of the whole world. The
    # e2e suite names a small file of central Toronto's (frontend/e2e/world/).
    map_tiles_source: str | None = None
    # Keeping the tiles (horatio.map_tile_upkeep, #1536), at startup and then daily:
    # an area no map has shown for `map_tiles_unused_days` is removed, and a failed
    # one, or a half-written file, after `map_tiles_failed_days`; an area a map shows
    # is taken again from the newest build once its data is `map_tiles_refresh_months`
    # old (0: never by age; staff can still ask). Off, nothing is removed or refreshed.
    map_tiles_upkeep: bool = True
    map_tiles_unused_days: float = 30
    map_tiles_failed_days: float = 1
    map_tiles_refresh_months: float = 6
    # The Nominatim service addresses are asked of. Only change it for one of your own:
    # OpenStreetMap's allows a request a second at most, which Horatio keeps to.
    nominatim_url: str = "https://nominatim.openstreetmap.org"
    # The e2e suite's only (e2e-local.sh, .github/workflows/frontend.yml): addresses
    # are looked up in a made-up gazetteer inside the API (horatio.address_lookups.fake)
    # rather than asked of Nominatim, and lookups count as switched on even with world
    # maps off. Never on a real server: its places are made up.
    fake_addresses: bool = False

    # Where people reach the app, for links in messages sent outside it.
    public_url: str = "http://localhost:5173"
    # Where database backups are kept (horatio.backups): the nightly ones and those
    # the custodian makes. Unset, the custodian's Backups page says they are not set up.
    backup_dir: str | None = None
    # Where uploaded pictures are kept (horatio.pictures): characters' pictures and
    # clan logos. Unset, nothing can be uploaded and every picture is a placeholder.
    upload_dir: str | None = None
    # The build running, baked into the image by deploy/deploy.sh: the git commit
    # (with "-dirty" if uncommitted changes went in) and when it was built.
    commit: str | None = None
    built_at: datetime | None = None
    # Horatio's code, for linking a build to its commit.
    source_url: str = "https://github.com/michael-tracey/horatio"
    # Paradox's Dark Pack resources, imported by `python -m horatio.dark_pack`
    # (horatio.dark_pack). Never shipped with Horatio; unset, there are none.
    dark_pack_dir: str | None = None
    # How someone whose account is suspended can reach the custodian, such as an
    # email address or a web page (horatio.suspensions). Unset, they are told only
    # to contact the custodian.
    custodian_contact: str | None = None
    # How often the API sends deliveries waiting on connectors, in seconds; 0 stops it.
    delivery_interval: float = 15
    # How often one of the API's processes does the maintenance nobody waits for
    # (horatio.delivery.maintain_due_now), in seconds; 0 stops it, as does a
    # delivery_interval of 0.
    maintenance_interval: float = 300
    # Whether everyone hears of a new blog article on the bell (horatio.blog_bell). The
    # e2e suite turns it off: a notice to every account would change the bell's count
    # in whatever other test is running at the time.
    blog_bell: bool = True

    # The Horatio Discord app (horatio.connectors.discord): one bot that troupes
    # invite to their servers. All three are needed for the Discord connector.
    discord_client_id: str | None = None
    discord_client_secret: str | None = None
    discord_bot_token: str | None = None
    # The app's public key, from its General Information page, which checks that a
    # button press came from Discord (horatio.api.discord_interactions, #1465). Without
    # it Horatio's questions in conversations have no buttons; nothing else changes.
    discord_public_key: str | None = None
    # Where closed conversations' histories are kept (horatio.conversation_storage,
    # #1466): a private Cloud Storage bucket, reached as the server's own Google
    # account; or, in development and tests, a folder on disk standing in for it.
    # With neither, no conversation closes: those due wait, and Horatio says why.
    conversations_bucket: str | None = None
    conversations_dir: str | None = None

    # Google Drive (horatio.google_drive, #1430): one Google OAuth client for the
    # site, through which each troupe's storytellers connect a Google account, and
    # the key that seals each troupe's refresh token (made with `python -m
    # horatio.google_drive`), so a copy of the database alone can't reach anyone's
    # Drive. All three are needed; a new key disconnects every troupe.
    google_client_id: str | None = None
    google_client_secret: str | None = None
    google_token_key: str | None = None

    # Email (horatio.connectors.email): Horatio sends from its own address through
    # one SMTP service; troupes' storytellers get replies. Host and from-address
    # are needed for the email connector.
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_username: str | None = None
    smtp_password: str | None = None
    # STARTTLS on a plain connection (port 587), or TLS from the start (port 465).
    smtp_starttls: bool = True
    smtp_ssl: bool = False
    mail_from: str | None = None

    # Push notifications to people's phones (horatio.web_push): the server's own key,
    # a VAPID private key, made with `python -m horatio.web_push`. Unset, push isn't
    # available and Account › Notifications says so. Changing it stops every device
    # turned on with the old one, until its person turns it on there again.
    vapid_private_key: str | None = None
    # Who the push services may contact about Horatio's pushes: a mailto: address or
    # a web page. Unset, the site's address (public_url).
    vapid_subject: str | None = None

    @field_validator("commit", "built_at", mode="before")
    @classmethod
    def unset_when_blank(cls, value: object) -> object:
        """A local image build leaves the build arguments empty: not set."""
        return None if value == "" else value


@lru_cache
def get_settings() -> Settings:
    return Settings()
