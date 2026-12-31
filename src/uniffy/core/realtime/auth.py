"""WebSocket bearer-token extraction and close-code constants.

Browsers cannot set ``Authorization`` on ``new WebSocket(...)``, so the JWT
rides ``Sec-WebSocket-Protocol`` as a ``bearer.<urlencoded-jwt>`` entry
alongside the canonical ``uniffy.realtime.v2`` value. The server echoes a
protocol name, never the bearer entry, so the token never appears in
``WebSocket.protocol``. Mobile clients can use the ``Authorization`` header instead.
"""

from urllib.parse import unquote

from uniffy.core import env

_BEARER_PREFIX = "bearer."

# Rate limit, socket limit, slow consumer or a temporary authentication outage; reconnect later.
WS_CLOSE_TRY_AGAIN_LATER = 1013
WS_CLOSE_UNSUPPORTED_TYPE = 4400
WS_CLOSE_UNAUTHENTICATED = 4401
WS_CLOSE_FORBIDDEN = 4403
# The socket reached the lifetime of the token that opened it. The client is
# expected to refresh and reconnect, so this must stay distinct from 4410.
WS_CLOSE_REAUTH_REQUIRED = 4409
WS_CLOSE_TOKEN_REVOKED = 4410
# The client speaks a protocol this server no longer serves; it must reload.
WS_CLOSE_UPGRADE_REQUIRED = 4426

# MUST NOT echo the bearer entry on accept - that would expose the token via JS.
CANONICAL_SUBPROTOCOL = "uniffy.realtime.v2"


def extract_bearer(subprotocol_header: str | None) -> str | None:
    """URL-decoded JWT from the first ``bearer.`` entry in the subprotocol header."""
    if not subprotocol_header:
        return None
    for raw in subprotocol_header.split(","):
        entry = raw.strip()
        if entry.startswith(_BEARER_PREFIX):
            return unquote(entry[len(_BEARER_PREFIX) :])
    return None


def offered_subprotocols(subprotocol_header: str | None) -> list[str]:
    """Protocol names the client offered, without its bearer entry."""
    if not subprotocol_header:
        return []
    entries = (entry.strip() for entry in subprotocol_header.split(","))
    return [entry for entry in entries if entry and not entry.startswith(_BEARER_PREFIX)]


def extract_bearer_from_auth_header(authorization: str | None) -> str | None:
    """Fallback for clients that send ``Authorization: Bearer <token>``."""
    if not authorization:
        return None
    scheme, _, value = authorization.partition(" ")
    if scheme.lower() == "bearer" and value:  # noqa: PLR2004
        return value
    return None


def origin_is_allowed(origin: str | None, allowlist: list[str]) -> bool:
    """Reject WS upgrades from non-allowlisted origins; ``"*"`` is dev-only,
    missing ``Origin`` is accepted.
    """
    if origin is None:
        return True
    if "*" in allowlist:  # noqa: PLR2004
        return True
    return origin in allowlist


def get_ws_origin_allowlist() -> list[str]:
    """WS origin allowlist from env (reuses ``UNIFFY_CORS_ORIGINS``)."""
    raw = env.text("UNIFFY_CORS_ORIGINS", "*")
    if raw == "*":  # noqa: PLR2004
        return ["*"]
    return list(env.items("UNIFFY_CORS_ORIGINS"))
