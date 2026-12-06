"""The NUL character (U+0000) in what someone sends. PostgreSQL text can't hold one, so
it would fail with a 500 wherever it was saved (#1294, #1334).

A request's path, query and JSON body are refused by a middleware
(horatio.app.refuse_nul), and a form's text by `refuse_in_form`, for every API route.
A file's bytes may hold anything (a picture's often do), so an upload is left to the
import that reads it as text: each refuses a NUL in it, or takes it out, and says why.
"""

import json

from fastapi import HTTPException, Request, status
from starlette.datastructures import UploadFile

NUL = "\x00"
REFUSED = "Text can't contain the NUL character (U+0000)."
# How JSON writes one: the only way it can carry it.
ESCAPED = "\\u0000"


def holds_nul(value: object) -> bool:
    """Whether a value read from JSON (or TOML) has a NUL in any of its text, keys
    included."""
    if isinstance(value, str):
        return NUL in value
    if isinstance(value, dict):
        return any(holds_nul(k) or holds_nul(v) for k, v in value.items())
    if isinstance(value, list):
        return any(holds_nul(v) for v in value)
    return False


def json_holds_nul(text: str | bytes) -> bool:
    """Whether JSON carries a NUL. It is read only when the escape is in it; text that
    isn't JSON, or merely spells out the escape (`\\\\u0000`), doesn't."""
    found = ESCAPED in text if isinstance(text, str) else ESCAPED.encode() in text
    if not found:
        return False
    try:
        return holds_nul(json.loads(text))
    except (ValueError, RecursionError):
        return False


def cannot_store(what: str) -> str:
    """Why an upload is refused for a NUL in its text: "That table holds ..."."""
    return f"{what} holds the NUL character (U+0000), which Horatio can't store."


def without_nul(text: str) -> str:
    return text.replace(NUL, "")


async def refuse_in_form(request: Request) -> None:
    """For every API route: refuse a form with a NUL in its text, a field's name or a
    file's name, or in JSON a field holds (a troupe import's decisions), with a 422.
    The files' bytes aren't looked at. For a route that takes a form, this is the form
    FastAPI has read already, not a second reading of the request."""
    content_type = request.headers.get("content-type", "")
    if not content_type.startswith(("multipart/form-data", "application/x-www-form-urlencoded")):
        return
    form = await request.form()
    for key, value in form.multi_items():
        if isinstance(value, UploadFile):
            found = NUL in (value.filename or "")
        else:
            found = NUL in value or json_holds_nul(value)
        if found or NUL in key:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, REFUSED)
