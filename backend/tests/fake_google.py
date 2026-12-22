"""A stand-in for Google Cloud Storage: tests swap it in for horatio.buckets' transport."""

import base64
import hashlib
import re
from urllib.parse import unquote

import httpx


class FakeGoogle:
    """The metadata server's token, and enough of Cloud Storage's JSON API for one bucket."""

    def __init__(self, bucket: str) -> None:
        self.bucket = bucket
        self.objects: dict[str, bytes] = {}
        self.tokens = 0
        # Every request to Cloud Storage: the method, and the file's or the listing's name.
        self.asked: list[tuple[str, str]] = []
        # Set to have it not answer, or answer the next requests with these errors.
        self.down = False
        self.errors: list[int] = []
        # Set to have what is uploaded arrive cut short.
        self.cuts_short = False

    def handle(self, request: httpx.Request) -> httpx.Response:
        url = request.url
        if url.host == "metadata.google.internal":
            assert request.headers["Metadata-Flavor"] == "Google"
            self.tokens += 1
            return httpx.Response(200, json={"access_token": "tok", "expires_in": 3599})
        assert request.headers["Authorization"] == "Bearer tok"
        assert url.host == "storage.googleapis.com"
        if self.down:
            raise httpx.ConnectError("No route to host", request=request)
        if self.errors:
            return httpx.Response(self.errors.pop(0))
        if url.path == f"/upload/storage/v1/b/{self.bucket}/o":
            name = url.params["name"]
            self.asked.append(("PUT", name))
            data = request.read()
            self.objects[name] = data[: len(data) // 2] if self.cuts_short else data
            return httpx.Response(200, json={"name": name})
        if url.path == f"/storage/v1/b/{self.bucket}/o":
            prefix = url.params.get("prefix", "")
            self.asked.append(("LIST", prefix))
            found = [{"name": k} for k in sorted(self.objects) if k.startswith(prefix)]
            return httpx.Response(200, json={"items": found})
        path = url.raw_path.decode()
        assert path.startswith(f"/storage/v1/b/{self.bucket}/o/")
        key = unquote(path.split("/o/", 1)[1].split("?")[0])
        self.asked.append((request.method, key))
        if key not in self.objects:
            return httpx.Response(404, json={"error": {"code": 404}})
        if request.method == "DELETE":
            del self.objects[key]
            return httpx.Response(204)
        data = self.objects[key]
        if url.params.get("alt") == "media":
            return self.media(data, request.headers.get("Range"))
        md5 = base64.b64encode(hashlib.md5(data).digest()).decode()
        return httpx.Response(200, json={"name": key, "size": str(len(data)), "md5Hash": md5})

    def media(self, data: bytes, wanted: str | None) -> httpx.Response:
        if wanted is None:
            return httpx.Response(200, content=data)
        asked = re.fullmatch(r"bytes=(\d*)-(\d*)", wanted)
        assert asked is not None, wanted
        first, last = asked.groups()
        start = int(first) if first else max(len(data) - int(last), 0)
        end = min(int(last), len(data) - 1) if first and last else len(data) - 1
        if start >= len(data):
            return httpx.Response(416)
        return httpx.Response(
            206,
            content=data[start : end + 1],
            headers={"Content-Range": f"bytes {start}-{end}/{len(data)}"},
        )
