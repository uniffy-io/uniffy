"""Per-user storage counters: changes that join the caller's transaction, and the recount."""

from collections.abc import Sequence
from datetime import UTC, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import BigInteger, ColumnElement, case, exists, func, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.files.file import File
from uniffy.core.models.files.file_version import FileVersion
from uniffy.core.models.files.storage_usage import StorageUsage
from uniffy.core.models.login.user import User
from uniffy.core.types import generate_id

logger = logger.bind(component="files.quota.usage")


async def stage_usage_change(
    session: AsyncSession,
    organization_id: UUID,
    user_id: UUID,
    *,
    bytes_delta: int,
    file_count_delta: int,
) -> None:
    """The arithmetic runs in SQL so concurrent writers add up; a missing row is created and
    both counters stop at zero.
    """
    now = datetime.now(UTC)
    statement = pg_insert(StorageUsage).values(
        id=generate_id(),
        organization_id=organization_id,
        user_id=user_id,
        used_bytes=max(bytes_delta, 0),
        file_count=max(file_count_delta, 0),
        updated_at=now,
    )
    await session.execute(
        statement.on_conflict_do_update(
            constraint="uq_storage_usage_org_user",
            set_={
                "used_bytes": func.greatest(0, StorageUsage.used_bytes + bytes_delta),
                "file_count": func.greatest(0, StorageUsage.file_count + file_count_delta),
                "updated_at": now,
            },
        )
    )


def _erased(departed_user_id: UUID | None) -> ColumnElement[bool]:
    """An account being erased counts as erased before its row says so."""
    erased = User.erased_at.is_not(None)
    if departed_user_id is None:
        return erased
    return or_(erased, User.id == departed_user_id)


async def _stored_totals(
    session: AsyncSession,
    organization_id: UUID,
    user_id: UUID | None,
    departed_user_id: UUID | None,
) -> dict[UUID, tuple[int, int]]:
    """Mirrors what the counters add: every stored version counts for whoever uploaded it and
    every file for its owner, trash included, since both hold storage until purged. Versions an
    erased account uploaded count for the file's owner, who is the one still storing them.
    """
    accountable = case((_erased(departed_user_id), File.owner_id), else_=FileVersion.uploaded_by)
    version_bytes = (
        select(
            accountable.label("user_id"),
            func.sum(FileVersion.size_bytes.cast(BigInteger)).label("bytes"),
        )
        .join(File, File.id == FileVersion.file_id)
        .join(User, User.id == FileVersion.uploaded_by)
        .where(File.organization_id == organization_id)
        .group_by(accountable)
    )
    # A file stored before versions existed has no version row; its own size stands in.
    unversioned_bytes = (
        select(
            File.owner_id.label("user_id"),
            func.sum(File.size_bytes.cast(BigInteger)).label("bytes"),
        )
        .where(
            File.organization_id == organization_id,
            ~exists().where(FileVersion.file_id == File.id),
        )
        .group_by(File.owner_id)
    )
    file_counts = (
        select(File.owner_id.label("user_id"), func.count(File.id).label("files"))
        .where(File.organization_id == organization_id)
        .group_by(File.owner_id)
    )
    if user_id is not None:
        version_bytes = version_bytes.where(accountable == user_id)
        unversioned_bytes = unversioned_bytes.where(File.owner_id == user_id)
        file_counts = file_counts.where(File.owner_id == user_id)

    totals: dict[UUID, tuple[int, int]] = {}
    for query in (version_bytes, unversioned_bytes):
        for row in (await session.execute(query)).all():
            used, files = totals.get(row.user_id, (0, 0))
            totals[row.user_id] = (used + int(row.bytes or 0), files)
    for row in (await session.execute(file_counts)).all():
        used, _ = totals.get(row.user_id, (0, 0))
        totals[row.user_id] = (used, int(row.files))
    return totals


async def _erased_without_storage(
    session: AsyncSession,
    candidates: set[UUID],
    totals: dict[UUID, tuple[int, int]],
    departed_user_id: UUID | None,
) -> set[UUID]:
    idle = [owner for owner in candidates if totals.get(owner, (0, 0)) == (0, 0)]
    if not idle:
        return set()
    return set(
        (await session.execute(select(User.id).where(User.id.in_(idle), _erased(departed_user_id))))
        .scalars()
        .all()
    )


async def stage_usage_recount(
    session: AsyncSession,
    organization_id: UUID,
    user_id: UUID | None = None,
    *,
    departed_user_id: UUID | None = None,
) -> Sequence[StorageUsage]:
    """Rebuilds the counters of one organization, or of one person in it, from what is stored.
    Counters of people who no longer store anything drop to zero, and an erased account that
    stores nothing keeps no counter at all.
    """
    totals = await _stored_totals(session, organization_id, user_id, departed_user_id)
    query = select(StorageUsage).where(StorageUsage.organization_id == organization_id)
    if user_id is not None:
        query = query.where(StorageUsage.user_id == user_id)
    rows = {row.user_id: row for row in (await session.execute(query)).scalars().all()}

    now = datetime.now(UTC)
    owners = set(totals) | set(rows)
    if user_id is not None:
        owners.add(user_id)
    for owner in await _erased_without_storage(
        session, owners - {user_id}, totals, departed_user_id
    ):
        owners.discard(owner)
        if owner in rows:
            await session.delete(rows.pop(owner))
    for owner in owners:
        used, files = totals.get(owner, (0, 0))
        row = rows.get(owner)
        if row is None:
            row = StorageUsage(organization_id=organization_id, user_id=owner)
            session.add(row)
            rows[owner] = row
        elif row.used_bytes != used or row.file_count != files:
            logger.info(
                "Usage drift corrected",
                organization_id=str(organization_id),
                user_id=str(owner),
                old_bytes=row.used_bytes,
                new_bytes=used,
                old_count=row.file_count,
                new_count=files,
            )
        row.used_bytes = used
        row.file_count = files
        row.last_recalculated_at = now
        row.updated_at = now
    await session.flush()
    return [rows[owner] for owner in sorted(owners)]
