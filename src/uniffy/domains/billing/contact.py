"""Whose address an organization's Stripe customer carries, as PostgreSQL knows it.

One ``org_settings`` row per organization remembers a digest of the address last offered to
Stripe. Comparing it with the current owner's address finds every ownership or address change,
also one whose job was lost, without keeping the address of someone who left.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import StrEnum
from typing import Any
from uuid import UUID

from sqlalchemy import (
    BigInteger,
    ColumnElement,
    String,
    and_,
    case,
    cast,
    func,
    literal,
    literal_column,
    or_,
    select,
)
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit.actions import Action
from uniffy.core.config.settings.organization import OrgSettingsOperations
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.billing import BillingAccount
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.models.settings.org_setting import OrgSetting
from uniffy.domains.billing.entitlements import ENDED_OR_NONE_STATUSES

BILLING_NAMESPACE = "billing"
CONTACT_KEY = "stripe_contact"
_DIGEST = "digest"
_SETTLED = "settled"
_RETRY_AFTER = "retry_after"
_SETTLE_FAILED_AT = "settle_failed_at"
_JSON_TRUE = "true"
_PREVIOUS_OWNER = "previous_owner_user_id"
# Recorded for an organization nobody owns any more, which has no address to offer.
_NO_OWNER = "none"

# The purge runs this long after a deletion. Kept equal to the organizations domain by a test,
# because that domain imports this one.
PURGE_GRACE = timedelta(days=30)
# Settled ahead of the purge, so the purge normally finds nothing left to wait for, and late
# enough that an organization restored before keeps the address its owner chose.
SETTLE_LEAD = timedelta(days=1)
# A customer Stripe has refused to settle for this long no longer holds the purge back.
SETTLE_PATIENCE = timedelta(days=7)
# The sweep leaves a customer alone this long after a failure.
FAILURE_BACKOFF = timedelta(hours=1)


@dataclass(frozen=True, slots=True)
class OwnerContact:
    # None when nobody owns the organization any more.
    email: str | None
    digest: str
    # What was last offered to Stripe; None before the first sync and after a settlement.
    offered_digest: str | None


class CustomerSettlement(StrEnum):
    # No customer, already settled, or the organization is live.
    DONE = "done"
    PENDING = "pending"
    # Stripe refused it for so long that an operator has to finish it in the dashboard.
    ABANDONED = "abandoned"


async def load_owner_contact(session: AsyncSession, organization_id: UUID) -> OwnerContact:
    email, digest, offered = (
        await session.execute(
            select(_owner_email(), _expected_digest(), _field(_DIGEST))
            .select_from(Organization)
            .outerjoin(OrgSetting, _contact_row())
            .where(Organization.id == organization_id)
        )
    ).one()
    return OwnerContact(email=email, digest=digest, offered_digest=offered)


async def is_owner_address(
    session: AsyncSession, organization_id: UUID, contact: OwnerContact, address: str
) -> bool:
    """True for the address we offered last and for the one of anyone who owned the organization
    before. Any other address was entered at Stripe, so it is the owner's own choice.
    """
    digest = await session.scalar(
        select(_digest(literal(address))).where(Organization.id == organization_id)
    )
    if digest == contact.offered_digest:
        return True
    former_owner_ids = select(_details(_PREVIOUS_OWNER)).where(
        AuditEvent.organization_id == organization_id,
        AuditEvent.action == Action.ORGANIZATION_OWNERSHIP_TRANSFERRED,
    )
    former_owner = await session.scalar(
        select(User.id)
        .where(
            func.lower(User.email) == address.strip().lower(),
            cast(User.id, String).in_(former_owner_ids),
        )
        .limit(1)
    )
    return former_owner is not None


async def stage_contact_offered(
    session: AsyncSession, organization_id: UUID, contact: OwnerContact
) -> None:
    await _record(session, organization_id, {_DIGEST: contact.digest})


async def stage_customer_settled(session: AsyncSession, organization_id: UUID) -> None:
    """Without a digest, a restored organization reads as due and gets its owner's address back."""
    await _record(session, organization_id, {_SETTLED: True})


async def stage_contact_backoff(
    session: AsyncSession, organization_id: UUID, now: datetime, *, settling: bool
) -> None:
    """The first failed settlement starts the clock that ends the wait for it."""
    patch = {_RETRY_AFTER: int((now + FAILURE_BACKOFF).timestamp())}
    if settling:
        failed_at = await session.scalar(
            select(_field(_SETTLE_FAILED_AT))
            .select_from(Organization)
            .join(OrgSetting, _contact_row())
            .where(Organization.id == organization_id)
        )
        patch[_SETTLE_FAILED_AT] = int(failed_at or now.timestamp())
    await OrgSettingsOperations(session).merge_json(
        organization_id=organization_id,
        namespace=BILLING_NAMESPACE,
        key=CONTACT_KEY,
        patch=patch,
    )


async def customer_settlement(
    session: AsyncSession, account: BillingAccount, now: datetime
) -> CustomerSettlement:
    if account.stripe_customer_id is None:
        return CustomerSettlement.DONE
    deleted_at, purge_started_at, settled, failed_at = (
        await session.execute(
            select(
                Organization.deleted_at,
                Organization.purge_started_at,
                _field(_SETTLED),
                _field(_SETTLE_FAILED_AT),
            )
            .outerjoin(OrgSetting, _contact_row())
            .where(Organization.id == account.organization_id)
        )
    ).one()
    # A purge only starts on a settled customer and may have removed the record of it since.
    if deleted_at is None or purge_started_at is not None or settled == _JSON_TRUE:
        return CustomerSettlement.DONE
    if failed_at is not None and int(failed_at) <= (now - SETTLE_PATIENCE).timestamp():
        return CustomerSettlement.ABANDONED
    return CustomerSettlement.PENDING


async def due_contacts(session: AsyncSession, now: datetime, *, limit: int) -> list[UUID]:
    """Live organizations whose customer was not offered their current owner's address."""
    rows = await session.scalars(
        select(BillingAccount.organization_id)
        .join(Organization, Organization.id == BillingAccount.organization_id)
        .outerjoin(OrgSetting, _contact_row())
        .where(
            BillingAccount.stripe_customer_id.is_not(None),
            Organization.deleted_at.is_(None),
            func.coalesce(_field(_DIGEST), "") != _expected_digest(),
            _not_backing_off(now),
        )
        .limit(limit)
    )
    return list(rows)


async def due_settlements(session: AsyncSession, now: datetime, *, limit: int) -> list[UUID]:
    """Deleted organizations close to their purge whose customer still has to be settled. One
    that is still being billed waits for the billing stop, which may produce an invoice.
    """
    rows = await session.scalars(
        select(BillingAccount.organization_id)
        .join(Organization, Organization.id == BillingAccount.organization_id)
        .outerjoin(OrgSetting, _contact_row())
        .where(
            BillingAccount.stripe_customer_id.is_not(None),
            Organization.deleted_at <= now - PURGE_GRACE + SETTLE_LEAD,
            func.coalesce(cast(_field(_SETTLE_FAILED_AT), BigInteger), _timestamp(now))
            > _timestamp(now - SETTLE_PATIENCE),
            Organization.purge_started_at.is_(None),
            func.coalesce(_field(_SETTLED), "") != _JSON_TRUE,
            or_(
                BillingAccount.stripe_subscription_id.is_(None),
                BillingAccount.status.in_(ENDED_OR_NONE_STATUSES),
            ),
            or_(
                BillingAccount.pending_checkout_session_id.is_(None),
                BillingAccount.pending_checkout_expires_at.is_(None),
                BillingAccount.pending_checkout_expires_at <= now,
            ),
            _not_backing_off(now),
        )
        .order_by(Organization.deleted_at)
        .limit(limit)
    )
    return list(rows)


async def _record(session: AsyncSession, organization_id: UUID, value: dict[str, Any]) -> None:
    await OrgSettingsOperations(session).set(
        organization_id=organization_id,
        namespace=BILLING_NAMESPACE,
        key=CONTACT_KEY,
        value=value,
    )


def _owner_email() -> ColumnElement[str | None]:
    """The first owner who can act today, else one who is locked but may return."""
    return (
        select(User.email)
        .join(OrganizationMember, OrganizationMember.user_id == User.id)
        .where(
            OrganizationMember.organization_id == Organization.id,
            OrganizationMember.role == OrganizationRole.OWNER,
            OrganizationMember.is_active.is_(True),
            User.erased_at.is_(None),
        )
        .order_by(User.is_active.desc(), OrganizationMember.joined_at, OrganizationMember.id)
        .limit(1)
        .correlate(Organization)
        .scalar_subquery()
    )


def _digest(address: ColumnElement[Any]) -> ColumnElement[str]:
    """Computed in PostgreSQL only, so the sweep and the job can never disagree on it."""
    salted = func.concat(cast(Organization.id, String), ":", func.lower(func.btrim(address)))
    return func.encode(func.sha256(func.convert_to(salted, literal_column("'UTF8'"))), "hex")


def _expected_digest() -> ColumnElement[str]:
    email = _owner_email()
    return case((email.is_(None), _NO_OWNER), else_=_digest(email))


def _contact_row() -> ColumnElement[bool]:
    return and_(
        OrgSetting.organization_id == Organization.id,
        OrgSetting.namespace == BILLING_NAMESPACE,
        OrgSetting.key == CONTACT_KEY,
    )


def _field(name: str) -> ColumnElement[str | None]:
    return OrgSetting.__table__.c.value[name].astext


def _details(name: str) -> ColumnElement[str | None]:
    return AuditEvent.__table__.c.details[name].astext


def _not_backing_off(now: datetime) -> ColumnElement[bool]:
    retry_after = func.coalesce(cast(_field(_RETRY_AFTER), BigInteger), 0)
    return retry_after <= _timestamp(now)


def _timestamp(moment: datetime) -> int:
    return int(moment.timestamp())
