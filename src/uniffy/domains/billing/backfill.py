"""Billing rows, pins, caps and Free organization claims for organizations that predate
billing, which an operator stages once billing is on.
"""

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import Row, Select, exists, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit.actions import Action
from uniffy.core.models.billing import BillingAccount, BillingOrgCreation, BillingPlan
from uniffy.core.models.files.storage_quota import StorageQuota
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.user import User
from uniffy.core.types import generate_id
from uniffy.domains.billing.accounts import stage_billing_account
from uniffy.domains.billing.audit import require_operator_note, stage_billing_audit
from uniffy.domains.billing.config import require_billing_config
from uniffy.domains.billing.entitlements import (
    Entitlement,
    applied_caps_match,
    caps_match,
    comp_active,
    resolve_entitlement,
    stage_billing_caps,
    subscription_plan,
)
from uniffy.domains.billing.pins import fill_missing_pins
from uniffy.domains.billing.terms import TermsBook, load_account_terms, load_terms_book
from uniffy.domains.files.quota.caps import org_used_bytes
from uniffy.domains.organizations.caps import active_member_count


@dataclass(frozen=True, slots=True)
class CapsDrift:
    organization_id: UUID
    slug: str
    plan: str
    max_members: int | None
    # None when no enforced quota applies.
    storage_quota_bytes: int | None
    active_members: int
    storage_used_bytes: int
    entitlement: Entitlement
    # The storage cap billing applied last; None before billing recorded one.
    applied_storage_quota_bytes: int | None

    @property
    def target_storage_quota_bytes(self) -> int:
        """An enforced quota below the cap billing applied, or with none recorded at or below
        the plan's cap, is the admin's own and stays within the new cap.
        """
        quota = self.storage_quota_bytes
        cap = self.entitlement.storage_quota_bytes
        if quota is None:
            return cap
        applied = self.applied_storage_quota_bytes
        kept = quota <= cap if applied is None else quota < applied
        return min(quota, cap) if kept else cap

    @property
    def over_limit(self) -> bool:
        """The new caps remove nobody and delete nothing; invites and uploads stop until fixed."""
        return (
            self.active_members > self.entitlement.max_members
            or self.storage_used_bytes > self.target_storage_quota_bytes
        )


async def find_caps_drift(session: AsyncSession) -> list[CapsDrift]:
    """Live organizations whose caps differ from their entitlement, or that miss their billing
    row or its record of the caps billing applied.
    """
    require_billing_config()
    now = datetime.now(UTC)
    rows = (
        await session.execute(_caps_query().order_by(Organization.created_at, Organization.id))
    ).all()
    book = await load_terms_book(session, [row.BillingAccount for row in rows])
    return [drift for row in rows if (drift := _drift(row, book, now)) is not None]


async def backfill_organization_caps(
    session: AsyncSession, organization_id: UUID, *, operator: str, reason: str
) -> CapsDrift | None:
    """Commits one organization's billing row, pins and caps with their audit rows; None when
    the organization was deleted or came in line since it was listed.
    """
    require_billing_config()
    clean_operator = require_operator_note("operator", operator)
    clean_reason = require_operator_note("reason", reason)
    try:
        live = await session.scalar(
            select(Organization.id).where(
                Organization.id == organization_id, Organization.deleted_at.is_(None)
            )
        )
        if live is None:
            await session.rollback()
            return None
        # The account lock comes first, as on every other cap write. The organization lock then
        # holds member adds off, so the drift staged is the drift read; NO KEY leaves foreign
        # key inserts in the organization running.
        account = await stage_billing_account(session, organization_id)
        locked = await session.scalar(
            select(Organization.id)
            .where(Organization.id == organization_id, Organization.deleted_at.is_(None))
            .with_for_update(key_share=True)
        )
        row = None
        if locked is not None:
            row = (
                await session.execute(
                    _caps_query()
                    .where(Organization.id == organization_id)
                    .execution_options(populate_existing=True)
                )
            ).one_or_none()
        book = await load_account_terms(session, account)
        drift = _drift(row, book, datetime.now(UTC)) if row is not None else None
        if drift is None:
            await session.rollback()
            return None
        # A missing pin already reads as the current terms; recording it keeps later cuts away.
        fill_missing_pins(book, account)
        await stage_billing_caps(session, account, drift.entitlement)
        await stage_billing_audit(
            session,
            organization_id,
            None,
            tenant_action=Action.BILLING_CAPS_BACKFILLED,
            platform_action=Action.SYSTEM_BILLING_CAPS_BACKFILLED,
            details=_details(drift),
            operator_details={"operator": clean_operator, "reason": clean_reason},
        )
        await session.commit()
    except Exception:
        await session.rollback()
        raise
    return drift


@dataclass(frozen=True, slots=True)
class MissingOrgCreation:
    organization_id: UUID
    slug: str
    user_id: UUID
    created_at: datetime
    # Holds a paid or comp plan now, so the row is seeded already released.
    upgraded: bool


async def find_missing_org_creations(session: AsyncSession) -> list[MissingOrgCreation]:
    """Live organizations a non-operator created that carry no creation row yet."""
    require_billing_config()
    now = datetime.now(UTC)
    rows = (
        await session.execute(_creations_query().order_by(Organization.created_at, Organization.id))
    ).all()
    return [_missing_creation(row, now) for row in rows]


async def backfill_org_creation(
    session: AsyncSession, organization_id: UUID
) -> MissingOrgCreation | None:
    """Commits one organization's creation row; None when it was deleted or gained a row since
    it was listed.
    """
    require_billing_config()
    try:
        # Cap writers take this lock before they release a slot, so the plan read here is the
        # plan the row is seeded with.
        locked = await session.scalar(
            select(Organization.id)
            .where(Organization.id == organization_id, Organization.deleted_at.is_(None))
            .with_for_update(key_share=True)
        )
        row = None
        if locked is not None:
            row = (
                await session.execute(
                    _creations_query()
                    .where(Organization.id == organization_id)
                    .execution_options(populate_existing=True)
                )
            ).one_or_none()
        if row is None:
            await session.rollback()
            return None
        now = datetime.now(UTC)
        missing = _missing_creation(row, now)
        await session.execute(
            pg_insert(BillingOrgCreation)
            .values(
                id=generate_id(),
                organization_id=missing.organization_id,
                user_id=missing.user_id,
                created_at=missing.created_at,
                upgraded_at=now if missing.upgraded else None,
            )
            .on_conflict_do_nothing(index_elements=["organization_id"])
        )
        await session.commit()
    except Exception:
        await session.rollback()
        raise
    return missing


def _creations_query() -> Select[Any]:
    return (
        select(
            Organization.id,
            Organization.slug,
            Organization.created_at,
            Organization.created_by_user_id,
            BillingAccount,
        )
        .select_from(Organization)
        .join(User, User.id == Organization.created_by_user_id)
        .outerjoin(BillingAccount, BillingAccount.organization_id == Organization.id)
        .where(
            Organization.deleted_at.is_(None),
            User.is_system_admin.is_(False),
            ~exists().where(BillingOrgCreation.organization_id == Organization.id),
        )
    )


def _missing_creation(row: Row[Any], now: datetime) -> MissingOrgCreation:
    account = row.BillingAccount
    return MissingOrgCreation(
        organization_id=row.id,
        slug=row.slug,
        user_id=row.created_by_user_id,
        created_at=row.created_at,
        upgraded=account is not None
        and (comp_active(account, now) or subscription_plan(account) is not BillingPlan.FREE),
    )


def _caps_query() -> Select[Any]:
    return (
        select(
            Organization.id,
            Organization.slug,
            Organization.plan,
            Organization.max_members,
            BillingAccount,
            StorageQuota.org_quota_bytes,
            StorageQuota.enforce,
            active_member_count(Organization.id).label("active_members"),
            org_used_bytes(Organization.id).label("storage_used_bytes"),
        )
        .select_from(Organization)
        .outerjoin(BillingAccount, BillingAccount.organization_id == Organization.id)
        .outerjoin(StorageQuota, StorageQuota.organization_id == Organization.id)
        .where(Organization.deleted_at.is_(None))
    )


def _drift(row: Row[Any], book: TermsBook, now: datetime) -> CapsDrift | None:
    account = row.BillingAccount
    entitlement = resolve_entitlement(book, account, now)
    # No quota row reads as unenforced.
    enforce = bool(row.enforce)
    if applied_caps_match(account, entitlement) and caps_match(
        entitlement,
        plan=row.plan,
        max_members=row.max_members,
        org_quota_bytes=row.org_quota_bytes,
        enforce=enforce,
    ):
        return None
    return CapsDrift(
        organization_id=row.id,
        slug=row.slug,
        plan=row.plan,
        max_members=row.max_members,
        storage_quota_bytes=row.org_quota_bytes if enforce else None,
        active_members=int(row.active_members),
        storage_used_bytes=int(row.storage_used_bytes),
        entitlement=entitlement,
        applied_storage_quota_bytes=(
            account.applied_storage_quota_bytes if account is not None else None
        ),
    )


def _details(drift: CapsDrift) -> dict[str, Any]:
    entitlement = drift.entitlement
    return {
        "plan": entitlement.plan_id,
        "seats": entitlement.seats,
        "max_members": entitlement.max_members,
        "storage_quota_bytes": drift.target_storage_quota_bytes,
        "effective_source": entitlement.source.value,
        "previous_plan": drift.plan,
        "previous_max_members": drift.max_members,
        "previous_storage_quota_bytes": drift.storage_quota_bytes,
    }
