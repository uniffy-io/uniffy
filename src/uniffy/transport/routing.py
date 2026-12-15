"""Path routing in front of the ConnectRPC services and the HTTP routes they sit beside."""

from __future__ import annotations

from starlette.types import ASGIApp, Receive, Scope, Send


def _route_path(scope: Scope) -> str:
    path = scope.get("path", "")
    root_path = scope.get("root_path", "")
    if root_path and path.startswith(root_path):
        return path[len(root_path) :] or "/"
    return path


class ApiFrontDoor:
    """Send ``/api`` straight to the dispatcher; the FastAPI app serves the rest and the lifespan.

    Mounting the dispatcher inside FastAPI made every RPC cross FastAPI's own middleware
    stack and router first, which costs more than the RPC framework itself on small calls.
    """

    def __init__(self, api: ASGIApp, app: ASGIApp, prefix: str = "/api") -> None:
        self.api = api
        self.app = app
        self.prefix = prefix
        self._prefix_slash = f"{prefix}/"

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] in ("http", "websocket") and _route_path(scope).startswith(
            self._prefix_slash
        ):
            # Same scope a Starlette Mount hands its child: the full path, a longer root_path.
            api_scope = dict(scope)
            api_scope["root_path"] = scope.get("root_path", "") + self.prefix
            await self.api(api_scope, receive, send)
            return
        await self.app(scope, receive, send)


class ConnectRPCDispatcher:
    """ASGI dispatcher routing requests to ConnectRPC services by path prefix."""

    def __init__(self) -> None:
        self.services: list[tuple[str, ASGIApp]] = []
        self.fallback: ASGIApp | None = None
        self._by_prefix: dict[str, ASGIApp] = {}
        self._max_segments = 0

    def add_service(self, prefix: str, app: ASGIApp) -> None:
        if prefix in self._by_prefix:
            raise ValueError(f"Duplicate service prefix: {prefix}")
        self.services.append((prefix, app))
        self._by_prefix[prefix] = app
        self._max_segments = max(self._max_segments, prefix.count("/"))

    def set_fallback(self, app: ASGIApp) -> None:
        self.fallback = app

    def _match(self, path: str) -> ASGIApp | None:
        # A prefix only matches whole path segments, so try each segment boundary.
        end = path.find("/", 1)
        for _ in range(self._max_segments):
            candidate = path if end == -1 else path[:end]
            app = self._by_prefix.get(candidate)
            if app is not None or end == -1:
                return app
            end = path.find("/", end + 1)
        return None

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            return

        path = _route_path(scope)
        service_app = self._match(path)
        target = service_app if service_app is not None else self.fallback
        if target is not None:
            service_scope = dict(scope)
            service_scope["path"] = path
            await target(service_scope, receive, send)
            return

        if scope["type"] == "http":  # noqa: PLR2004
            await send({"type": "http.response.start", "status": 404, "headers": []})
            await send({"type": "http.response.body", "body": b"Not Found"})


__all__ = ["ApiFrontDoor", "ConnectRPCDispatcher"]
