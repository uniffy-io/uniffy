"""Per-scope mail dispatch rate limit on a fixed-minute Valkey counter.

Fail-open: a slow or unreachable Valkey returns "allowed" so an outage does not
block password-reset / digest mail.
"""

from __future__ import annotations

import time

from uniffy.core.mail.errors import MailRateLimitedError
from uniffy.infrastructure.valkey.rate import increment_window

_COUNTER_TTL_SECONDS = 120


def _window() -> int:
    return int(time.time() // 60)


async def check_send_rate_limit(scope: str, limit_per_min: int) -> None:
    """Increment the counter for ``scope`` and raise if over ``limit_per_min``."""
    if limit_per_min <= 0:
        return

    hit = await increment_window(
        f"mail:rate:{scope}:{_window()}", _COUNTER_TTL_SECONDS, namespace="mail"
    )
    if hit is None:
        return

    count, _ = hit
    if count > limit_per_min:
        raise MailRateLimitedError(
            f"Mail send rate exceeded for scope {scope!r} ({count}/{limit_per_min}/min)",
            details={"scope": scope, "count": count, "limit": limit_per_min},
        )
