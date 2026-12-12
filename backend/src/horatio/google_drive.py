"""Google Drive (#1430): where a troupe keeps its downtime cycles' archives, as Google
Docs in one folder.

One Google OAuth client serves the site (HORATIO_GOOGLE_CLIENT_ID and _SECRET). A
troupe's storyteller connects a Google account through Google's consent page, asking
for one scope, `drive.file`: Horatio sees and changes only the files and folders it
made itself, nothing else in that Drive. Horatio makes the troupe's folder ("Horatio –
<troupe>"), and a doc in it for each cycle, by uploading the archive as HTML for Drive
to turn into a Google Doc, so the Docs API isn't needed. Exporting the cycle again
uploads over the same doc, and Drive keeps the old version in its history.

The refresh token Google gives is sealed with HORATIO_GOOGLE_TOKEN_KEY (AES-GCM, bound
to the troupe) before it is stored, and never leaves the server. Each export asks
Google for a short-lived access token with it.

Google is reached over HTTPS with `httpx`; tests swap `transport` for a fake Google.
"""

import base64
import contextlib
import json
import secrets
import sys
import uuid
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlencode

import httpx
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from horatio.config import get_settings

AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN = "https://oauth2.googleapis.com/token"
REVOKE = "https://oauth2.googleapis.com/revoke"
DRIVE = "https://www.googleapis.com/drive/v3"
UPLOAD = "https://www.googleapis.com/upload/drive/v3"
# Only the files and folders Horatio makes itself.
SCOPE = "https://www.googleapis.com/auth/drive.file"
FOLDER_TYPE = "application/vnd.google-apps.folder"
DOC_TYPE = "application/vnd.google-apps.document"
# What Drive takes in one upload with its details (a multipart upload).
LARGEST_UPLOAD = 5 * 1024 * 1024
# The settings Google Drive needs, as the custodian sets them on the server.
NEEDS = ("HORATIO_GOOGLE_CLIENT_ID", "HORATIO_GOOGLE_CLIENT_SECRET", "HORATIO_GOOGLE_TOKEN_KEY")
NOT_SET_UP = "Google Drive isn't set up on this server."

# Tests swap this for a fake Google.
transport: httpx.BaseTransport | None = None


class GoogleError(Exception):
    """Google said no, or couldn't be reached. `revoked`: the connection no longer
    works (its access was taken back in the Google account), and a storyteller must
    connect it again. `gone`: the file or folder asked about is deleted or out of
    reach."""

    def __init__(
        self, reason: str, *, status: int | None = None, revoked: bool = False, gone: bool = False
    ) -> None:
        super().__init__(reason)
        self.reason = reason
        self.status = status
        self.revoked = revoked
        self.gone = gone


# --- the server's setup --------------------------------------------------------------------


def new_key() -> str:
    """A new key for HORATIO_GOOGLE_TOKEN_KEY: 32 random bytes, base64url."""
    return base64.urlsafe_b64encode(secrets.token_bytes(32)).decode()


def _cipher() -> AESGCM | None:
    raw = get_settings().google_token_key
    if not raw:
        return None
    try:
        key = base64.urlsafe_b64decode(raw.strip())
    except ValueError:
        return None
    return AESGCM(key) if len(key) == 32 else None


def configured() -> bool:
    settings = get_settings()
    return bool(settings.google_client_id and settings.google_client_secret) and (
        _cipher() is not None
    )


def unavailable() -> str | None:
    """Why this server can't connect Google Drive, in plain words, or None."""
    return None if configured() else NOT_SET_UP


def redirect_uri() -> str:
    """Where Google sends a storyteller back after they agree (or don't). It must be
    listed among the OAuth client's authorised redirect URIs in Google Cloud."""
    return f"{get_settings().public_url.rstrip('/')}/api/google/callback"


# --- the refresh token, sealed ----------------------------------------------------------------


def _bound_to(troupe_id: uuid.UUID) -> bytes:
    return b"horatio google drive " + troupe_id.bytes


def seal(troupe_id: uuid.UUID, token: str) -> bytes:
    cipher = _cipher()
    if cipher is None:
        raise GoogleError(NOT_SET_UP)
    nonce = secrets.token_bytes(12)
    return nonce + cipher.encrypt(nonce, token.encode(), _bound_to(troupe_id))


def unseal(troupe_id: uuid.UUID, sealed: bytes) -> str | None:
    """The refresh token, or None if this server's key didn't seal it."""
    cipher = _cipher()
    if cipher is None:
        return None
    try:
        return cipher.decrypt(sealed[:12], sealed[12:], _bound_to(troupe_id)).decode()
    except InvalidTag:
        return None


# --- connecting -------------------------------------------------------------------------------


def consent_url(state: str) -> str:
    """Google's page for a storyteller to let Horatio make files in their Drive.
    `offline` and `consent` so Google gives a refresh token every time."""
    query = {
        "client_id": get_settings().google_client_id,
        "redirect_uri": redirect_uri(),
        "response_type": "code",
        "scope": SCOPE,
        "access_type": "offline",
        "prompt": "consent",
        "state": state,
    }
    return f"{AUTHORIZE}?{urlencode(query)}"


def client() -> httpx.Client:
    return httpx.Client(transport=transport, timeout=30)


def _send(method: str, url: str, **kwargs: Any) -> httpx.Response:
    try:
        with client() as http:
            return http.request(method, url, **kwargs)
    except httpx.TransportError as error:
        raise GoogleError(f"Could not reach Google: {error}") from error


def _message(response: httpx.Response) -> str:
    try:
        body = response.json()
    except ValueError:
        return f"Google answered {response.status_code}."
    error = body.get("error") if isinstance(body, dict) else None
    if isinstance(error, dict) and isinstance(error.get("message"), str):
        return error["message"]
    if isinstance(body, dict) and isinstance(body.get("error_description"), str):
        return body["error_description"]
    return f"Google answered {response.status_code}."


def _checked(response: httpx.Response) -> dict[str, Any]:
    if response.is_error:
        raise GoogleError(
            _message(response), status=response.status_code, gone=response.status_code == 404
        )
    found = response.json()
    return found if isinstance(found, dict) else {}


@dataclass(frozen=True)
class Grant:
    refresh_token: str
    access_token: str


def exchange_code(code: str) -> Grant:
    """The tokens for a storyteller who just agreed, from the code Google sent back.
    Raises GoogleError if Google won't give them, or they didn't let Horatio make
    files in their Drive (Google lets them untick it)."""
    settings = get_settings()
    response = _send(
        "POST",
        TOKEN,
        data={
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": redirect_uri(),
            "client_id": settings.google_client_id or "",
            "client_secret": settings.google_client_secret or "",
        },
    )
    if response.is_error:
        raise GoogleError("Google did not confirm the connection.", status=response.status_code)
    body = response.json()
    if SCOPE not in str(body.get("scope", "")).split():
        raise GoogleError("Horatio wasn't allowed to make files in that Google Drive.")
    refresh, access = body.get("refresh_token"), body.get("access_token")
    if not isinstance(refresh, str) or not isinstance(access, str):
        raise GoogleError("Google did not confirm the connection.")
    return Grant(refresh_token=refresh, access_token=access)


def access_token(refresh_token: str) -> str:
    """A short-lived access token for the connection. Raises GoogleError, `revoked`,
    once the connection no longer works."""
    settings = get_settings()
    response = _send(
        "POST",
        TOKEN,
        data={
            "grant_type": "refresh_token",
            "refresh_token": refresh_token,
            "client_id": settings.google_client_id or "",
            "client_secret": settings.google_client_secret or "",
        },
    )
    body: dict[str, Any] = {}
    try:
        found = response.json()
        body = found if isinstance(found, dict) else {}
    except ValueError:
        pass
    if response.is_error or not isinstance(body.get("access_token"), str):
        if body.get("error") in ("invalid_grant", "unauthorized_client"):
            raise GoogleError(
                "The Google connection no longer works: a storyteller needs to connect it again.",
                status=response.status_code,
                revoked=True,
            )
        raise GoogleError(_message(response), status=response.status_code)
    return body["access_token"]


def revoke(token: str) -> None:
    """Take back Horatio's access, as disconnecting does. Done if Google can be
    reached; Google ends it on its own otherwise once it isn't used for six months."""
    with contextlib.suppress(GoogleError):
        _send("POST", REVOKE, data={"token": token})


def _auth(access: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {access}"}


def account_email(access: str) -> str:
    """Which Google account it is, as Drive says (no other scope needed)."""
    body = _checked(
        _send(
            "GET", f"{DRIVE}/about", params={"fields": "user(emailAddress)"}, headers=_auth(access)
        )
    )
    user = body.get("user")
    email = user.get("emailAddress") if isinstance(user, dict) else None
    return email if isinstance(email, str) and email else "a Google account"


# --- folders and docs -------------------------------------------------------------------------


@dataclass(frozen=True)
class File:
    id: str
    name: str
    url: str


def _file(body: dict[str, Any]) -> File:
    file_id = body.get("id")
    if not isinstance(file_id, str) or not file_id:
        raise GoogleError("Google did not say which file it made.")
    name, url = body.get("name") or "", body.get("webViewLink") or ""
    return File(id=file_id, name=str(name), url=str(url))


FIELDS = "id,name,webViewLink,trashed"


def make_folder(access: str, name: str) -> File:
    return _file(
        _checked(
            _send(
                "POST",
                f"{DRIVE}/files",
                params={"fields": FIELDS},
                json={"name": name, "mimeType": FOLDER_TYPE},
                headers=_auth(access),
            )
        )
    )


def reachable(access: str, file_id: str) -> File | None:
    """The file or folder, if Horatio can still reach it and it isn't in the bin."""
    try:
        body = _checked(
            _send(
                "GET", f"{DRIVE}/files/{file_id}", params={"fields": FIELDS}, headers=_auth(access)
            )
        )
    except GoogleError as error:
        if error.gone or error.status == 403:
            return None
        raise
    return None if body.get("trashed") else _file(body)


def _multipart(metadata: dict[str, Any], html: str) -> tuple[bytes, str]:
    boundary = f"horatio-{secrets.token_hex(12)}"
    body = (
        (
            f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"
            f"{json.dumps(metadata)}\r\n"
            f"--{boundary}\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n"
        ).encode()
        + html.encode()
        + f"\r\n--{boundary}--\r\n".encode()
    )
    if len(body) > LARGEST_UPLOAD:
        raise GoogleError("This cycle's archive is too big to send to Google Drive in one go.")
    return body, f"multipart/related; boundary={boundary}"


def make_doc(access: str, folder_id: str, name: str, html: str) -> File:
    """A new Google Doc in the folder, made from the HTML."""
    body, kind = _multipart({"name": name, "mimeType": DOC_TYPE, "parents": [folder_id]}, html)
    return _file(
        _checked(
            _send(
                "POST",
                f"{UPLOAD}/files",
                params={"uploadType": "multipart", "fields": FIELDS},
                content=body,
                headers={**_auth(access), "Content-Type": kind},
            )
        )
    )


def rewrite_doc(access: str, file_id: str, name: str, html: str) -> File:
    """The Google Doc rewritten from the HTML, in place: Drive keeps what it held
    before in the doc's version history."""
    body, kind = _multipart({"name": name}, html)
    return _file(
        _checked(
            _send(
                "PATCH",
                f"{UPLOAD}/files/{file_id}",
                params={"uploadType": "multipart", "fields": FIELDS},
                content=body,
                headers={**_auth(access), "Content-Type": kind},
            )
        )
    )


def main(argv: list[str]) -> int:
    if argv:
        print("Usage: python -m horatio.google_drive", file=sys.stderr)
        return 2
    print(f"HORATIO_GOOGLE_TOKEN_KEY={new_key()}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
