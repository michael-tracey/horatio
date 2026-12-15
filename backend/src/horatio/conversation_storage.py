"""Where closed conversations' histories are kept (#1466, horatio.conversation_history):
a Cloud Storage bucket, not the database or the server's disk, so the nightly backups
(deploy/backup.sh.j2) don't grow with every channel closed.

One small interface, two places behind it:

- **A bucket** (`HORATIO_CONVERSATIONS_BUCKET`), reached with the server's own Google
  account, the one the backup script uploads with: a token from the metadata server,
  then Cloud Storage's JSON API over plain HTTPS. The bucket is private; Horatio hands
  its files to people only after checking they may see them.
- **A folder on disk** (`HORATIO_CONVERSATIONS_DIR`), standing in for the bucket in
  development and tests.

With neither set, there is nowhere to keep a history, so no conversation is closed:
those due wait, and the troupe's Discord settings say why.

Every file is written whole from a file on disk and checked afterwards against its
MD5 (`stat`), and read back a piece at a time (`stream`), so nothing large is held in
memory: the server has 512 MB.
"""

import base64
import hashlib
import shutil
import time
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol
from urllib.parse import quote

import httpx

from horatio.config import get_settings

CHUNK = 64 * 1024
METADATA = "http://metadata.google.internal/computeMetadata/v1"
STORAGE = "https://storage.googleapis.com/storage/v1"
UPLOAD = "https://storage.googleapis.com/upload/storage/v1"

# Tests swap this for a fake Google.
transport: httpx.BaseTransport | None = None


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


class Bucket:
    """A private Cloud Storage bucket, reached as the server's own Google account: a
    token from the metadata server (as deploy/backup.sh.j2 gets one), then the JSON
    API. Needs no library of Google's."""

    def __init__(self, name: str) -> None:
        self.name = name
        self._token: tuple[str, float] | None = None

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


# One per bucket, so its token lasts between calls.
_buckets: dict[str, Bucket] = {}


def storage() -> Storage | None:
    """Where histories are kept here: the bucket, or a folder standing in for it, or
    None when neither is set up."""
    settings = get_settings()
    if settings.conversations_bucket:
        name = settings.conversations_bucket
        return _buckets.setdefault(name, Bucket(name))
    if settings.conversations_dir:
        return Folder(Path(settings.conversations_dir))
    return None


NOT_SET_UP = (
    "Horatio has nowhere to keep closed conversations' histories here"
    " (HORATIO_CONVERSATIONS_BUCKET isn't set), so none is closed: those due wait."
)
