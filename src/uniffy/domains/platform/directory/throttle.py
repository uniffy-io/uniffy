"""What every operator change has to pass besides the system admin gate."""

from uuid import UUID

from uniffy.core.errors import ValidationError
from uniffy.core.rate_limit import check_rate_limit

# Per-operator throughput caps; well above legitimate hand-driven use.
PLATFORM_MUTATION_LIMIT = 20
PLATFORM_MUTATION_WINDOW_SECONDS = 60


def operator_mutation_key(user_id: UUID, scope: str) -> str:
    return f"rl:platform:{scope}:{user_id}"


async def check_operator_mutation(user_id: UUID, scope: str, resource: str) -> None:
    await check_rate_limit(
        key=operator_mutation_key(user_id, scope),
        limit=PLATFORM_MUTATION_LIMIT,
        window_seconds=PLATFORM_MUTATION_WINDOW_SECONDS,
        resource=f"platform {resource}",
    )


def required_reason(reason: str) -> str:
    reason = reason.strip()
    if not reason:
        raise ValidationError("reason", "reason is required")
    return reason
