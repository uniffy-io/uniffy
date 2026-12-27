"""Member room for the demo company on a stack that runs with billing on."""

from __future__ import annotations

from loguru import logger
from sqlalchemy import func, select

from uniffy.core.models.billing import BillingAccount
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.login.user import User
from uniffy.domains.billing.config import billing_enabled
from uniffy.domains.billing.platform.operations import PlatformBillingOperations
from uniffy.domains.billing.special import stored_special_terms
from uniffy.domains.organizations.caps import count_active_members
from uniffy.scripts.demo_company.context import DemoContext, ResolutionError
from uniffy.scripts.demo_company.loader import DemoContent

logger = logger.bind(component="scripts.demo_company.billing")

DEMO_EXTRA_MEMBERS = 500


async def ensure_member_room(
    ctx: DemoContext, organization: Organization, content: DemoContent
) -> None:
    """The Free plan caps members far below the roster. Special terms lift the cap and leave the
    organization on Free, so Checkout stays testable on it.
    """
    if not billing_enabled() or organization.max_members is None:
        return
    needed = await _members_after_seeding(ctx, content)
    if needed <= organization.max_members:
        return
    if ctx.dry_run:
        logger.info(f"[dry-run] special terms: {DEMO_EXTRA_MEMBERS} extra members")
        return

    account = await ctx.session.scalar(
        select(BillingAccount).where(BillingAccount.organization_id == organization.id)
    )
    if account is not None and stored_special_terms(account) is not None:
        raise ResolutionError(
            f"The demo company needs room for {needed} members and {organization.slug} is capped "
            f"at {organization.max_members}. An operator already set special terms on it; raise "
            f"its extra members on the platform billing page and run this again"
        )

    await PlatformBillingOperations(ctx.session).set_special_terms(
        actor_user_id=(await _platform_operator(ctx)).id,
        organization_id=organization.id,
        extra_members=DEMO_EXTRA_MEMBERS,
        extra_storage_gib=None,
        min_seats=None,
        max_seats=None,
        until=None,
        reason="Room for the seeded demo company",
    )
    await ctx.session.refresh(organization)
    logger.info(f"Raised the member cap of {organization.slug} to {organization.max_members}")


async def _members_after_seeding(ctx: DemoContext, content: DemoContent) -> int:
    emails = {person.email for person in content.people.people if person.username}
    if content.manifest.demo_user is not None:
        emails.add(content.manifest.demo_user.email)
    already_in = await ctx.session.scalar(
        select(func.count())
        .select_from(OrganizationMember)
        .join(User, User.id == OrganizationMember.user_id)
        .where(
            OrganizationMember.organization_id == ctx.organization_id,
            OrganizationMember.is_active == True,  # noqa: E712
            User.email.in_(emails),
        )
    )
    active = await count_active_members(ctx.session, ctx.organization_id)
    return active + len(emails) - (already_in or 0)


async def _platform_operator(ctx: DemoContext) -> User:
    operator = await ctx.session.scalar(
        select(User)
        .where(User.is_system_admin == True, User.is_active == True)  # noqa: E712
        .order_by(User.created_at)
        .limit(1)
    )
    if operator is None:
        raise ResolutionError(
            "Billing caps this organization and no system admin exists to lift the cap"
        )
    return operator
