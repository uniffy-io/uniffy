"""How many Stripe-backed calls one user, and one organization's users together, may start."""

from dataclasses import dataclass
from uuid import UUID

from uniffy.core.rate_limit import check_rate_limit


@dataclass(frozen=True, slots=True)
class CallBudget:
    name: str
    per_user: int
    # None for operator calls, which no single organization pays for.
    per_organization: int | None = None
    window_seconds: int = 10 * 60


# Each checkout opens one payment page and confirms it once on return.
CHECKOUT_BUDGET = CallBudget("checkout", per_user=10, per_organization=20)
# The seat picker previews as the owner clicks, and admins list invoices on every visit.
STRIPE_BUDGET = CallBudget("stripe", per_user=60, per_organization=120)
# Custom prices and single moves, one Stripe call or two each.
OPERATOR_PRICE_BUDGET = CallBudget("operator_price", per_user=30)
# A paid publish creates a Stripe price, and every publish can start a sweep of the plan.
OPERATOR_PUBLISH_BUDGET = CallBudget("operator_publish", per_user=6)
# One confirm queues a Stripe update for every subscription behind on the plan.
OPERATOR_MOVE_ALL_BUDGET = CallBudget("operator_move_all", per_user=3)


async def spend_call_budget(
    budget: CallBudget, *, user_id: UUID, organization_id: UUID | None = None
) -> None:
    """Every call spends the shared egress fleet and the account wide Stripe rate limit."""
    await check_rate_limit(
        key=f"rl:billing:{budget.name}:user:{user_id}",
        limit=budget.per_user,
        window_seconds=budget.window_seconds,
        resource=f"billing {budget.name} (per user)",
    )
    if budget.per_organization is None or organization_id is None:
        return
    await check_rate_limit(
        key=f"rl:billing:{budget.name}:org:{organization_id}",
        limit=budget.per_organization,
        window_seconds=budget.window_seconds,
        resource=f"billing {budget.name} (per organization)",
    )
