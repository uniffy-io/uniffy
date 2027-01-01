"""Durable credential checks, their bounded in-process reuse, and best-effort revocation signals."""

from __future__ import annotations

import math
import time
from collections import OrderedDict
from collections.abc import Collection, Iterable
from enum import StrEnum
from uuid import UUID

from loguru import logger

from uniffy.core import env
from uniffy.core.errors import UnavailableError
from uniffy.infrastructure.database import open_driver_connection
from uniffy.infrastructure.valkey.ops import get_ops_client, ops_call

logger = logger.bind(component="core.auth.revocation")

_NAMESPACE = "auth"
_KEY_PREFIX = "auth:min_tkv"
_SESSION_KEY_PREFIX = "auth:revoked_sid"
_DEFAULT_TTL_SECONDS = 60 * 60  # safely outlives any plausible access-token TTL
_DEFAULT_REUSE_SECONDS = 60.0
_MAX_REUSE_SECONDS = 300.0
_REUSE_MAX_ENTRIES = 50_000

# Read on the authentication hot path, so it goes to the driver as a fixed statement.
_REVOCATION_SQL = (
    "SELECT u.is_active, u.token_version, s.id AS session_id,"
    " s.user_id AS session_user_id, s.is_revoked"
    " FROM login_users u"
    " LEFT OUTER JOIN login_user_sessions s ON s.id = $2"
    " WHERE u.id = $1"
)


def _key(user_id: UUID) -> str:
    return f"{_KEY_PREFIX}:{user_id}"


def _session_key(session_id: UUID) -> str:
    return f"{_SESSION_KEY_PREFIX}:{session_id}"


def _ttl_seconds() -> int:
    """Keep revocation hints beyond the longest issued access-token lifetime."""
    try:
        minutes = env.integer("UNIFFY_JWT_ACCESS_TOKEN_TTL_MINUTES", 15)
    except ValueError:
        minutes = 15
    return max(_DEFAULT_TTL_SECONDS, minutes * 60 + 300)


_ReuseKey = tuple[UUID, int | None, UUID | None]


class _RecentAllows:
    """Not-revoked answers this process read, keyed by the exact token facts it checked."""

    def __init__(self, max_entries: int) -> None:
        self._entries: OrderedDict[_ReuseKey, float] = OrderedDict()
        self._max_entries = max_entries
        # Revocations run on the event loop, so they find their entries without a full scan.
        self._by_user: dict[UUID, set[_ReuseKey]] = {}
        self._by_session: dict[UUID, set[_ReuseKey]] = {}
        # Bumped on every local revocation so a read already in flight cannot store a stale allow.
        self.generation = 0

    def __len__(self) -> int:
        return len(self._entries)

    def fresh(self, key: _ReuseKey, window: float, now: float) -> bool:
        read_at = self._entries.get(key)
        return read_at is not None and now - read_at < window

    def remember(self, key: _ReuseKey, read_at: float) -> None:
        if key not in self._entries:
            self._by_user.setdefault(key[0], set()).add(key)
            if key[2] is not None:
                self._by_session.setdefault(key[2], set()).add(key)
        self._entries[key] = read_at
        self._entries.move_to_end(key)
        if len(self._entries) > self._max_entries:
            oldest, _ = self._entries.popitem(last=False)
            self._unindex(oldest)

    def forget(
        self, *, user_id: UUID | None = None, session_ids: Collection[UUID] = frozenset()
    ) -> None:
        self.generation += 1
        stale: set[_ReuseKey] = set()
        if user_id is not None:
            stale |= self._by_user.get(user_id, set())
        for session_id in session_ids:
            stale |= self._by_session.get(session_id, set())
        for key in stale:
            del self._entries[key]
            self._unindex(key)

    def clear(self) -> None:
        self.generation += 1
        self._entries.clear()
        self._by_user.clear()
        self._by_session.clear()

    def _unindex(self, key: _ReuseKey) -> None:
        for index, owner in ((self._by_user, key[0]), (self._by_session, key[2])):
            if owner is None:
                continue
            keys = index.get(owner)
            if keys is not None:
                keys.discard(key)
                if not keys:
                    del index[owner]


_recent_allows = _RecentAllows(_REUSE_MAX_ENTRIES)


def _reuse_seconds() -> float:
    try:
        seconds = env.number("UNIFFY_AUTH_REVOCATION_CACHE_SECONDS", _DEFAULT_REUSE_SECONDS)
    except ValueError:
        return _DEFAULT_REUSE_SECONDS
    if not math.isfinite(seconds):
        return _DEFAULT_REUSE_SECONDS
    return min(max(seconds, 0.0), _MAX_REUSE_SECONDS)


async def mark_token_version_revoked(user_id: UUID, new_version: int) -> None:
    """Drop this process's reusable allows for the account and publish a best-effort hint."""
    _recent_allows.forget(user_id=user_id)
    client = get_ops_client()
    if client is None:
        return
    try:
        async with ops_call(_NAMESPACE, "set_min_tkv"):
            await client.set(_key(user_id), str(int(new_version)), ex=_ttl_seconds())
    except Exception:  # noqa: BLE001
        logger.warning(
            "auth.revocation: failed to publish min_tkv",
            user_id=str(user_id),
        )


class TokenRevocation(StrEnum):
    TOKEN = "token_revoked"
    SESSION = "session_revoked"


class RevocationUnavailableError(UnavailableError):
    """Authentication cannot proceed without fresh durable revocation facts."""


async def token_revocation(
    user_id: UUID, token_version: int | None, session_id: UUID | None
) -> TokenRevocation | None:
    """Read fresh account and session facts together without trusting cache absence."""
    try:
        async with open_driver_connection() as connection:
            row = await connection.fetchrow(_REVOCATION_SQL, user_id, session_id)
    except Exception as exc:
        logger.opt(exception=True).warning("Durable credential check failed")
        raise RevocationUnavailableError("Authentication temporarily unavailable") from exc

    if row is None or not row["is_active"]:
        return TokenRevocation.TOKEN
    # Tokens without a version predate account-wide revocation and only match initial state.
    version = 1 if token_version is None else token_version
    if version != row["token_version"]:
        return TokenRevocation.TOKEN
    if session_id is not None and (
        row["session_id"] is None or row["session_user_id"] != user_id or row["is_revoked"]
    ):
        return TokenRevocation.SESSION
    return None


async def recent_token_revocation(
    user_id: UUID, token_version: int | None, session_id: UUID | None
) -> TokenRevocation | None:
    """Reuse a not-revoked answer read within `UNIFFY_AUTH_REVOCATION_CACHE_SECONDS` (at most 300).

    Revoked answers and outages are never stored. A revocation issued in this process takes
    effect at once, one announced over pub/sub as soon as it arrives, and the window bounds
    the rest.
    """
    window = _reuse_seconds()
    if window == 0:
        return await token_revocation(user_id, token_version, session_id)

    key = (user_id, token_version, session_id)
    read_at = time.monotonic()
    if _recent_allows.fresh(key, window, read_at):
        return None

    generation = _recent_allows.generation
    revoked = await token_revocation(user_id, token_version, session_id)
    if revoked is None and generation == _recent_allows.generation:
        _recent_allows.remember(key, read_at)
    return revoked


def drop_recent_allows(
    *, user_id: UUID | None = None, session_ids: Collection[UUID] = frozenset()
) -> None:
    """Apply a revocation another process announced, so this process stops reusing its allows."""
    _recent_allows.forget(user_id=user_id, session_ids=session_ids)


async def mark_session_revoked(session_id: UUID) -> None:
    """Drop this process's reusable allows for the session and publish a best-effort hint."""
    _recent_allows.forget(session_ids=frozenset({session_id}))
    client = get_ops_client()
    if client is None:
        return
    try:
        async with ops_call(_NAMESPACE, "set_revoked_sid"):
            await client.set(_session_key(session_id), "1", ex=_ttl_seconds())
    except Exception:  # noqa: BLE001
        logger.warning(
            "auth.revocation: failed to publish revoked sid",
            session_id=str(session_id),
        )


async def mark_sessions_revoked(session_ids: Iterable[UUID]) -> None:
    """Bulk variant of :func:`mark_session_revoked` for revoke-all flows."""
    ids = [sid for sid in session_ids]
    if not ids:
        return
    _recent_allows.forget(session_ids=frozenset(ids))
    client = get_ops_client()
    if client is None:
        return
    ttl = _ttl_seconds()
    try:
        async with ops_call(_NAMESPACE, "set_revoked_sid_bulk"):
            pipe = client.pipeline(transaction=False)
            for sid in ids:
                pipe.set(_session_key(sid), "1", ex=ttl)
            await pipe.execute()
    except Exception:  # noqa: BLE001
        logger.warning(
            "auth.revocation: failed to publish revoked sids in bulk",
            count=len(ids),
        )


__all__ = [
    "RevocationUnavailableError",
    "TokenRevocation",
    "drop_recent_allows",
    "recent_token_revocation",
    "token_revocation",
    "mark_session_revoked",
    "mark_sessions_revoked",
    "mark_token_version_revoked",
]
