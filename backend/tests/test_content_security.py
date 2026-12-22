"""What a page may load and run (horatio.content_security, issue #1563): the policy the
app sends, and nginx's copy of it. The e2e suite checks it against the built frontend
(frontend/e2e/content-security.spec.ts)."""

import re
from base64 import b64encode
from collections.abc import Callable
from hashlib import sha256
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from horatio.app import SECURITY_HEADERS, app, serve_frontend
from horatio.content_security import POLICY, with_scripts

NGINX = Path(__file__).resolve().parents[2] / "deploy" / "nginx-horatio.conf.j2"

THEME = 'document.documentElement.setAttribute("data-theme", "raven")'
PAGE = f"""<html><head><script>{THEME}</script>
<meta property="og:title" content="Horatio" />
<script type="module" src="/assets/index.js"></script></head></html>"""


def directives(policy: str) -> dict[str, list[str]]:
    parts = [part.split() for part in policy.split(";")]
    found = {name: sources for name, *sources in parts}
    assert len(found) == len(parts), "a directive is given twice: a browser reads only the first"
    return found


def hash_of(script: str) -> str:
    return f"'sha256-{b64encode(sha256(script.encode()).digest()).decode()}'"


def test_only_horatios_own_scripts_run() -> None:
    found = directives(POLICY)
    assert found["default-src"] == ["'none'"]
    assert found["script-src"] == ["'self'"]
    assert found["worker-src"] == ["'self'"]
    assert found["base-uri"] == ["'none'"]
    assert found["frame-ancestors"] == ["'none'"]
    # What isn't listed, such as frames and objects, falls to default-src: none.
    assert not {"object-src", "frame-src", "script-src-elem", "script-src-attr"} & set(found)


def test_no_directive_lets_in_any_site() -> None:
    for name, sources in directives(POLICY).items():
        for source in sources:
            # An https source names one host whole; the schemes are for pictures alone.
            assert (
                source.startswith("'")
                or re.fullmatch(r"https://[a-z.]+", source)
                or (name == "img-src" and source in {"data:", "blob:"})
            ), f"{name} {source}"


def test_nginx_sends_the_apps_policy_and_the_same_one_of_its_own() -> None:
    conf = NGINX.read_text()
    block = re.search(
        r"map \$upstream_http_content_security_policy \$horatio_content_security_policy"
        r" \{\n(.*?)\n\}",
        conf,
        re.S,
    )
    assert block
    assert [line.strip() for line in block.group(1).splitlines()] == [
        "default $upstream_http_content_security_policy;",
        f'"" "{POLICY}";',
    ]
    sent = re.findall(r"^\s*add_header Content-Security-Policy (.*);$", conf, re.M)
    assert sent == ["$horatio_content_security_policy always"]


def test_nginx_sends_each_of_the_apps_security_headers_once() -> None:
    conf = NGINX.read_text()
    for name, value in SECURITY_HEADERS.items():
        assert conf.count(f"proxy_hide_header {name};") == 1
        if name != "Content-Security-Policy":
            assert conf.count(f'add_header {name} "{value}" always;') == 1


def test_a_page_lets_in_the_scripts_built_into_it_and_no_others(tmp_path: Path) -> None:
    (tmp_path / "index.html").write_text(PAGE)
    (tmp_path / "sw.js").write_text("self.skipWaiting()")
    site = FastAPI()
    serve_frontend(tmp_path, site)
    client = TestClient(site)

    for path in ["/", "/characters/123", "/index.html"]:
        sent = client.get(path).headers["content-security-policy"]
        assert sent == with_scripts(PAGE)
        assert directives(sent) == directives(POLICY) | {"script-src": ["'self'", hash_of(THEME)]}


@pytest.mark.parametrize("path", ["/docs", "/redoc"])
def test_the_api_docs_may_load_their_viewer_and_run_their_own_script(path: str) -> None:
    response = TestClient(app).get(path)
    assert response.status_code == 200
    allowed = directives(response.headers["content-security-policy"])
    assert "'unsafe-inline'" not in allowed["script-src"]
    assert "'unsafe-eval'" not in allowed["script-src"]
    for address in re.findall(r'<script src="([^"]+)"', response.text):
        assert any(address.startswith(s) for s in allowed["script-src"] if s.endswith("/"))
    for script in re.findall(r"<script>(.*?)</script>", response.text, re.S):
        assert hash_of(script) in allowed["script-src"]


def test_every_other_answer_has_the_general_policy(client_for: Callable[[], TestClient]) -> None:
    client = client_for()
    for path in ["/health", "/no-such-thing", "/auth/me"]:
        assert client.get(path).headers["content-security-policy"] == POLICY
        assert client.get(path).headers["x-content-type-options"] == "nosniff"
