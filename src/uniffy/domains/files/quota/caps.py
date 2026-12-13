"""Organization storage cap and usage for owners outside the files domain."""

from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import BigInteger, ColumnElement, ScalarSelect, and_, case, func, literal, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.files.storage_quota import DEFAULT_WARN_AT_PERCENT, StorageQuota
from uniffy.core.models.files.storage_usage import StorageUsage
from uniffy.core.types import generate_id


@dataclass(frozen=True, slots=True)
class OrgStorageUsage:
    used_bytes: int
    # None when no enforced organization cap applies.
    quota_bytes: int | None


def org_used_bytes(organization_id: UUID | ColumnElement[UUID]) -> ScalarSelect[int]:
    """Bytes stored across the organization's users. Given `Organization.id` it correlates with
    each row of the enclosing query.
    """
    return (
        select(func.coalesce(func.sum(StorageUsage.used_bytes), 0))
        .where(StorageUsage.organization_id == organization_id)
        .correlate_except(StorageUsage)
        .scalar_subquery()
    )


async def read_org_storage(session: AsyncSession, organization_id: UUID) -> OrgStorageUsage:
    """A pure read: unlike the quota operations it never creates the quota row."""
    used = await session.scalar(select(org_used_bytes(organization_id)))
    quota = await session.scalar(
        select(StorageQuota).where(StorageQuota.organization_id == organization_id)
    )
    cap = quota.org_quota_bytes if quota is not None and quota.enforce else None
    return OrgStorageUsage(used_bytes=int(used or 0), quota_bytes=cap)


async def stage_org_storage_cap(
    session: AsyncSession,
    organization_id: UUID,
    cap_bytes: int,
    *,
    previous_cap_bytes: int | None,
) -> None:
    """Moves the enforced organization quota to a new cap in one upsert; never commits.

    An enforced quota below the previous cap is the admin's choice and stays, clamped to the
    new cap; one at or above it follows the new cap. With no previous cap known, an enforced
    quota at or below the new cap stays. The per-user default and warning level are left alone.
    """
    if cap_bytes < 0:
        raise ValueError("cap_bytes cannot be negative")
    now = datetime.now(UTC)
    # Unqualified in ON CONFLICT DO UPDATE, the columns read the existing row under its lock.
    current = StorageQuota.org_quota_bytes
    cap = literal(cap_bytes, BigInteger)
    if previous_cap_bytes is None:
        admin_choice = current <= cap
    else:
        admin_choice = current < literal(previous_cap_bytes, BigInteger)
    kept = and_(StorageQuota.enforce.is_(True), current.is_not(None), admin_choice)
    await session.execute(
        pg_insert(StorageQuota)
        .values(
            id=generate_id(),
            organization_id=organization_id,
            org_quota_bytes=cap_bytes,
            default_user_quota_bytes=None,
            warn_at_percent=DEFAULT_WARN_AT_PERCENT,
            enforce=True,
            created_at=now,
            updated_at=now,
        )
        .on_conflict_do_update(
            constraint="uq_storage_quota_org",
            set_={
                "org_quota_bytes": case((kept, func.least(current, cap)), else_=cap),
                "enforce": True,
                "updated_at": now,
            },
        )
    )
