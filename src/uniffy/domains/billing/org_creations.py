"""The lifetime limit on Free organizations one user creates on the hosted service."""

from datetime import UTC, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.errors import NotFoundError
from uniffy.core.models.billing import BillingOrgCreation
from uniffy.core.models.login.user import User
from uniffy.domains.billing.config import load_billing_config
from uniffy.domains.billing.errors import BillingFreeOrgLimitError

logger = logger.bind(component="billing.org_creations")


async def stage_free_org_creation(
    session: AsyncSession, *, user_id: UUID, organization_id: UUID
) -> None:
    """Call before staging the organization; never commits. Holds the user row until the caller
    commits, so two creations at the limit cannot both pass.
    """
    config = load_billing_config()
    if config is None:
        return
    # NO KEY leaves inserts that reference the user running.
    is_operator = await session.scalar(
        select(User.is_system_admin).where(User.id == user_id).with_for_update(key_share=True)
    )
    if is_operator is None:
        raise NotFoundError("User", str(user_id))
    if is_operator:
        return
    held = await count_free_org_creations(session, user_id)
    if held >= config.free_orgs_per_user:
        logger.info(
            "Organization creation refused at the Free limit",
            user_id=str(user_id),
            limit=config.free_orgs_per_user,
        )
        raise BillingFreeOrgLimitError()
    session.add(BillingOrgCreation(organization_id=organization_id, user_id=user_id))


async def count_free_org_creations(session: AsyncSession, user_id: UUID) -> int:
    count = await session.scalar(
        select(func.count())
        .select_from(BillingOrgCreation)
        .where(BillingOrgCreation.user_id == user_id, BillingOrgCreation.upgraded_at.is_(None))
    )
    return int(count or 0)


async def stage_org_creation_upgraded(session: AsyncSession, organization_id: UUID) -> None:
    """A paid or comp plan frees the creator's slot for good, even after it ends."""
    await session.execute(
        update(BillingOrgCreation)
        .where(
            BillingOrgCreation.organization_id == organization_id,
            BillingOrgCreation.upgraded_at.is_(None),
        )
        .values(upgraded_at=datetime.now(UTC))
        .execution_options(synchronize_session=False)
    )
