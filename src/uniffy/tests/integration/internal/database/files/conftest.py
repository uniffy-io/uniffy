"""Two organizations with the people a files listing has to tell apart, on the live PostgreSQL."""

from collections.abc import AsyncIterator, Sequence
from datetime import UTC, datetime
from types import SimpleNamespace as NS
from typing import Any
from uuid import UUID

import pytest_asyncio
from sqlalchemy import delete, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.auth.permissions.checker import PermissionChecker
from uniffy.core.auth.permissions.defaults import resolve_effective_policy
from uniffy.core.models.files.file import File
from uniffy.core.models.login.group import Group, GroupKind
from uniffy.core.models.login.group_member import GroupMember
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.types import AccessMode, ContentRole, ContentType, SubjectType, generate_id
from uniffy.domains.files.listing import FileListPage, FileListQuery
from uniffy.domains.files.operations import FileOperations
from uniffy.tests.integration.access.conftest import teardown_organizations

ROW_MOMENT = datetime(2026, 12, 1, 8, tzinfo=UTC)


async def _seed_world(db_session: AsyncSession) -> NS:
    suffix = generate_id().hex[-12:]

    def _user(handle: str) -> User:
        return User(
            email=f"itfl-{handle}-{suffix}@test.local",
            username=f"itfl-{handle}-{suffix}",
            full_name=f"{handle.title()} Tester",
            hashed_password="x",
        )

    owner, admin, peer, ghost, outsider = (
        _user(handle) for handle in ("owner", "admin", "peer", "ghost", "outsider")
    )
    org = Organization(name=f"itfl {suffix}", slug=f"itfl-{suffix}")
    other_org = Organization(name=f"itfl other {suffix}", slug=f"itfl-other-{suffix}")
    db_session.add_all([owner, admin, peer, ghost, outsider, org, other_org])
    await db_session.flush()

    db_session.add_all([
        OrganizationMember(user_id=owner.id, organization_id=org.id, role=OrganizationRole.OWNER),
        OrganizationMember(user_id=admin.id, organization_id=org.id, role=OrganizationRole.ADMIN),
        OrganizationMember(user_id=peer.id, organization_id=org.id, role=OrganizationRole.MEMBER),
        OrganizationMember(
            user_id=ghost.id,
            organization_id=org.id,
            role=OrganizationRole.MEMBER,
            is_active=False,
        ),
        OrganizationMember(
            user_id=outsider.id, organization_id=other_org.id, role=OrganizationRole.OWNER
        ),
    ])
    readers = Group(
        organization_id=org.id,
        name=f"Readers {suffix}",
        slug=f"readers-{suffix}",
        kind=GroupKind.ACCESS,
        created_by_user_id=owner.id,
    )
    db_session.add(readers)
    await db_session.flush()
    db_session.add(GroupMember(group_id=readers.id, user_id=peer.id))
    await db_session.commit()

    return NS(
        org_id=org.id,
        other_org_id=other_org.id,
        owner_id=owner.id,
        admin_id=admin.id,
        peer_id=peer.id,
        ghost_id=ghost.id,
        outsider_id=outsider.id,
        readers_id=readers.id,
        org_ids=[org.id, other_org.id],
        user_ids=[owner.id, admin.id, peer.id, ghost.id, outsider.id],
    )


@pytest_asyncio.fixture(loop_scope="session")
async def world(session: AsyncSession) -> AsyncIterator[NS]:
    seeded = await _seed_world(session)
    try:
        yield seeded
    finally:
        await session.rollback()
        await session.execute(delete(File).where(File.organization_id.in_(seeded.org_ids)))
        await session.commit()
        await teardown_organizations(session, seeded.org_ids, seeded.user_ids)


def make_file(
    organization_id: UUID,
    owner_id: UUID,
    filename: str = "file.txt",
    *,
    access_mode: AccessMode | None = AccessMode.OWNER_ONLY,
    baseline_role: ContentRole | None = None,
    **fields: object,
) -> File:
    return File(
        organization_id=organization_id,
        owner_id=owner_id,
        filename=filename,
        original_filename=filename,
        mime_type=fields.pop("mime_type", "text/plain"),
        size_bytes=fields.pop("size_bytes", 1),
        storage_key=f"itfl/{generate_id().hex}",
        storage_bucket="itfl",
        access_mode=access_mode,
        baseline_role=baseline_role,
        **fields,
    )


def file_row(organization_id: UUID, owner_id: UUID, **overrides: object) -> dict[str, Any]:
    """Column values for a bulk ``insert(File)``, which skips the model's Python-side defaults."""
    row: dict[str, Any] = {
        "id": generate_id(),
        "organization_id": organization_id,
        "owner_id": owner_id,
        "access_mode": AccessMode.OWNER_ONLY,
        "filename": "file.txt",
        "original_filename": "file.txt",
        "mime_type": "text/plain",
        "size_bytes": 1,
        "storage_key": f"itfl/{generate_id().hex}",
        "storage_bucket": "itfl",
        "created_at": ROW_MOMENT,
        "updated_at": ROW_MOMENT,
    }
    row.update(overrides)
    return row


async def insert_files(session: AsyncSession, rows: list[dict[str, Any]]) -> list[UUID]:
    await session.execute(insert(File), rows)
    await session.commit()
    return [row["id"] for row in rows]


def walked_ids(pages: Sequence[FileListPage]) -> list[UUID]:
    return [file.id for page in pages for file in page.files]


def grant(
    organization_id: UUID,
    file_id: UUID,
    subject_id: UUID,
    role: ContentRole,
    *,
    added_by: UUID,
    subject_type: SubjectType = SubjectType.USER,
    content_type: ContentType = ContentType.FILE,
    **fields: object,
) -> ContentMember:
    return ContentMember(
        organization_id=organization_id,
        content_type=content_type,
        content_id=file_id,
        subject_type=subject_type,
        subject_id=subject_id,
        role=role,
        added_by_user_id=added_by,
        **fields,
    )


async def list_all(
    session: AsyncSession,
    user_id: UUID,
    organization_id: UUID,
    listing: FileListQuery,
    page_size: int = 200,
) -> list[FileListPage]:
    """Walk every page of a listing the way a client follows ``next_cursor``."""
    operations = FileOperations(session)
    pages = [await operations.list_files(user_id, organization_id, listing, page_size=page_size)]
    while pages[-1].next_cursor is not None:
        pages.append(
            await operations.list_files(
                user_id,
                organization_id,
                listing,
                cursor=pages[-1].next_cursor,
                page_size=page_size,
            )
        )
    return pages


async def listed_ids(
    session: AsyncSession,
    user_id: UUID,
    organization_id: UUID,
    listing: FileListQuery,
) -> set[UUID]:
    pages = await list_all(session, user_id, organization_id, listing)
    return {file.id for page in pages for file in page.files}


async def reported_modes(
    session: AsyncSession, organization_id: UUID, file_ids: Sequence[UUID]
) -> dict[UUID, AccessMode]:
    """The access mode ListFiles reports for each file, resolved the way its handler does."""
    default_mode, default_baseline = await PermissionChecker(session).get_org_defaults(
        organization_id, ContentType.FILE
    )
    rows = await session.execute(
        select(File.id, File.access_mode, File.baseline_role).where(File.id.in_(file_ids))
    )
    return {
        row.id: resolve_effective_policy(
            row.access_mode, row.baseline_role, default_mode, default_baseline
        )[0]
        for row in rows
    }
