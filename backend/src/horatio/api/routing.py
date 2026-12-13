"""The API modules' routers, which cost little to make (#1428).

Every module's router is included in the app's under /api (horatio.app). FastAPI
serves and documents an included route from a context it builds afresh, from the
route's settings and the including routers' prefix and dependencies
(fastapi.routing._EffectiveRouteContext.from_api_route). Making that context analyses
the endpoint: its parameters, dependencies and response model, which is most of what
starting the app costs. FastAPI's own APIRoute does the same analysis when it is made,
for nothing, since an included route's own analysis is never used.

A DeferredRoute keeps the settings an include reads, worked out as APIRoute works them
out, and analyses its endpoint only if something asks for the rest.
tests/test_deferred_routes.py checks that every route's settings match an APIRoute's
and that serving and documenting the app never needs the rest.
"""

import inspect
import threading
from collections.abc import Callable
from enum import IntEnum
from typing import Any

from fastapi import APIRouter as FastAPIRouter
from fastapi import Response
from fastapi.datastructures import DefaultPlaceholder
from fastapi.dependencies.utils import get_typed_return_annotation
from fastapi.routing import APIRoute
from starlette.routing import compile_path, get_name

_ARGUMENTS = inspect.signature(APIRoute.__init__)
_COMPLETING = threading.Lock()

# The settings an include copies from the route as they were given.
_GIVEN = (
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
)


def _plain_function(endpoint: Callable[..., Any]) -> bool:
    """Whether the endpoint is a function that returns its answer, not a generator that
    streams one, which APIRoute works out from the endpoint's analysis."""
    functions = (endpoint, inspect.unwrap(endpoint))
    return all(
        inspect.isfunction(f)
        and not inspect.isgeneratorfunction(f)
        and not inspect.isasyncgenfunction(f)
        for f in functions
    )


class DeferredRoute(APIRoute):
    """An APIRoute that analyses its endpoint only when asked for that analysis.

    A streaming endpoint, or one that isn't a plain function, is analysed at once, as
    APIRoute would.
    """

    def __init__(self, path: str, endpoint: Callable[..., Any], **kwargs: Any) -> None:
        self._arguments = (path, endpoint, kwargs)
        if not _plain_function(endpoint):
            super().__init__(path, endpoint, **kwargs)
            return
        bound = _ARGUMENTS.bind(self, path, endpoint, **kwargs)
        bound.apply_defaults()
        given = bound.arguments
        for name in _GIVEN:
            setattr(self, name, given[name])
        # Worked out as fastapi.routing._populate_api_route_state works them out.
        self.stream_item_type = None
        self.tags = given["tags"] or []
        self.responses = given["responses"] or {}
        self.dependencies = list(given["dependencies"] or [])
        self.name = get_name(endpoint) if given["name"] is None else given["name"]
        self.path_regex, self.path_format, self.param_convertors = compile_path(path)
        methods = ["GET"] if given["methods"] is None else given["methods"]
        self.methods = {method.upper() for method in methods}
        status_code = given["status_code"]
        self.status_code = int(status_code) if isinstance(status_code, IntEnum) else status_code
        description = given["description"] or inspect.cleandoc(endpoint.__doc__ or "")
        self.description = description.split("\f")[0].strip()
        response_model = given["response_model"]
        if isinstance(response_model, DefaultPlaceholder):
            response_model = get_typed_return_annotation(endpoint)
            if inspect.isclass(response_model) and issubclass(response_model, Response):
                response_model = None
        self.response_model = response_model
        self._deferred = True

    def __getattr__(self, name: str) -> Any:
        """Analyse the endpoint, the first time something asks for what that makes."""
        if name.startswith("__") or not self.__dict__.get("_deferred"):
            raise AttributeError(name)
        with _COMPLETING:
            if self.__dict__.get("_deferred"):
                path, endpoint, kwargs = self._arguments
                APIRoute.__init__(self, path, endpoint, **kwargs)
                self._deferred = False
        return getattr(self, name)

    @property
    def deferred(self) -> bool:
        """Whether the endpoint is yet to be analysed."""
        return self.__dict__.get("_deferred", False)


class APIRouter(FastAPIRouter):
    """FastAPI's APIRouter, whose routes are DeferredRoutes."""

    def __init__(self, **kwargs: Any) -> None:
        super().__init__(route_class=DeferredRoute, **kwargs)
