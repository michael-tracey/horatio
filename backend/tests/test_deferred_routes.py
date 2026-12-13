"""The API modules' routes analyse their endpoints only when asked (#1428).

FastAPI serves and documents an included route from its own analysis, so a
DeferredRoute (horatio.api.routing) keeps only the settings an include reads. These
must be what FastAPI's APIRoute makes of the same arguments, and serving and
documenting the app must never need the rest: if a FastAPI upgrade starts to, startup
is slow again but nothing breaks, and this says so.
"""

from collections.abc import Callable, Iterator
from typing import Any

import pytest
from fastapi import Depends
from fastapi.routing import APIRoute, iter_route_contexts
from fastapi.testclient import TestClient
from pydantic import BaseModel

from horatio.api.routing import APIRouter, DeferredRoute
from horatio.app import app

# What a DeferredRoute works out without analysing its endpoint.
SETTINGS = (
    "path",
    "endpoint",
    "summary",
    "response_description",
    "deprecated",
    "operation_id",
    "response_model_include",
    "response_model_exclude",
    "response_model_by_alias",
    "response_model_exclude_unset",
    "response_model_exclude_defaults",
    "response_model_exclude_none",
    "include_in_schema",
    "response_class",
    "dependency_overrides_provider",
    "callbacks",
    "openapi_extra",
    "generate_unique_id_function",
    "strict_content_type",
    "stream_item_type",
    "tags",
    "responses",
    "dependencies",
    "name",
    "path_format",
    "methods",
    "status_code",
    "description",
    "response_model",
)


def deferred_routes() -> Iterator[DeferredRoute]:
    for context in iter_route_contexts(app.routes):
        if isinstance(context.original_route, DeferredRoute):
            yield context.original_route


def settings(route: APIRoute) -> dict[str, Any]:
    found = {name: getattr(route, name) for name in SETTINGS}
    found["path_regex"] = route.path_regex.pattern
    found["param_convertors"] = {k: type(v) for k, v in route.param_convertors.items()}
    return found


def test_every_api_module_route_is_deferred() -> None:
    routes = list(deferred_routes())
    assert len(routes) > 900
    others = [
        c.path
        for c in iter_route_contexts(app.routes)
        if not isinstance(c.original_route, DeferredRoute) and c.path
    ]
    assert sorted(others) == [
        "/api/health",
        "/docs",
        "/docs/oauth2-redirect",
        "/openapi.json",
        "/redoc",
    ]


def test_settings_are_what_fastapi_makes_of_them() -> None:
    for route in deferred_routes():
        path, endpoint, kwargs = route._arguments  # pyright: ignore[reportPrivateUsage]
        assert settings(route) == settings(APIRoute(path, endpoint, **kwargs)), route.path


def test_serving_and_documenting_never_analyse_the_route_again(
    client_for: Callable[[], TestClient],
) -> None:
    client = client_for()
    # Past every module's routes, so FastAPI makes each one's context.
    assert client.get("/health").status_code == 200
    # A module's route, served from its context: its dependencies refuse the request.
    assert client.get("/auth/me").status_code == 401
    app.openapi()
    assert [r.path for r in deferred_routes() if not r.deferred] == []


class Thing(BaseModel):
    name: str


def needed() -> str:
    return "needed"


def test_a_route_analyses_its_endpoint_when_asked() -> None:
    router = APIRouter(prefix="/things", tags=["things"])

    @router.post("/{thing_id}", status_code=201)
    def make(thing_id: int, thing: Thing, given: str = Depends(needed)) -> Thing:
        """Make a thing.\fNot documented."""
        return thing

    route = router.routes[0]
    assert isinstance(route, DeferredRoute)
    assert route.deferred
    before = settings(route)

    assert [p.name for p in route.dependant.path_params] == ["thing_id"]
    assert not route.deferred
    assert route.body_field is not None
    assert route.response_field is not None
    assert settings(route) == before
    assert before["description"] == "Make a thing."
    assert before["methods"] == {"POST"}
    assert before["response_model"] is Thing


def test_a_streaming_route_is_analysed_at_once() -> None:
    router = APIRouter()

    @router.get("/stream")
    def stream() -> Iterator[Thing]:
        yield Thing(name="one")

    route = router.routes[0]
    assert isinstance(route, DeferredRoute)
    assert not route.deferred
    assert route.stream_item_type is Thing


@pytest.mark.parametrize("name", ["__deepcopy__", "nothing_at_all"])
def test_a_missing_attribute_is_still_missing(name: str) -> None:
    router = APIRouter()

    @router.get("/plain")
    def plain() -> dict[str, str]:
        return {}

    route = router.routes[0]
    with pytest.raises(AttributeError):
        getattr(route, name)
