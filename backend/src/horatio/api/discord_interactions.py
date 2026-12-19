"""Discord's interactions endpoint (#1465): where Discord sends a press of one of
Horatio's buttons, the only time Horatio hears from Discord rather than calling it.

Discord calls `POST /api/discord/interactions` (the Interactions Endpoint URL set on
the Horatio app in Discord's Developer Portal), signing every request with the app's
key. Horatio checks each signature against the app's public key
(`HORATIO_DISCORD_PUBLIC_KEY`) and refuses one that fails with a 401, as Discord tests
when the address is saved. Without the key set, every request is refused, and
Horatio posts its questions with no buttons: they are answered on Horatio's pages.

It answers Discord's PING, and a button press within Discord's 3 seconds, by editing
the message (`UPDATE_MESSAGE`) or with a reply only the presser sees. End the
conversation (#1507) opens a form for its summary instead, and the form sent edits the
message. It reads and
writes Horatio's own database only: anything that calls Discord waits for the
delivery worker. Someone pressing is found by their Discord account
(`users.discord_user_id`); one Horatio can't match is told to link their account.

Discord sends no cookie and no `X-Horatio` header, so it is let past the check
against other sites' requests (horatio.app) and needs no sign-in; the signature is
what lets it in. A source sending more than Discord ever would is held back.
"""

import json
import threading
import time
from collections import deque
from typing import Annotated, Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from fastapi import Depends, HTTPException, Request, status

from horatio import conversation_departures, conversation_ending
from horatio.api.routing import APIRouter
from horatio.auth.deps import DbSession
from horatio.auth.two_step import allowed_first
from horatio.config import get_settings

router = APIRouter(tags=["connectors"])

PATH = "/api/discord/interactions"
# Discord's interaction types, and the answers to them.
PING, COMPONENT, FORM_SENT = 1, 3, 5
PONG, REPLY, UPDATE, FORM = 1, 4, 7, 9
# A reply only the presser sees.
EPHEMERAL = 1 << 6
# How many requests one source may send in a window before it is held back.
WINDOW_SECONDS = 10.0
MOST_IN_WINDOW = 60
# How far a request's timestamp may be from now, so one overheard can't be sent again
# later.
FRESH_SECONDS = 300

_sent: dict[str, deque[float]] = {}
_sent_lock = threading.Lock()


def held_back(source: str | None, at: float | None = None) -> bool:
    """Whether `source` has sent more than `MOST_IN_WINDOW` in the last window; counts
    this one. Kept in the process, as the one API process answers Discord."""
    at = time.monotonic() if at is None else at
    key = source or "unknown"
    with _sent_lock:
        found = _sent.setdefault(key, deque())
        while found and at - found[0] > WINDOW_SECONDS:
            found.popleft()
        if len(found) >= MOST_IN_WINDOW:
            return True
        found.append(at)
        # Forget sources that have gone quiet, so the table can't grow without end.
        if len(_sent) > 1000:
            for each in [k for k, v in _sent.items() if not v or at - v[-1] > WINDOW_SECONDS]:
                del _sent[each]
        return False


def verified(body: bytes, signature: str | None, timestamp: str | None) -> bool:
    """Whether Discord signed this request with the Horatio app's key, lately."""
    key = get_settings().discord_public_key
    if not key or not signature or not timestamp:
        return False
    try:
        if abs(time.time() - int(timestamp)) > FRESH_SECONDS:
            return False
        Ed25519PublicKey.from_public_bytes(bytes.fromhex(key)).verify(
            bytes.fromhex(signature), timestamp.encode() + body
        )
    except (ValueError, InvalidSignature):
        return False
    return True


async def raw_body(request: Request) -> bytes:
    return await request.body()


def reply(text: str) -> dict[str, Any]:
    return {
        "type": REPLY,
        "data": {"content": text, "flags": EPHEMERAL, "allowed_mentions": {"parse": []}},
    }


@router.post("/discord/interactions", include_in_schema=False)
@allowed_first
def discord_interactions(
    request: Request, db: DbSession, body: Annotated[bytes, Depends(raw_body)]
) -> dict[str, Any]:
    """Discord's PING, a press of one of Horatio's buttons, and a form of its sent."""
    if held_back(request.client.host if request.client else None):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many requests.")
    if not verified(
        body,
        request.headers.get("X-Signature-Ed25519"),
        request.headers.get("X-Signature-Timestamp"),
    ):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid request signature.")
    try:
        payload = json.loads(body)
    except ValueError:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Not JSON.") from None
    if not isinstance(payload, dict):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Not an interaction.")
    kind = payload.get("type")
    if kind == PING:
        return {"type": PONG}
    if kind not in (COMPONENT, FORM_SENT):
        return reply("Horatio has nothing to do with that.")
    data = payload.get("data") or {}
    custom_id = str(data.get("custom_id") or "")
    presser = ((payload.get("member") or {}).get("user") or payload.get("user") or {}).get("id")
    by = str(presser) if presser else None
    if conversation_ending.is_end(custom_id):
        # End the conversation (#1507): a press opens a form for the summary, and the
        # form sent ends it.
        if kind == COMPONENT:
            answer = conversation_ending.press(db, custom_id, by)
            db.rollback()
            if answer.refusal is not None:
                return reply(answer.refusal)
            return {"type": FORM, "data": dict(answer.data)}
        answer = conversation_ending.submit(db, custom_id, by, conversation_ending.summary_of(data))
        if answer.refusal is not None:
            db.rollback()
            return reply(answer.refusal)
        db.commit()
        return {"type": UPDATE, "data": dict(answer.data)}
    if kind != COMPONENT:
        return reply("Horatio has nothing to do with that.")
    pressed = conversation_departures.press(db, custom_id, by)
    if pressed.refusal is not None:
        db.rollback()
        return reply(pressed.refusal)
    db.commit()
    return {"type": UPDATE, "data": dict(pressed.message)}
