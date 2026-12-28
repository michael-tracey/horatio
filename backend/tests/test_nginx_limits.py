"""nginx's limits on how many requests one person may send in a short time (issue #1601):
the playbook's config, filled in as a deploy does and run in the live server's version of
nginx, before a stand-in for the app. deploy/README.md, "Limits on requests", has what
the busiest pages send, which the numbers here come from."""

import asyncio
import json
import os
import re
import secrets
import time
from collections import Counter
from collections.abc import Iterator, Sequence
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.routing import iter_route_contexts
from jinja2 import Environment, StrictUndefined
from testcontainers.core.container import DockerContainer

from horatio.app import SECURITY_HEADERS, app
from horatio.auth.sessions import SESSION_TOKEN_BYTES
from horatio.config import Settings

ROOT = Path(__file__).resolve().parents[2]
NGINX = ROOT / "deploy" / "nginx-horatio.conf.j2"
# Ubuntu 22.04's version. CI names the same image on a mirror, as it does Postgres's.
NGINX_IMAGE = os.environ.get("HORATIO_TEST_NGINX_IMAGE") or "nginx:1.18"
COOKIE = Settings.model_fields["session_cookie_name"].default

STATUS = re.compile(rb"HTTP/1\.1 (\d{3}) ")

# The most sent at once in what was measured: 20 of the staff's heaviest pages, each in a
# tab, reloaded together; one page, the heaviest; and that page on 40 phones at once.
TWENTY_TABS = 564
HEAVIEST_PAGE = 55
PEOPLE = 40

# The app: it answers everything, and turns away sign-ins as it does after too many.
APP = """
server {
    listen 127.0.0.1:8100;
    location / { default_type application/json; return 200 '{"status": "ok"}'; }
    location = /api/auth/login {
        default_type application/json;
        return 429 '{"detail": "Too many sign-ins."}';
    }
}
"""


def rendered(**settings: object) -> str:
    env = Environment(undefined=StrictUndefined, trim_blocks=True, keep_trailing_newline=True)
    values: dict[str, object] = {
        "domain": "localhost",
        "acme_root": "/var/www/letsencrypt",
        "api_port": 8100,
        "tls": False,
        "maps_bucket": "",
        "map_tiles_dir": "/var/www/horatio-map-tiles",
        "map_tiles_cache": "/var/cache/nginx/horatio-map-tiles",
        "map_tiles_cache_size": "500m",
    }
    return env.from_string(NGINX.read_text()).render(values | settings)


@pytest.fixture(scope="module")
def container(tmp_path_factory: pytest.TempPathFactory) -> Iterator[DockerContainer]:
    conf = tmp_path_factory.mktemp("nginx")
    (conf / "app.conf").write_text(APP)
    (conf / "horatio.conf").write_text(rendered())
    nginx = (
        DockerContainer(NGINX_IMAGE)
        .with_volume_mapping(str(conf), "/etc/nginx/conf.d", "ro")
        .with_exposed_ports(80)
    )
    with nginx:
        yield nginx


@pytest.fixture
def site(container: DockerContainer) -> str:
    """nginx's address, with every count at nought."""
    # The counts outlast a reload, so nginx is started again.
    container.get_wrapped_container().restart(timeout=1)
    url = f"http://{container.get_container_host_ip()}:{port_of(container)}"
    for _ in range(100):
        try:
            httpx.get(url, headers={"Host": "localhost"})
            return url
        except httpx.TransportError:
            time.sleep(0.1)
    raise AssertionError("nginx didn't start")


def port_of(container: DockerContainer) -> str:
    """The port nginx's 80 is on now: a restart gives it another."""
    wrapped = container.get_wrapped_container()
    wrapped.reload()
    ports = wrapped.ports["80/tcp"]
    assert ports
    return ports[0]["HostPort"]


def session() -> str:
    return secrets.token_urlsafe(SESSION_TOKEN_BYTES)


def asked(token: str | None, path: str, method: str = "GET") -> bytes:
    cookie = f"Cookie: {COOKIE}={token}\r\n" if token else ""
    return f"{method} {path} HTTP/1.1\r\nHost: localhost\r\n{cookie}\r\n".encode()


async def answers(
    site: str,
    tokens: Sequence[str | None],
    path: str = "/api/auth/me",
    method: str = "GET",
    each: int = 50,
    within: float = 60,
) -> list[bytes]:
    """What came back within that many seconds on each connection. A request is sent for
    each token, `each` of them to a connection without waiting for the answers, as fast as
    nginx takes them: a client that waits is too slow to pass an address's limit."""
    host, port = site.removeprefix("http://").split(":")

    async def connection(mine: Sequence[str | None], got: bytearray) -> None:
        reader, writer = await asyncio.open_connection(host, int(port))
        try:
            writer.write(b"".join(asked(token, path, method) for token in mine))
            while len(STATUS.findall(got)) < len(mine):
                read = await reader.read(65536)
                if not read:
                    break
                got += read
        finally:
            writer.close()

    groups = [tokens[i : i + each] for i in range(0, len(tokens), each)]
    found = [bytearray() for _ in groups]
    tasks = [asyncio.create_task(connection(g, got)) for g, got in zip(groups, found, strict=True)]
    done, waiting = await asyncio.wait(tasks, timeout=within)
    for task in waiting:
        task.cancel()
    await asyncio.gather(*waiting, return_exceptions=True)
    for task in done:
        task.result()
    return [bytes(got) for got in found]


async def send(site: str, tokens: Sequence[str | None], **how: Any) -> Counter[int]:
    """How many of each status came back (`answers`)."""
    got = await answers(site, tokens, **how)
    return Counter(int(status) for one in got for status in STATUS.findall(one))


def test_twenty_tabs_at_once_are_let_through(site: str) -> None:
    found = asyncio.run(send(site, [session()] * TWENTY_TABS, each=1))
    assert found == {200: TWENTY_TABS}


def test_two_pages_at_once_never_wait(site: str) -> None:
    began = time.monotonic()
    found = asyncio.run(send(site, [session()] * HEAVIEST_PAGE * 2, each=1))
    assert found == {200: HEAVIEST_PAGE * 2}
    # Held to 20 a second, they would take over 5 s.
    assert time.monotonic() - began < 3


def test_a_game_of_forty_on_one_address_is_let_through(site: str) -> None:
    people = [session() for _ in range(PEOPLE)]
    found = asyncio.run(send(site, people * HEAVIEST_PAGE))
    assert found == {200: PEOPLE * HEAVIEST_PAGE}


def test_a_session_past_its_limit_is_turned_away_and_no_one_else(site: str) -> None:
    busy = session()

    async def flood() -> tuple[list[bytes], Counter[int]]:
        flooding = asyncio.create_task(answers(site, [busy] * 800, each=1, within=5))
        await asyncio.sleep(2)
        others = await send(site, [session() for _ in range(50)] + [None] * 50)
        return await flooding, others

    got, others = asyncio.run(flood())
    assert others == {200: 100}
    found = Counter(status for one in got for status in STATUS.findall(one))
    assert found[b"429"] > 100
    # The first go straight on, and the rest of those let through wait their turn.
    assert 150 <= found[b"200"] < 400

    refused = next(one for one in got if one.startswith(b"HTTP/1.1 429 ")).decode()
    head, body = refused.split("\r\n\r\n", 1)
    assert "Wait a few seconds, then try again." in json.loads(body)["detail"]
    sent = [line.split(": ", 1) for line in head.split("\r\n")[1:]]
    # The mark is what the frontend sends it again by (frontend/src/api/tooMany.ts).
    for name, value in {
        "Content-Type": "application/json",
        "X-Horatio-Too-Many": "1",
        "Retry-After": "1",
        **SECURITY_HEADERS,
    }.items():
        assert [v for n, v in sent if n == name] == [value]


@pytest.mark.parametrize("made_up", [True, False])
def test_an_address_past_its_limit_is_turned_away_whatever_sessions_it_makes_up(
    site: str, made_up: bool
) -> None:
    found = asyncio.run(send(site, [session() if made_up else None for _ in range(8000)]))
    assert found[200] >= 3000
    assert found[429] > 0


def test_the_apps_files_and_pictures_are_never_held_up(site: str) -> None:
    picture = "/api/characters/x/pictures/y/200.webp"

    async def all_of_them() -> tuple[Counter[int], Counter[int], Counter[int]]:
        # Past both limits first, so anything counted is turned away.
        await send(site, [session() for _ in range(8000)])
        return (
            await send(site, [None] * 300, path=picture),
            await send(site, [None] * 300, path="/assets/index-abc.js"),
            await send(site, [None] * 2000, path=picture, method="DELETE"),
        )

    pictures, files, changes = asyncio.run(all_of_them())
    assert pictures == {200: 300}
    assert files == {200: 300}
    assert changes[429] > 0


def test_the_apps_own_429_is_passed_on_as_it_is(site: str) -> None:
    answer = httpx.post(f"{site}/api/auth/login", headers={"Host": "localhost"})
    assert answer.status_code == 429
    assert answer.json() == {"detail": "Too many sign-ins."}
    # So the frontend never sends it again by itself.
    assert "x-horatio-too-many" not in answer.headers
    assert "retry-after" not in answer.headers


def test_no_session_is_logged(site: str, container: DockerContainer) -> None:
    token = session()
    asyncio.run(send(site, [token] * 800, each=1, within=3))
    out, err = container.get_logs()
    logged = (out + err).decode()
    assert '" 429 ' in logged
    assert token not in logged
    # Nor does the error log name what was turned away, with any secret in its path.
    assert "limiting requests" not in logged


@pytest.mark.parametrize("tls", [True, False])
@pytest.mark.parametrize("maps_bucket", ["", "a-bucket"])
def test_every_way_the_playbook_fills_it_in_is_limited_once(tls: bool, maps_bucket: str) -> None:
    conf = rendered(tls=tls, maps_bucket=maps_bucket)
    assert "{{" not in conf and "{%" not in conf
    # At the server's level, before any location: one with a limit of its own would lose these.
    server = conf[conf.rindex("\nserver {") :]
    assert len(re.findall(r"^    limit_req zone=", server, re.M)) == 2
    assert len(re.findall(r"^\s*limit_req zone=", conf, re.M)) == 2


def counted(method: str, path: str) -> bool:
    """As nginx's map of what is counted has it."""
    block = re.search(
        r'map "\$request_method \$uri" \$horatio_counted \{\n(.*?)\n\}', NGINX.read_text(), re.S
    )
    assert block
    rules = re.findall(r'^\s*"~(.*)" ("1"|1|"");$', block.group(1), re.M)
    assert len(rules) == 2
    for pattern, value in rules:
        if re.search(pattern.replace("\\\\", "\\"), f"{method} {path}"):
            return value != '""'
    return False


# Files the app sends that aren't a page's pictures, so are counted: a person's own backup
# and calendar.
COUNTED_FILES = {"/api/backups/{name}", "/api/calendar/{token}.ics"}


def test_all_of_the_apps_pictures_and_files_are_left_out_and_nothing_else() -> None:
    files, wrong = set(), []
    for route in iter_route_contexts(app.routes):
        path = route.path or ""
        if not path.startswith("/api/"):
            continue
        named = re.search(r"/(\{name\}|\{path:path\}|\{\w+\}\.\w+)$", path)
        is_file = bool(named) and path not in COUNTED_FILES
        for method in route.methods or ():
            uncounted = is_file and method in ("GET", "HEAD")
            if uncounted:
                files.add(path)
            if counted(method, re.sub(r"\{\w+(:\w+)?\}", "x", path)) == uncounted:
                wrong.append(f"{method} {path}")
    assert wrong == []
    assert len(files) > 20
    assert not counted("GET", "/assets/index-abc.js")
    assert not counted("GET", "/characters/abc")


def test_a_sessions_token_is_what_nginx_counts_by() -> None:
    conf = NGINX.read_text()
    assert f"$horatio_counted $cookie_{COOKIE}" in conf
    pattern = re.search(r'"~\^1 \(\?<horatio_token>(.*)\)\$"', conf)
    assert pattern
    assert re.fullmatch(pattern.group(1), session())
