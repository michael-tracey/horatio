import os
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from functools import cache
from pathlib import Path
from typing import NoReturn

import httpx
import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from pwdlib import PasswordHash
from pwdlib.hashers.argon2 import Argon2Hasher
from pwdlib.hashers.bcrypt import BcryptHasher
from sqlalchemy import Connection, Engine, create_engine, select
from sqlalchemy.orm import Session
from testcontainers.community.postgres import PostgresContainer

from horatio import address_lookups, map_tiles
from horatio.app import app
from horatio.auth import passwords
from horatio.config import get_settings
from horatio.db import get_session, keep_loaded, may_wait
from horatio.models import RuleSet
from horatio.rules.files import DATA_DIR, load_rule_set
from horatio.rules.model import RuleSetData
from horatio.rules.store import forget_rules, sync_rule_set

# The test client talks plain HTTP, which would never send a Secure cookie back.
os.environ["HORATIO_COOKIE_SECURE"] = "false"
get_settings.cache_clear()  # importing the app has already read the settings once

# Real argon2 settings are slow on purpose; tests sign up hundreds of people.
passwords._hasher = PasswordHash(  # pyright: ignore[reportPrivateUsage]
    (Argon2Hasher(time_cost=1, memory_cost=1024, parallelism=1), BcryptHasher())
)

BACKEND_DIR = Path(__file__).resolve().parent.parent
# Encrypts authenticator apps' secrets in tests (horatio.auth.two_step).
TOTP_KEY = "dGVzdHMgb25seTogbm90IGEgcmVhbCBrZXkgISEhISE="

# Whatever backend/.env sets up for development, tests reach no outside service:
# a test that wants Discord or email sets it up against a fake.
OUTSIDE_SERVICES = (
    "discord_client_id",
    "discord_client_secret",
    "discord_bot_token",
    "google_client_id",
    "google_client_secret",
    "google_token_key",
    "smtp_host",
    "smtp_username",
    "smtp_password",
    "mail_from",
)


@pytest.fixture(autouse=True)
def no_outside_services(monkeypatch: pytest.MonkeyPatch) -> None:
    keep_inside(monkeypatch)


def keep_inside(monkeypatch: pytest.MonkeyPatch) -> None:
    """What `no_outside_services` does, for a fixture that outlasts one test."""
    settings = get_settings()
    for name in OUTSIDE_SERVICES:
        if name in type(settings).model_fields:
            monkeypatch.setattr(settings, name, None)
    monkeypatch.setattr(settings, "public_url", "http://localhost:5173")
    # Nor do they write backups anywhere real; a test that wants them sets a directory.
    monkeypatch.setattr(settings, "backup_dir", None)
    # Nor pictures; a test that uploads them sets a directory.
    monkeypatch.setattr(settings, "upload_dir", None)
    # Every test client signs in from one address; a test of the limits turns them on.
    monkeypatch.setattr(settings, "auth_limits", False)
    # Custodians are made partway through a test (api_helpers.sign_up), already signed
    # in; a test of two-step sign-in asks it of them (test_api_two_step).
    monkeypatch.setattr(settings, "two_step_for_custodians", False)
    monkeypatch.setattr(settings, "totp_key", TOTP_KEY)
    # Nor Protomaps or Nominatim (#1520): world maps, on by default (#1534), are off
    # here, and a test that turns them on stubs both, as these stand-ins fail any test
    # that reaches for them.
    monkeypatch.setattr(settings, "world_maps", False)
    monkeypatch.setattr(settings, "fake_addresses", False)
    for name in ("map_tiles_dir", "map_files_dir", "map_tiles_source", "maps_bucket"):
        monkeypatch.setattr(settings, name, None)
    monkeypatch.setattr(address_lookups, "transport", httpx.MockTransport(no_outside_service))
    monkeypatch.setattr(map_tiles, "run", no_outside_service)


def no_outside_service(*args: object, **kwargs: object) -> NoReturn:
    raise AssertionError("A test reached for Nominatim or Protomaps; stub it.")


# Postgres 18 from Docker Hub; CI names the same image on a mirror instead, as Docker
# Hub refuses anonymous pulls past a limit on the runners' shared addresses (#1480).
POSTGRES_IMAGE = os.environ.get("HORATIO_TEST_POSTGRES_IMAGE") or "postgres:18"


@pytest.fixture(scope="session")
def database_url() -> Iterator[str]:
    """A throwaway Postgres 18 for the whole test run."""
    with PostgresContainer(POSTGRES_IMAGE) as postgres:
        yield postgres.get_connection_url(driver="psycopg")


@pytest.fixture(scope="session")
def alembic_config(database_url: str) -> Config:
    config = Config(BACKEND_DIR / "alembic.ini")
    config.set_main_option("sqlalchemy.url", database_url)
    return config


def load_rules(engine: Engine) -> None:
    """Load the generic rule sets, committed, once for the whole run."""
    with Session(engine) as session, session.begin():
        sync_rule_set(session, load_rule_set(DATA_DIR / "bns_met_vampire.toml"))


@pytest.fixture(scope="session")
def engine(database_url: str, alembic_config: Config) -> Iterator[Engine]:
    command.upgrade(alembic_config, "head")
    engine = create_engine(database_url)
    load_rules(engine)
    yield engine
    engine.dispose()


@pytest.fixture
def connection(engine: Engine) -> Iterator[Connection]:
    with engine.connect() as connection:
        yield connection


@pytest.fixture
def session(connection: Connection) -> Iterator[Session]:
    """A session whose work is rolled back after each test."""
    with rolled_back(connection) as session:
        yield session


@contextmanager
def rolled_back(connection: Connection) -> Iterator[Session]:
    """The `session` fixture's, for one that outlasts one test."""
    transaction = connection.begin()
    session = Session(bind=connection, join_transaction_mode="create_savepoint")
    # As a request's session does (horatio.db.get_session).
    keep_loaded(session)
    may_wait(session)
    yield session
    session.close()
    transaction.rollback()


@pytest.fixture
def client_for(session: Session) -> Iterator[Callable[[], TestClient]]:
    """Make API clients, one per person, all sharing the test's database session.

    Each client keeps its own cookies, so each one is signed in as one person.
    The `X-Horatio` header is what the app requires on every change.
    """
    with clients_on(session) as make:
        yield make


@contextmanager
def clients_on(session: Session) -> Iterator[Callable[[], TestClient]]:
    """The `client_for` fixture's, for one that outlasts one test."""
    app.dependency_overrides[get_session] = lambda: session
    clients: list[TestClient] = []

    def make() -> TestClient:
        client = TestClient(app, base_url="http://testserver/api", headers={"X-Horatio": "1"})
        clients.append(client)
        return client

    yield make
    for client in clients:
        client.close()
    app.dependency_overrides.clear()


@cache
def ghoul_rule_set() -> RuleSetData:
    return load_rule_set(DATA_DIR / "bns_met_ghoul.toml")


@pytest.fixture
def ghoul_rules(session: Session) -> None:
    """The ghoul rule set beside the vampire's, as a deployed Horatio has it, for one
    test and rolled back after it. Not loaded for every test: its traits share the
    vampire's names, so a test that looks a trait up by name alone would find two."""
    sync_rule_set(session, ghoul_rule_set())


@pytest.fixture
def without_bank(session: Session) -> None:
    """Keep all unspent creation XP on a first acceptance, for tests about
    something else whose balances would otherwise lose it (MET: VTM p. 107)."""
    for rule_set in session.scalars(select(RuleSet)):
        rule_set.banked_xp = None
    session.flush()
    forget_rules(session)
