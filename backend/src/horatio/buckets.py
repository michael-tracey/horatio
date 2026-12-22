"""Files kept outside the database and the server's disk, in private Cloud Storage buckets
(#1466, #1607). One small interface, two places behind it:

- **A bucket** (`Bucket`), reached with the server's own Google account, the one the
  backup script uploads with: a token from the metadata server, then Cloud Storage's
  JSON API over plain HTTPS. A bucket is private: browsers never reach it, and Horatio
  hands its files on.
- **A folder on disk** (`Folder`), standing in for a bucket in development and tests.

`Within` is a part of either, under one prefix, for whoever must not reach the rest.
Closed conversations' histories are kept through this (horatio.conversation_storage), as
is what the maps show (horatio.map_storage).

Every file is written whole from a file on disk and checked afterwards against its
MD5 (`put_checked`), and read back a piece at a time (`stream`), so nothing large is
held in memory: the server has 512 MB. `open_range` reads part of one without taking a
thread, so a slow bucket holds up no other request.
"""

import asyncio
import base64
import hashlib
import shutil
import time
import weakref
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol
from urllib.parse import quote

import httpx

CHUNK = 64 * 1024
METADATA = "http://metadata.google.internal/computeMetadata/v1"
STORAGE = "https://storage.googleapis.com/storage/v1"
UPLOAD = "https://storage.googleapis.com/upload/storage/v1"

# Tests swap this for a fake Google.
transport: httpx.MockTransport | None = None

# Reading part of a file for a browser (`Bucket.open_range`): how long to wait for the
# bucket to answer, and for each piece after; how many are read at once, and how long
# another waits its turn. Cloud Storage usually answers in well under a tenth of a second.
READ_TIMEOUT = httpx.Timeout(10, connect=5)
READS_AT_ONCE = 20


class StorageError(Exception):
    """A file couldn't be written, read, checked or deleted; the message says why."""


@dataclass(frozen=True)
class Stored:
    """A file as kept: its size in bytes, and its MD5 as Cloud Storage gives it
    (base64)."""

    size: int
    md5: str


def md5_of(path: Path) -> str:
    """A file's MD5, base64 as Cloud Storage writes it."""
    digest = hashlib.md5(usedforsecurity=False)
    with path.open("rb") as f:
        while chunk := f.read(CHUNK):
            digest.update(chunk)
    return base64.b64encode(digest.digest()).decode()


@dataclass
class Ranged:
    """Part of a file, or all of it, being read. `close` must be called once done, read
    to the end or not."""

    # 206 for a part, 200 for the whole file.
    status: int
    length: int | None
    # The part's place in the file, as the Content-Range header puts it; None for all.
    content_range: str | None
    pieces: AsyncIterator[bytes]
    close: Callable[[], Awaitable[None]]


class RangeNotSatisfiable(Exception):
    """The part asked for lies outside the file."""


class Storage(Protocol):
    """A place to keep files by key, such as conversations/<troupe>/<id>/part-0001.json.gz."""

    def put(self, key: str, path: Path, content_type: str) -> None:
        """Write the file at `path` as `key`, replacing any there."""
        ...

    def stat(self, key: str) -> Stored | None:
        """What is kept as `key`, or None when nothing is."""
        ...

    def stream(self, key: str) -> Iterator[bytes]:
        """The file kept as `key`, a piece at a time. Raises StorageError, or
        FileNotFoundError when there is none."""
        ...

    def keys(self, prefix: str) -> list[str]:
        """Every key starting with `prefix`."""
        ...

    def delete(self, key: str) -> None:
        """Delete one file; one already gone is no failure."""
        ...


def read(storage: Storage, key: str) -> bytes:
    """A small file, such as a manifest or one part, whole."""
    return b"".join(storage.stream(key))


def put_checked(storage: Storage, key: str, path: Path, content_type: str) -> Stored:
    """Write a file, then check what is kept is the same, byte for byte (by its size
    and MD5). Raises StorageError."""
    want = Stored(path.stat().st_size, md5_of(path))
    storage.put(key, path, content_type)
    found = storage.stat(key)
    if found != want:
        raise StorageError(f"{key} didn't read back as it was written.")
    return want


def delete_prefix(storage: Storage, prefix: str) -> int:
    """Delete every file under `prefix`; returns how many."""
    found = storage.keys(prefix)
    for key in found:
        storage.delete(key)
    return len(found)


class Within:
    """The part of a bucket under one prefix, such as tiles/, as a storage of its own:
    its keys are given and listed without the prefix. Nothing outside the prefix can be
    listed, read, written or deleted through it, whatever key it is given."""

    def __init__(self, whole: "Bucket", prefix: str) -> None:
        if not prefix.endswith("/") or not prefix.strip("/"):
            raise ValueError("A part of a bucket is named by a prefix ending in /.")
        self.whole = whole
        self.prefix = prefix

    def full(self, key: str) -> str:
        if key.startswith("/") or ".." in key.split("/"):
            raise StorageError("That isn't a key Horatio writes.")
        return self.prefix + key

    def put(self, key: str, path: Path, content_type: str) -> None:
        self.whole.put(self.full(key), path, content_type)

    def stat(self, key: str) -> Stored | None:
        return self.whole.stat(self.full(key))

    def stream(self, key: str) -> Iterator[bytes]:
        return self.whole.stream(self.full(key))

    def keys(self, prefix: str) -> list[str]:
        found = self.whole.keys(self.full(prefix))
        return [key.removeprefix(self.prefix) for key in found if key.startswith(self.prefix)]

    def delete(self, key: str) -> None:
        self.whole.delete(self.full(key))

    async def open_range(self, key: str, wanted: str | None) -> Ranged:
        return await self.whole.open_range(self.full(key), wanted)


# --- a folder on disk ---------------------------------------------------------------------


class Folder:
    """A folder on disk standing in for the bucket, in development and tests."""

    def __init__(self, root: Path) -> None:
        self.root = root

    def path(self, key: str) -> Path:
        found = (self.root / key).resolve()
        if not found.is_relative_to(self.root.resolve()):
            raise StorageError("That isn't a key Horatio writes.")
        return found

    def put(self, key: str, path: Path, content_type: str) -> None:
        target = self.path(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        part = target.with_name(f".{target.name}.part")
        try:
            shutil.copyfile(path, part)
            part.replace(target)
        except OSError as error:
            part.unlink(missing_ok=True)
            raise StorageError(f"Couldn't write {key}: {error}") from error

    def stat(self, key: str) -> Stored | None:
        target = self.path(key)
        if not target.is_file():
            return None
        return Stored(target.stat().st_size, md5_of(target))

    def stream(self, key: str) -> Iterator[bytes]:
        target = self.path(key)
        if not target.is_file():
            raise FileNotFoundError(key)

        def pieces() -> Iterator[bytes]:
            with target.open("rb") as f:
                while chunk := f.read(CHUNK):
                    yield chunk

        return pieces()

    def keys(self, prefix: str) -> list[str]:
        base = self.root.resolve()
        start = self.path(prefix.rstrip("/")) if prefix.strip("/") else base
        if start.is_file():
            return [prefix]
        if not start.is_dir():
            return []
        return sorted(
            str(p.relative_to(base))
            for p in start.rglob("*")
            if p.is_file() and not p.name.startswith(".")
        )

    def delete(self, key: str) -> None:
        target = self.path(key)
        target.unlink(missing_ok=True)
        # Empty folders left behind go too, up to the root.
        parent = target.parent
        root = self.root.resolve()
        while parent != root and parent.is_relative_to(root):
            try:
                parent.rmdir()
            except OSError:
                break
            parent = parent.parent


# --- a Cloud Storage bucket ---------------------------------------------------------------


@dataclass
class _Reader:
    """What reading for browsers keeps between requests, for one event loop."""

    http: httpx.AsyncClient
    token: asyncio.Lock = field(default_factory=asyncio.Lock)


class Bucket:
    """A private Cloud Storage bucket, reached as the server's own Google account: a
    token from the metadata server (as deploy/backup.sh.j2 gets one), then the JSON
    API. Needs no library of Google's."""

    def __init__(self, name: str) -> None:
        self.name = name
        self._token: tuple[str, float] | None = None
        self._readers: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, _Reader] = (
            weakref.WeakKeyDictionary()
        )

    def client(self) -> httpx.Client:
        return httpx.Client(transport=transport, timeout=60)

    def token(self) -> str:
        if self._token is not None and self._token[1] > time.monotonic():
            return self._token[0]
        try:
            with self.client() as http:
                found = http.get(
                    f"{METADATA}/instance/service-accounts/default/token",
                    headers={"Metadata-Flavor": "Google"},
                    timeout=10,
                )
        except httpx.TransportError as error:
            raise StorageError(f"Couldn't reach Google's metadata server: {error}") from error
        if found.is_error:
            raise StorageError(
                f"Google's metadata server gave no token ({found.status_code}): is Horatio"
                " running on Google Cloud, with a service account?"
            )
        body = found.json()
        lasts = float(body.get("expires_in") or 300)
        self._token = (str(body["access_token"]), time.monotonic() + max(lasts - 60, 30))
        return self._token[0]

    def headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.token()}"}

    def object_url(self, key: str) -> str:
        return f"{STORAGE}/b/{self.name}/o/{quote(key, safe='')}"

    def call(self, method: str, url: str, params: dict[str, str] | None = None) -> httpx.Response:
        try:
            with self.client() as http:
                return http.request(method, url, headers=self.headers(), params=params)
        except httpx.TransportError as error:
            raise StorageError(f"Couldn't reach Cloud Storage: {error}") from error

    def put(self, key: str, path: Path, content_type: str) -> None:
        with path.open("rb") as f:
            try:
                with self.client() as http:
                    sent = http.post(
                        f"{UPLOAD}/b/{self.name}/o",
                        params={"uploadType": "media", "name": key},
                        headers={**self.headers(), "Content-Type": content_type},
                        content=iter(lambda: f.read(CHUNK), b""),
                    )
            except httpx.TransportError as error:
                raise StorageError(f"Couldn't reach Cloud Storage: {error}") from error
        if sent.is_error:
            raise StorageError(f"Cloud Storage refused {key} ({sent.status_code}).")

    def stat(self, key: str) -> Stored | None:
        found = self.call("GET", self.object_url(key))
        if found.status_code == 404:
            return None
        if found.is_error:
            raise StorageError(f"Cloud Storage wouldn't say what {key} is ({found.status_code}).")
        body = found.json()
        return Stored(int(body.get("size") or 0), str(body.get("md5Hash") or ""))

    def stream(self, key: str) -> Iterator[bytes]:
        http = self.client()
        try:
            response = http.send(
                http.build_request(
                    "GET", self.object_url(key), params={"alt": "media"}, headers=self.headers()
                ),
                stream=True,
            )
        except httpx.TransportError as error:
            http.close()
            raise StorageError(f"Couldn't reach Cloud Storage: {error}") from error
        if response.status_code == 404:
            response.close()
            http.close()
            raise FileNotFoundError(key)
        if response.is_error:
            response.close()
            http.close()
            raise StorageError(f"Cloud Storage wouldn't give {key} ({response.status_code}).")

        def pieces() -> Iterator[bytes]:
            try:
                yield from response.iter_bytes(CHUNK)
            except httpx.TransportError as error:
                raise StorageError(f"Cloud Storage stopped sending {key}: {error}") from error
            finally:
                response.close()
                http.close()

        return pieces()

    def reader(self) -> _Reader:
        """Connections kept open between requests, as making one takes longer than the
        reading. One lot for each event loop: the server has one, tests many."""
        loop = asyncio.get_running_loop()
        found = self._readers.get(loop)
        if found is None:
            limits = httpx.Limits(max_connections=READS_AT_ONCE, keepalive_expiry=60)
            http = httpx.AsyncClient(transport=transport, timeout=READ_TIMEOUT, limits=limits)
            found = self._readers[loop] = _Reader(http)
        return found

    async def _read(self, key: str, wanted: str | None) -> httpx.Response:
        reader = self.reader()
        if self._token is None or self._token[1] <= time.monotonic():
            # One asks for a new token, in a thread; the others wait for it.
            async with reader.token:
                await asyncio.to_thread(self.token)
        # As it is kept, never compressed on the way: a part must be of the file itself.
        headers = {**self.headers(), "Accept-Encoding": "identity"}
        if wanted is not None:
            headers["Range"] = wanted
        return await reader.http.send(
            reader.http.build_request(
                "GET", self.object_url(key), params={"alt": "media"}, headers=headers
            ),
            stream=True,
        )

    async def open_range(self, key: str, wanted: str | None) -> Ranged:
        """Part of the file kept as `key`: the bytes a Range header asks for, or all of
        it for None. Takes no thread while it waits. A failure that may pass is tried once
        more. Raises FileNotFoundError, RangeNotSatisfiable or StorageError."""
        response: httpx.Response | None = None
        trouble = ""
        for _ in range(2):
            try:
                response = await self._read(key, wanted)
            except httpx.PoolTimeout as error:
                raise StorageError("Too many are reading from Cloud Storage at once.") from error
            except httpx.TransportError as error:
                trouble = f"Couldn't reach Cloud Storage: {error or type(error).__name__}"
                continue
            if response.status_code in (200, 206):
                break
            await response.aclose()
            if response.status_code == 404:
                raise FileNotFoundError(key)
            if response.status_code == 416:
                raise RangeNotSatisfiable(key)
            trouble = f"Cloud Storage wouldn't give {key} ({response.status_code})."
            if response.status_code == 401:
                self._token = None
            elif response.status_code not in (408, 429) and response.status_code < 500:
                raise StorageError(trouble)
            response = None
        if response is None:
            raise StorageError(trouble)
        opened = response

        async def pieces() -> AsyncIterator[bytes]:
            try:
                async for piece in opened.aiter_bytes(CHUNK):
                    yield piece
            except httpx.TransportError as error:
                raise StorageError(f"Cloud Storage stopped sending {key}: {error}") from error

        length = opened.headers.get("Content-Length")
        return Ranged(
            status=opened.status_code,
            length=int(length) if length is not None else None,
            content_range=opened.headers.get("Content-Range"),
            pieces=pieces(),
            close=opened.aclose,
        )

    def keys(self, prefix: str) -> list[str]:
        found: list[str] = []
        page: str | None = None
        while True:
            params = {"prefix": prefix, "fields": "items(name),nextPageToken"}
            if page:
                params["pageToken"] = page
            listed = self.call("GET", f"{STORAGE}/b/{self.name}/o", params=params)
            if listed.is_error:
                raise StorageError(f"Cloud Storage wouldn't list {prefix} ({listed.status_code}).")
            body = listed.json()
            found += [str(i["name"]) for i in body.get("items") or []]
            page = body.get("nextPageToken")
            if not page:
                return found

    def delete(self, key: str) -> None:
        gone = self.call("DELETE", self.object_url(key))
        if gone.is_error and gone.status_code != 404:
            raise StorageError(f"Cloud Storage wouldn't delete {key} ({gone.status_code}).")


# One per bucket, so its token and its connections last between calls.
_buckets: dict[str, Bucket] = {}


def bucket(name: str) -> Bucket:
    """The bucket of this name, the same one each time."""
    return _buckets.setdefault(name, Bucket(name))
