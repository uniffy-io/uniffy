"""Storage quota operations for managing org and user quotas."""

from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.auth.domain_admin import is_domain_admin
from uniffy.core.auth.permissions.checker import PermissionChecker
from uniffy.core.errors import NotFoundError, PermissionDeniedError, ValidationError
from uniffy.core.models.files.storage_quota import DEFAULT_WARN_AT_PERCENT, StorageQuota
from uniffy.core.models.files.storage_usage import StorageUsage
from uniffy.core.models.files.user_storage_quota_override import UserStorageQuotaOverride
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.login.user import User
from uniffy.core.types import DomainType
from uniffy.domains.billing.entitlements import (
    lock_plan_storage_cap,
    require_storage_quota_within_plan,
)
from uniffy.domains.files.quota.usage import stage_usage_change, stage_usage_recount

logger = logger.bind(component="files.quota.operations")


@dataclass(frozen=True)
class UserUsageRow:
    """Admin storage table row; members without usage get used_bytes=0."""

    user_id: UUID
    display_name: str
    email: str
    organization_id: UUID
    used_bytes: int
    file_count: int
    has_override: bool
    effective_quota_bytes: int | None
    last_recalculated_at: datetime | None


@dataclass(frozen=True)
class QuotaCheckResult:
    """Result of a quota check; quota_bytes=None means unlimited."""

    allowed: bool
    reason: str
    usage_percent: float
    current_used_bytes: int
    quota_bytes: int | None
    remaining_bytes: int | None


class QuotaOperations:
    """Org quota config, per-user overrides, materialized usage tracking, enforcement checks."""

    def __init__(self, session: AsyncSession) -> None:
        self.session = session
        self.permission_checker = PermissionChecker(session)

    async def _require_admin(self, user_id: UUID, organization_id: UUID) -> None:
        is_org_admin = await self.permission_checker.is_org_admin(user_id, organization_id)
        if is_org_admin:
            return

        is_files_admin = await is_domain_admin(
            self.session, user_id, organization_id, DomainType.FILES
        )
        if is_files_admin:
            return

        raise PermissionDeniedError("manage", "storage quotas")

    async def get_org_quota(self, organization_id: UUID) -> StorageQuota:
        """Get-or-create the org quota config; defaults to unlimited."""
        result = await self.session.execute(
            select(StorageQuota).where(StorageQuota.organization_id == organization_id)
        )
        quota = result.scalar_one_or_none()
        if quota is not None:
            return quota

        quota = StorageQuota(
            organization_id=organization_id,
            org_quota_bytes=None,
            default_user_quota_bytes=None,
            warn_at_percent=DEFAULT_WARN_AT_PERCENT,
            enforce=True,
        )
        self.session.add(quota)
        try:
            await self.session.commit()
        except IntegrityError:
            await self.session.rollback()
            result = await self.session.execute(
                select(StorageQuota).where(StorageQuota.organization_id == organization_id)
            )
            existing = result.scalar_one_or_none()
            if existing is None:
                raise
            return existing
        await self.session.refresh(quota)
        return quota

    async def set_org_quota(
        self,
        user_id: UUID,
        organization_id: UUID,
        org_quota_bytes: int | None = None,
        default_user_quota_bytes: int | None = None,
        warn_at_percent: int | None = None,
        enforce: bool | None = None,
    ) -> StorageQuota:
        """Upsert the org quota config; None values keep the existing field."""
        await self._require_admin(user_id, organization_id)

        if warn_at_percent is not None and (warn_at_percent < 1 or warn_at_percent > 100):
            raise ValidationError("warn_at_percent", "Must be between 1 and 100")

        # Created first: creating commits, which would drop the locks taken below.
        await self.get_org_quota(organization_id)
        # The plan cap writers lock the billing row and then the quota row; same order here.
        plan_cap_bytes = await lock_plan_storage_cap(self.session, organization_id)
        quota = await self.session.scalar(
            select(StorageQuota)
            .where(StorageQuota.organization_id == organization_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if quota is None:
            raise NotFoundError("Storage quota", str(organization_id))
        # A None org_quota_bytes clears the quota to unlimited.
        require_storage_quota_within_plan(
            plan_cap_bytes,
            org_quota_bytes=org_quota_bytes,
            enforce=quota.enforce if enforce is None else enforce,
        )

        if org_quota_bytes is not None:
            quota.org_quota_bytes = org_quota_bytes
        elif org_quota_bytes is None and org_quota_bytes != quota.org_quota_bytes:
            quota.org_quota_bytes = None

        if default_user_quota_bytes is not None:
            quota.default_user_quota_bytes = default_user_quota_bytes

        if warn_at_percent is not None:
            quota.warn_at_percent = warn_at_percent

        if enforce is not None:
            quota.enforce = enforce

        quota.updated_at = datetime.now(UTC)

        await self.session.commit()
        await self.session.refresh(quota)
        return quota

    async def get_user_quota_override(
        self,
        organization_id: UUID,
        user_id: UUID,
    ) -> UserStorageQuotaOverride | None:
        result = await self.session.execute(
            select(UserStorageQuotaOverride).where(
                UserStorageQuotaOverride.organization_id == organization_id,
                UserStorageQuotaOverride.user_id == user_id,
            )
        )
        return result.scalar_one_or_none()

    async def set_user_quota_override(
        self,
        admin_user_id: UUID,
        organization_id: UUID,
        user_id: UUID,
        quota_bytes: int,
        note: str | None = None,
    ) -> UserStorageQuotaOverride:
        """Upsert a per-user quota override."""
        await self._require_admin(admin_user_id, organization_id)

        if quota_bytes < 0:
            raise ValidationError("quota_bytes", "Quota must be non-negative")

        existing = await self.get_user_quota_override(organization_id, user_id)

        if existing:
            existing.quota_bytes = quota_bytes
            existing.note = note
            existing.created_by = admin_user_id
            existing.updated_at = datetime.now(UTC)
            await self.session.commit()
            await self.session.refresh(existing)
            return existing

        override = UserStorageQuotaOverride(
            organization_id=organization_id,
            user_id=user_id,
            quota_bytes=quota_bytes,
            note=note,
            created_by=admin_user_id,
        )
        self.session.add(override)
        await self.session.commit()
        await self.session.refresh(override)
        return override

    async def remove_user_quota_override(
        self,
        admin_user_id: UUID,
        organization_id: UUID,
        user_id: UUID,
    ) -> bool:
        """Remove a per-user override, reverting to org default."""
        await self._require_admin(admin_user_id, organization_id)

        existing = await self.get_user_quota_override(organization_id, user_id)
        if not existing:
            raise NotFoundError("UserStorageQuotaOverride", user_id)

        await self.session.delete(existing)
        await self.session.commit()
        return True

    async def list_user_quota_overrides(
        self,
        admin_user_id: UUID,
        organization_id: UUID,
    ) -> list[UserStorageQuotaOverride]:
        await self._require_admin(admin_user_id, organization_id)

        result = await self.session.execute(
            select(UserStorageQuotaOverride)
            .where(UserStorageQuotaOverride.organization_id == organization_id)
            .order_by(UserStorageQuotaOverride.created_at.desc())
        )
        return list(result.scalars().all())

    async def get_effective_user_quota(
        self,
        organization_id: UUID,
        user_id: UUID,
    ) -> int | None:
        """Resolution: user override > org default > unlimited (None)."""
        override = await self.get_user_quota_override(organization_id, user_id)
        if override:
            return override.quota_bytes

        org_quota = await self.get_org_quota(organization_id)
        return org_quota.default_user_quota_bytes

    async def get_user_usage(
        self,
        organization_id: UUID,
        user_id: UUID,
    ) -> StorageUsage:
        """Get-or-create a per-user usage row."""
        result = await self.session.execute(
            select(StorageUsage).where(
                StorageUsage.organization_id == organization_id,
                StorageUsage.user_id == user_id,
            )
        )
        usage = result.scalar_one_or_none()

        if usage is None:
            usage = StorageUsage(
                organization_id=organization_id,
                user_id=user_id,
                used_bytes=0,
                file_count=0,
            )
            self.session.add(usage)
            await self.session.commit()
            await self.session.refresh(usage)

        return usage

    async def get_org_usage(self, organization_id: UUID) -> tuple[int, int]:
        """Returns (total_used_bytes, total_file_count) summed across users."""
        result = await self.session.execute(
            select(
                func.coalesce(func.sum(StorageUsage.used_bytes), 0),
                func.coalesce(func.sum(StorageUsage.file_count), 0),
            ).where(StorageUsage.organization_id == organization_id)
        )
        row = result.one()
        return int(row[0]), int(row[1])

    async def list_user_usage(
        self,
        admin_user_id: UUID,
        organization_id: UUID,
    ) -> list[UserUsageRow]:
        """One row per active member; LEFT JOINs surface zero-usage members;
        sort by used_bytes DESC.
        """
        await self._require_admin(admin_user_id, organization_id)

        org_quota = await self.get_org_quota(organization_id)
        org_default = org_quota.default_user_quota_bytes

        used_col = func.coalesce(StorageUsage.used_bytes, 0).label("used_bytes")
        file_col = func.coalesce(StorageUsage.file_count, 0).label("file_count")

        stmt = (
            select(
                OrganizationMember.user_id,
                User.full_name,
                User.username,
                User.email,
                used_col,
                file_col,
                StorageUsage.last_recalculated_at,
                UserStorageQuotaOverride.quota_bytes.label("override_bytes"),
            )
            .select_from(OrganizationMember)
            .outerjoin(
                StorageUsage,
                (StorageUsage.user_id == OrganizationMember.user_id)
                & (StorageUsage.organization_id == OrganizationMember.organization_id),
            )
            .outerjoin(
                UserStorageQuotaOverride,
                (UserStorageQuotaOverride.user_id == OrganizationMember.user_id)
                & (UserStorageQuotaOverride.organization_id == OrganizationMember.organization_id),
            )
            .join(User, User.id == OrganizationMember.user_id)
            .join(Organization, Organization.id == OrganizationMember.organization_id)
            .where(
                OrganizationMember.organization_id == organization_id,
                OrganizationMember.is_active.is_(True),
                User.is_active.is_(True),
                Organization.deleted_at.is_(None),
                Organization.is_suspended.is_(False),
            )
            .order_by(used_col.desc(), OrganizationMember.user_id.asc())
        )

        result = await self.session.execute(stmt)
        rows: list[UserUsageRow] = []
        for row in result.all():
            override_bytes = row.override_bytes
            effective_quota = override_bytes if override_bytes is not None else org_default
            rows.append(
                UserUsageRow(
                    user_id=row.user_id,
                    display_name=row.full_name or row.username,
                    email=row.email,
                    organization_id=organization_id,
                    used_bytes=int(row.used_bytes),
                    file_count=int(row.file_count),
                    has_override=override_bytes is not None,
                    effective_quota_bytes=effective_quota,
                    last_recalculated_at=row.last_recalculated_at,
                )
            )
        return rows

    async def increment_usage(
        self,
        organization_id: UUID,
        user_id: UUID,
        bytes_delta: int,
        file_count_delta: int = 1,
    ) -> StorageUsage:
        await stage_usage_change(
            self.session,
            organization_id,
            user_id,
            bytes_delta=bytes_delta,
            file_count_delta=file_count_delta,
        )
        await self.session.commit()
        return await self.get_user_usage(organization_id, user_id)

    async def decrement_usage(
        self,
        organization_id: UUID,
        user_id: UUID,
        bytes_delta: int,
        file_count_delta: int = 1,
    ) -> StorageUsage:
        await stage_usage_change(
            self.session,
            organization_id,
            user_id,
            bytes_delta=-bytes_delta,
            file_count_delta=-file_count_delta,
        )
        await self.session.commit()
        return await self.get_user_usage(organization_id, user_id)

    async def check_quota(
        self,
        organization_id: UUID,
        user_id: UUID,
        additional_bytes: int,
    ) -> QuotaCheckResult:
        """Gate an upload against user-level and org-level quotas. A pure read, so a caller can
        check inside its own transaction.
        """
        org_quota = await self.session.scalar(
            select(StorageQuota).where(StorageQuota.organization_id == organization_id)
        )
        # No quota row reads as the defaults get_org_quota would create: unlimited, enforced.
        enforce = org_quota.enforce if org_quota is not None else True
        org_cap = org_quota.org_quota_bytes if org_quota is not None else None
        override = await self.get_user_quota_override(organization_id, user_id)
        if override is not None:
            effective_user_quota = override.quota_bytes
        else:
            effective_user_quota = (
                org_quota.default_user_quota_bytes if org_quota is not None else None
            )
        user_used = int(
            await self.session.scalar(
                select(StorageUsage.used_bytes).where(
                    StorageUsage.organization_id == organization_id,
                    StorageUsage.user_id == user_id,
                )
            )
            or 0
        )

        if effective_user_quota is not None and user_used + additional_bytes > effective_user_quota:
            usage_percent = (
                (user_used / effective_user_quota * 100) if effective_user_quota > 0 else 100.0
            )
            remaining = max(0, effective_user_quota - user_used)
            if enforce:
                return QuotaCheckResult(
                    allowed=False,
                    reason="User storage quota exceeded",
                    usage_percent=usage_percent,
                    current_used_bytes=user_used,
                    quota_bytes=effective_user_quota,
                    remaining_bytes=remaining,
                )
            logger.warning(
                "User quota exceeded but enforcement disabled",
                user_id=str(user_id),
                used=user_used,
                quota=effective_user_quota,
            )

        if org_cap is not None:
            org_used, _ = await self.get_org_usage(organization_id)
            if org_used + additional_bytes > org_cap:
                org_usage_percent = (org_used / org_cap * 100) if org_cap > 0 else 100.0
                if enforce:
                    return QuotaCheckResult(
                        allowed=False,
                        reason="Organization storage quota exceeded",
                        usage_percent=org_usage_percent,
                        current_used_bytes=org_used,
                        quota_bytes=org_cap,
                        remaining_bytes=max(0, org_cap - org_used),
                    )
                logger.warning(
                    "Org quota exceeded but enforcement disabled",
                    organization_id=str(organization_id),
                    used=org_used,
                    quota=org_cap,
                )

        usage_percent = 0.0
        remaining = None
        if effective_user_quota is not None and effective_user_quota > 0:
            usage_percent = user_used / effective_user_quota * 100
            remaining = max(0, effective_user_quota - user_used)

        return QuotaCheckResult(
            allowed=True,
            reason="Within quota",
            usage_percent=usage_percent,
            current_used_bytes=user_used,
            quota_bytes=effective_user_quota,
            remaining_bytes=remaining,
        )

    async def require_room(
        self, organization_id: UUID, user_id: UUID, additional_bytes: int
    ) -> None:
        """Refuses the bytes the way an upload is refused; joins the caller's transaction."""
        result = await self.check_quota(organization_id, user_id, additional_bytes)
        if not result.allowed:
            raise ValidationError("quota", result.reason)

    async def recalculate_usage(
        self,
        organization_id: UUID,
        user_id: UUID,
    ) -> StorageUsage:
        """Corrects drift of the materialized counter from what is stored."""
        (usage,) = await stage_usage_recount(self.session, organization_id, user_id)
        await self.session.commit()
        return usage

    async def recalculate_org_usage(
        self,
        organization_id: UUID,
    ) -> list[StorageUsage]:
        usage = list(await stage_usage_recount(self.session, organization_id))
        await self.session.commit()
        return usage
