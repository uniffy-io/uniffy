"""Ending operator comps and special terms past their date, run by the reconcile schedule."""

from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit.actions import Action
from uniffy.core.models.billing import BillingAccount
from uniffy.domains.billing.audit import stage_billing_audit
from uniffy.domains.billing.catalog import BILLING_CATALOG
from uniffy.domains.billing.entitlements import account_entitlement, stage_billing_caps
from uniffy.domains.billing.special import clear_special_terms, special_details, stored_special_terms
from uniffy.domains.billing.sync import effective_details


async def stage_comp_expiry(session: AsyncSession, account: BillingAccount, now: datetime) -> bool:
    """Ends a comp past its date and moves the caps back to the subscription or Free."""
    if account.comp_plan is None or account.comp_until is None or account.comp_until > now:
        return False
    details: dict[str, Any] = {
        "plan": BILLING_CATALOG.plan(account.comp_plan).id,
        "seats": account.comp_seats,
        "until": account.comp_until.isoformat(),
    }
    account.comp_plan = None
    account.comp_seats = None
    account.comp_until = None
    account.comp_reason = None
    account.comp_set_by_user_id = None
    account.comp_terms_id = None
    account.updated_at = now
    entitlement = await account_entitlement(session, account, now)
    await stage_billing_caps(session, account, entitlement)
    await stage_billing_audit(
        session,
        account.organization_id,
        None,
        tenant_action=Action.BILLING_COMP_EXPIRED,
        platform_action=Action.SYSTEM_BILLING_COMP_EXPIRED,
        details={**details, **effective_details(entitlement)},
    )
    return True


async def stage_special_terms_expiry(
    session: AsyncSession, account: BillingAccount, now: datetime
) -> bool:
    """Clears special terms past their date and moves the caps back to the plan's."""
    terms = stored_special_terms(account)
    if terms is None or terms.until is None or terms.until > now:
        return False
    # The grant reason goes on the platform row, so the feed shows what ended.
    reason = account.special_reason
    clear_special_terms(account, now)
    entitlement = await account_entitlement(session, account, now)
    await stage_billing_caps(session, account, entitlement)
    await stage_billing_audit(
        session,
        account.organization_id,
        None,
        tenant_action=Action.BILLING_SPECIAL_TERMS_EXPIRED,
        platform_action=Action.SYSTEM_BILLING_SPECIAL_TERMS_EXPIRED,
        details={**special_details(terms), **effective_details(entitlement)},
        operator_details={"reason": reason} if reason else None,
    )
    return True
