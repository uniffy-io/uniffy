"""Counters with a fixed window on the fail-fast Valkey client; no count stays without an end."""

from collections.abc import Awaitable, Callable

import valkey.asyncio as aioredis
from loguru import logger

from uniffy.infrastructure.valkey.ops import get_ops_client, ops_call

logger = logger.bind(component="infrastructure.valkey.rate")

_NAMESPACE = "rate_limit"


async def count_hit(
    client: aioredis.Redis, key: str, seconds: int, *, renew: bool = False
) -> tuple[int, int]:
    """Return the counter with this hit and its remaining TTL.

    A hit sets only a missing end, so it never makes a window longer. ``renew`` starts it again.
    """
    async with client.pipeline(transaction=True) as pipe:
        pipe.incr(key)
        pipe.expire(key, seconds, nx=not renew)
        pipe.ttl(key)
        count, _, ttl = await pipe.execute()
    return int(count), max(int(ttl), 1)


async def _count(client: aioredis.Redis, key: str, seconds: int) -> int:
    async with client.pipeline(transaction=True) as pipe:
        pipe.get(key)
        pipe.expire(key, seconds, nx=True)
        count, _ = await pipe.execute()
    return int(count or 0)


async def increment_window(
    key: str, window_seconds: int, *, namespace: str = _NAMESPACE
) -> tuple[int, int] | None:
    """Return the counter and remaining TTL, or ``None`` when Valkey is unavailable."""
    return await _guarded(
        key, namespace, "increment", lambda client: count_hit(client, key, window_seconds)
    )


async def read_window(key: str, window_seconds: int, *, namespace: str = _NAMESPACE) -> int | None:
    """Return the counter without a hit, or ``None`` when Valkey is unavailable.

    A lock that refuses before the hit would never heal, so reading sets a missing end too.
    """
    return await _guarded(key, namespace, "read", lambda client: _count(client, key, window_seconds))


async def _guarded[T](
    key: str, namespace: str, op: str, call: Callable[[aioredis.Redis], Awaitable[T]]
) -> T | None:
    client = get_ops_client()
    if client is None:
        return None

    try:
        async with ops_call(namespace, op):
            return await call(client)
    except TimeoutError:
        return None
    except Exception:
        logger.warning("Rate-limit counter failed", bucket=_bucket(key))
        return None


def _bucket(key: str) -> str:
    """The key without the address, account or client it ends with; an IPv6 address has colons."""
    bucket, is_address, _ = key.partition(":ip:")
    return f"{bucket}:ip" if is_address else key.rpartition(":")[0]
