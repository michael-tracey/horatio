"""Where a fetch may connect to (#1562): only public addresses, each looked up once and
connected to as checked. The DNS answers are made up, and nothing here leaves the
machine: only the certificate tests open a socket, to a server of their own on it."""

import socket
import ssl
import threading
from collections.abc import Callable, Iterable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpcore
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from horatio import fetching

SOURCE = fetching.Source("the kit's hosts", ("kit.test", "files.test"))
KIT = "https://kit.test/kit.zip"
PUBLIC = "93.184.215.14"
PUBLIC_6 = "2606:2800:21f:cb07:6820:80da:af6b:8b2c"
OK = b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nkit"


def sent_on(to: str) -> bytes:
    return f"HTTP/1.1 302 Found\r\nLocation: {to}\r\nContent-Length: 0\r\n\r\n".encode()


class Stream(httpcore.NetworkStream):
    """A connection to a made-up server, which gives one answer."""

    def __init__(self, net: "Net", answer: bytes) -> None:
        self.net = net
        self.answer = answer

    def read(self, max_bytes: int, timeout: float | None = None) -> bytes:
        data, self.answer = self.answer[:max_bytes], self.answer[max_bytes:]
        return data

    def write(self, buffer: bytes, timeout: float | None = None) -> None:
        self.net.sent += buffer

    def close(self) -> None:
        pass

    def start_tls(
        self,
        ssl_context: ssl.SSLContext,
        server_hostname: str | None = None,
        timeout: float | None = None,
    ) -> httpcore.NetworkStream:
        assert ssl_context.check_hostname and ssl_context.verify_mode == ssl.CERT_REQUIRED
        self.net.tls_names.append(server_hostname)
        return self


class Net(httpcore.NetworkBackend):
    """Made-up DNS and a made-up network: what was looked up, and what was connected to."""

    def __init__(self) -> None:
        # Each host's answers, one list for each lookup; the last goes on being given.
        self.dns: dict[str, list[list[str]]] = {}
        self.answers: list[bytes] = []
        self.down: set[str] = set()
        self.looked_up: list[str] = []
        self.connected: list[tuple[str, int]] = []
        self.tls_names: list[str | None] = []
        self.sent = b""

    def look_up(self, host: str, port: int) -> list[str]:
        self.looked_up.append(host)
        if host not in self.dns:
            raise socket.gaierror(socket.EAI_NONAME, "Name or service not known")
        given = self.dns[host]
        return given.pop(0) if len(given) > 1 else given[0]

    def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[httpcore.SOCKET_OPTION] | None = None,
    ) -> httpcore.NetworkStream:
        self.connected.append((host, port))
        if host in self.down:
            raise httpcore.ConnectTimeout("timed out")
        return Stream(self, self.answers.pop(0))


@pytest.fixture(autouse=True)
def no_proxy(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("http_proxy", "https_proxy", "all_proxy", "no_proxy"):
        monkeypatch.delenv(name, raising=False)
        monkeypatch.delenv(name.upper(), raising=False)


@pytest.fixture
def net(monkeypatch: pytest.MonkeyPatch) -> Net:
    found = Net()
    monkeypatch.setattr(fetching, "look_up", found.look_up)
    monkeypatch.setattr(fetching, "network", found)
    return found


def get(url: str = KIT) -> bytes:
    with fetching.client(SOURCE) as http:
        return fetching.get(http, url, cap=1000)


@pytest.mark.parametrize("address", [PUBLIC, PUBLIC_6])
def test_a_public_address_is_looked_up_once_and_connected_to(net: Net, address: str) -> None:
    net.dns["kit.test"] = [[address]]
    net.answers = [OK]
    assert get() == b"kit"
    assert net.looked_up == ["kit.test"]
    assert net.connected == [(address, 443)]
    # The server is still asked for, and TLS still checks, the name.
    assert net.tls_names == ["kit.test"]
    assert b"Host: kit.test\r\n" in net.sent


REFUSED = [
    "127.0.0.1",
    "127.8.8.8",
    "0.0.0.0",
    "10.0.0.1",
    "172.16.0.1",
    "172.31.255.254",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "192.0.2.1",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fe80::1",
    "fe80::1%eth0",
    "fec0::1",
    "fc00::1",
    "fd00:ec2::254",
    "ff02::1",
    "ff0e::1",
    "2001:db8::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:224.0.0.1",
    # An IPv4 address inside: IPv4-compatible, NAT64, 6to4 and Teredo.
    "::7f00:1",
    "64:ff9b::a00:1",
    "2002:a00:1::1",
    "2001:0:4136:e378:8000:63bf:3fff:fdd2",
]


@pytest.mark.parametrize("address", REFUSED)
def test_an_address_that_is_not_public_is_never_connected_to(net: Net, address: str) -> None:
    net.dns["kit.test"] = [[address]]
    with pytest.raises(fetching.Failed) as failed:
        get()
    assert str(failed.value) == (
        "kit.test leads to an address that isn't public, so Horatio won't fetch from it."
    )
    assert net.connected == []


@pytest.mark.parametrize(
    "answers", [[PUBLIC, "10.0.0.1"], ["::1", PUBLIC], [PUBLIC_6, PUBLIC, "::ffff:10.0.0.1"]]
)
def test_one_such_answer_among_public_ones_refuses_the_host(net: Net, answers: list[str]) -> None:
    net.dns["kit.test"] = [answers]
    with pytest.raises(fetching.Failed, match="isn't public"):
        get()
    assert net.connected == []


def test_a_public_address_mapped_into_ipv6_is_connected_to_as_ipv4(net: Net) -> None:
    net.dns["kit.test"] = [[f"::ffff:{PUBLIC}"]]
    net.answers = [OK]
    assert get() == b"kit"
    assert net.connected == [(PUBLIC, 443)]


def test_a_redirect_is_looked_up_and_checked_too(net: Net) -> None:
    net.dns = {"kit.test": [[PUBLIC]], "files.test": [["93.184.215.20"]]}
    net.answers = [sent_on("https://files.test/kit.zip"), OK]
    assert get() == b"kit"
    assert net.connected == [(PUBLIC, 443), ("93.184.215.20", 443)]
    assert net.tls_names == ["kit.test", "files.test"]


def test_a_redirect_to_a_listed_host_that_leads_inside_is_refused(net: Net, tmp_path: Path) -> None:
    net.dns = {"kit.test": [[PUBLIC]], "files.test": [["169.254.169.254"]]}
    net.answers = [sent_on("https://files.test/kit.zip")]
    with (
        fetching.client(SOURCE) as http,
        pytest.raises(fetching.Failed, match="files.test leads to an address that isn't public"),
    ):
        fetching.download(http, KIT, tmp_path / "kit.zip", cap=1000, deadline=float("inf"))
    assert net.connected == [(PUBLIC, 443)]
    assert not (tmp_path / "kit.zip").exists()


def test_a_redirect_to_a_host_not_listed_is_not_even_looked_up(net: Net) -> None:
    net.dns = {"kit.test": [[PUBLIC]], "other.test": [[PUBLIC]]}
    net.answers = [sent_on("https://other.test/kit.zip")]
    with pytest.raises(fetching.Failed, match="which isn't the kit's hosts"):
        get()
    assert net.looked_up == ["kit.test"]
    assert net.connected == [(PUBLIC, 443)]


def test_a_dns_answer_that_changes_is_checked_again(net: Net) -> None:
    net.dns["kit.test"] = [[PUBLIC], ["127.0.0.1"]]
    net.answers = [OK]
    assert get() == b"kit"
    with pytest.raises(fetching.Failed, match="isn't public"):
        get()
    assert net.connected == [(PUBLIC, 443)]


def test_the_next_address_is_tried_when_one_does_not_answer(net: Net) -> None:
    net.dns["kit.test"] = [[PUBLIC_6, PUBLIC]]
    net.down = {PUBLIC_6}
    net.answers = [OK]
    assert get() == b"kit"
    assert net.connected == [(PUBLIC_6, 443), (PUBLIC, 443)]
    net.down.add(PUBLIC)
    with pytest.raises(fetching.Failed, match="kit.zip took too long to answer"):
        get()


def test_a_name_that_leads_nowhere_says_so_as_before(net: Net) -> None:
    with pytest.raises(fetching.Failed, match="Could not reach https://kit.test/kit.zip: .*known"):
        get()
    assert net.connected == []


@pytest.mark.parametrize("name", ["HTTPS_PROXY", "https_proxy", "ALL_PROXY"])
def test_with_a_proxy_nothing_is_fetched_unless_the_host_goes_round_it(
    net: Net, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    monkeypatch.setenv(name, "http://10.0.0.9:3128")
    net.dns["kit.test"] = [[PUBLIC]]
    net.answers = [OK]
    with pytest.raises(fetching.Failed, match="This server uses a proxy"):
        get()
    assert net.looked_up == [] and net.connected == []
    monkeypatch.setenv("NO_PROXY", "kit.test")
    assert get() == b"kit"
    assert net.connected == [(PUBLIC, 443)]


def test_the_lookup_gives_each_address_once(monkeypatch: pytest.MonkeyPatch) -> None:
    def answers(host: str, port: int, **_: object) -> list[object]:
        return [
            (socket.AF_INET6, socket.SOCK_STREAM, 6, "", (PUBLIC_6, port, 0, 0)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", (PUBLIC, port)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", (PUBLIC, port)),
        ]

    monkeypatch.setattr(socket, "getaddrinfo", answers)
    assert fetching.look_up("kit.test", 443) == [PUBLIC_6, PUBLIC]


# --- the certificate ------------------------------------------------------------------------------


class ToHere(httpcore.SyncBackend):
    """Connects to a port of this machine, whatever address it is given."""

    def __init__(self, port: int) -> None:
        self.port = port

    def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[httpcore.SOCKET_OPTION] | None = None,
    ) -> httpcore.NetworkStream:
        assert host == PUBLIC
        return super().connect_tcp("127.0.0.1", self.port, timeout, None, socket_options)


@pytest.fixture
def serve(
    net: Net, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Callable[[str], list[str | None]]]:
    """Start a TLS server whose certificate, which the client trusts, is for the name
    given. The names clients ask it for."""
    listening = socket.create_server(("127.0.0.1", 0))
    listening.settimeout(10)
    threads: list[threading.Thread] = []

    def start(name: str) -> list[str | None]:
        key = ec.generate_private_key(ec.SECP256R1())
        subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
        now = datetime.now(UTC)
        certificate = (
            x509.CertificateBuilder()
            .subject_name(subject)
            .issuer_name(subject)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(days=1))
            .not_valid_after(now + timedelta(days=1))
            .add_extension(x509.SubjectAlternativeName([x509.DNSName(name)]), critical=False)
            .sign(key, hashes.SHA256())
        )
        trusted, private = tmp_path / "cert.pem", tmp_path / "key.pem"
        trusted.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
        private.write_bytes(
            key.private_bytes(
                serialization.Encoding.PEM,
                serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption(),
            )
        )
        monkeypatch.setenv("SSL_CERT_FILE", str(trusted))
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(trusted, private)
        asked: list[str | None] = []
        context.sni_callback = lambda sock, server_name, ctx: asked.append(server_name)

        def answer() -> None:
            # A client that refuses the certificate hangs up on the handshake.
            try:
                connection, _ = listening.accept()
                with connection, context.wrap_socket(connection, server_side=True) as tls:
                    tls.recv(65536)
                    tls.sendall(OK)
            except OSError:
                pass

        threads.append(threading.Thread(target=answer, daemon=True))
        threads[-1].start()
        return asked

    net.dns["kit.test"] = [[PUBLIC]]
    monkeypatch.setattr(fetching, "network", ToHere(listening.getsockname()[1]))
    yield start
    for thread in threads:
        thread.join(10)
    listening.close()


def test_the_certificate_is_checked_against_the_name(
    serve: Callable[[str], list[str | None]],
) -> None:
    asked = serve("kit.test")
    assert get() == b"kit"
    assert asked == ["kit.test"]


@pytest.mark.parametrize("name", ["files.test", PUBLIC])
def test_a_certificate_for_anything_else_is_refused(
    serve: Callable[[str], list[str | None]], name: str
) -> None:
    asked = serve(name)
    with pytest.raises(fetching.Failed, match="Could not reach .*certificate verify failed"):
        get()
    assert asked == ["kit.test"]
