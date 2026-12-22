"""The delivery worker's rounds (horatio.delivery): what people wait for on the delivery
interval, and the maintenance nobody waits for on its own, by one process at a time
(#1566)."""

import asyncio
import threading
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import Engine, delete, text
from sqlalchemy.orm import Session, sessionmaker

from horatio import (
    app,
    audit_retention,
    blog_bell,
    conversations,
    delivery,
    discord_channels,
    discord_dms,
    discord_emoji,
    free_changes,
    item_expiry,
    lasting_conditions,
    letters,
    map_placement,
    map_tile_upkeep,
    map_tiles,
    notification_emails,
    posts,
    suspensions,
    web_push,
    yorick_imports,
)
from horatio.config import Settings, get_settings
from horatio.models import ServerSetting

NOW = datetime(2026, 12, 22, 20, tzinfo=UTC)

MAINTENANCE = [
    (suspensions, "end_due_now"),
    (free_changes, "close_due_now"),
    (item_expiry, "check_due_now"),
    (lasting_conditions, "check_due_now"),
    (yorick_imports, "expire_due_now"),
    (audit_retention, "purge_due_now"),
]
ROUND = [
    (posts, "publish_due_now"),
    (letters, "deliver_due_now"),
    (blog_bell, "tell_due_now"),
    (delivery, "send_due"),
    (notification_emails, "send_due"),
    (web_push, "send_due"),
    (discord_dms, "send_due"),
    (discord_channels, "make_due_now"),
    (discord_channels, "keep_in_step_now"),
    (conversations, "work_due_now"),
    (discord_emoji, "push_due_now"),
]


def name(module: object, job: str) -> str:
    return f"{getattr(module, '__name__', '')}.{job}"


@pytest.fixture
def database(engine: Engine, monkeypatch: pytest.MonkeyPatch) -> Iterator[Engine]:
    """The worker's own sessions, on the test database. They commit, so what a pass
    keeps is deleted afterwards."""
    maker = sessionmaker(bind=engine, expire_on_commit=False)
    monkeypatch.setattr("horatio.db.get_sessionmaker", lambda: maker)
    monkeypatch.setattr(yorick_imports, "get_sessionmaker", lambda: maker)
    kept = (delivery.MAINTENANCE, audit_retention.LAST)
    yield engine
    with Session(engine) as db, db.begin():
        db.execute(delete(ServerSetting).where(ServerSetting.key.in_(kept)))


@pytest.fixture
def ran(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Every job of both rounds replaced by one that notes it ran, in order."""
    found: list[str] = []

    def noting(what: str):
        def job(*_: object) -> int:
            found.append(what)
            return 1

        return job

    for module, job in MAINTENANCE + ROUND:
        monkeypatch.setattr(module, job, noting(name(module, job)))
    return found


@pytest.fixture
def failed(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """What the worker logs as failed. Not read with caplog: loading the test database's
    schema turns off the loggers made before it (alembic's fileConfig)."""
    found: list[str] = []
    monkeypatch.setattr(delivery.log, "exception", lambda *said: found.append(str(said)))
    return found


def at(monkeypatch: pytest.MonkeyPatch, when: datetime) -> None:
    monkeypatch.setattr(delivery, "now", lambda: when)


def fail(*_: object) -> int:
    raise RuntimeError("broken")


def test_the_delivery_round_leaves_the_maintenance_out(database: Engine, ran: list[str]) -> None:
    assert delivery.send_due_now() == 8
    assert ran == [name(*job) for job in ROUND]


def test_maintenance_waits_for_its_interval_whichever_process_did_the_last(
    database: Engine, ran: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    every = [name(*job) for job in MAINTENANCE]
    # The first there has ever been is due at once.
    at(monkeypatch, NOW)
    assert delivery.maintain_due_now(300) is True
    assert ran == every
    # Nothing is kept in the process: one that restarts, or another beside it, finds
    # the last pass in the database, and does the next once it is due.
    at(monkeypatch, NOW + timedelta(seconds=299))
    assert delivery.maintain_due_now(300) is False
    assert ran == every
    at(monkeypatch, NOW + timedelta(seconds=300))
    assert delivery.maintain_due_now(300) is True
    assert ran == every * 2
    # A clock put back doesn't stop it until the time comes round again.
    at(monkeypatch, NOW - timedelta(days=1))
    assert delivery.maintain_due_now(300) is True
    assert ran == every * 3


def test_two_processes_never_do_the_same_pass(
    database: Engine, ran: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    started, finish = threading.Event(), threading.Event()

    def slow() -> int:
        started.set()
        assert finish.wait(30)
        return 0

    monkeypatch.setattr(suspensions, "end_due_now", slow)
    done: list[bool] = []
    first = threading.Thread(target=lambda: done.append(delivery.maintain_due_now(300)))
    first.start()
    try:
        assert started.wait(30)
        # The other is partway through: this one does nothing, and doesn't wait for it.
        assert delivery.maintain_due_now(300) is False
        assert ran == []
    finally:
        finish.set()
        first.join(30)
    assert done == [True]
    assert ran == [name(*job) for job in MAINTENANCE[1:]]
    # Nor does it repeat the pass once the other has finished.
    assert delivery.maintain_due_now(300) is False


def test_a_pass_cut_short_is_done_again(
    database: Engine, ran: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    def stopped() -> int:
        raise KeyboardInterrupt

    with monkeypatch.context() as patched:
        patched.setattr(item_expiry, "check_due_now", stopped)
        with pytest.raises(KeyboardInterrupt):
            delivery.maintain_due_now(300)
    ran.clear()
    # Its lock went with it, and it was not kept as done.
    assert delivery.maintain_due_now(300) is True
    assert ran == [name(*job) for job in MAINTENANCE]


def test_deliveries_go_out_while_maintenance_holds_its_lock(
    database: Engine, ran: list[str]
) -> None:
    with database.connect() as other:
        other.execute(
            text("select pg_advisory_xact_lock(hashtext(:key))"), {"key": delivery.MAINTENANCE}
        )
        assert delivery.maintain_due_now(300) is False
        assert delivery.send_due_now() == 8
    assert ran == [name(*job) for job in ROUND]


@pytest.mark.parametrize("broken", MAINTENANCE, ids=lambda job: name(*job))
def test_a_maintenance_job_that_fails_stops_no_other(
    broken: tuple[object, str],
    database: Engine,
    ran: list[str],
    monkeypatch: pytest.MonkeyPatch,
    failed: list[str],
) -> None:
    monkeypatch.setattr(*broken, fail)
    assert delivery.maintain_due_now(300) is True
    assert ran == [name(*job) for job in MAINTENANCE if job != broken]
    assert len(failed) == 1


@pytest.mark.parametrize("broken", ROUND, ids=lambda job: name(*job))
def test_a_job_that_fails_stops_no_delivery(
    broken: tuple[object, str],
    database: Engine,
    ran: list[str],
    monkeypatch: pytest.MonkeyPatch,
    failed: list[str],
) -> None:
    monkeypatch.setattr(*broken, fail)
    delivery.send_due_now()
    assert ran == [name(*job) for job in ROUND if job != broken]
    assert len(failed) == 1


def test_the_real_jobs_run(database: Engine, failed: list[str]) -> None:
    assert delivery.send_due_now() == 0
    assert delivery.maintain_due_now(300) is True
    assert failed == []


@pytest.mark.parametrize(("interval", "looks"), [(300, 60), (5, 5)])
def test_maintenance_is_looked_at_as_the_api_starts_and_goes_on_after_a_failure(
    interval: float, looks: float, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked: list[float] = []
    slept: list[float] = []

    def maintain(every: float) -> bool:
        asked.append(every)
        raise RuntimeError("no database")

    async def sleep(seconds: float) -> None:
        slept.append(seconds)
        if len(slept) == 2:
            raise asyncio.CancelledError

    monkeypatch.setattr(delivery, "maintain_due_now", maintain)
    monkeypatch.setattr(delivery.asyncio, "sleep", sleep)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(delivery.maintain_forever(interval))
    assert asked == [interval, interval]
    assert slept == [looks, looks]


@pytest.mark.parametrize(
    ("sends", "maintains", "expected"),
    [
        (15, 300, {"send": 15, "slow": 60, "maintain": 300}),
        (15, 0, {"send": 15, "slow": 60}),
        (0, 300, {}),
    ],
)
def test_the_api_starts_each_worker_on_its_own_interval(
    sends: float, maintains: float, expected: dict[str, float], monkeypatch: pytest.MonkeyPatch
) -> None:
    started: dict[str, float] = {}

    def worker(what: str):
        async def forever(interval: float) -> None:
            started[what] = interval

        return forever

    async def nothing() -> None:
        pass

    for what in ("send", "slow", "maintain"):
        monkeypatch.setattr(delivery, f"{what}_forever", worker(what))
    monkeypatch.setattr(map_tiles, "resume", lambda: None)
    monkeypatch.setattr(map_placement, "resume", lambda: None)
    monkeypatch.setattr(map_tile_upkeep, "upkeep_forever", nothing)
    monkeypatch.setattr(get_settings(), "delivery_interval", sends)
    monkeypatch.setattr(get_settings(), "maintenance_interval", maintains)

    async def run() -> None:
        async with app.lifespan(app.app):
            await asyncio.sleep(0)

    asyncio.run(run())
    assert started == expected


def test_the_default_intervals() -> None:
    defaults = Settings.model_fields
    assert defaults["delivery_interval"].default == 15
    assert defaults["maintenance_interval"].default == 300
