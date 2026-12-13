"""Storage counters follow stored bytes: attachment copies, the read-only check and the recount."""

from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy import delete, func, select, update

from uniffy.core.errors import ValidationError
from uniffy.core.models.files.attachment import Attachment
from uniffy.core.models.files.file import File
from uniffy.core.models.files.file_version import FileVersion
from uniffy.core.models.files.folder import Folder
from uniffy.core.models.files.storage_quota import StorageQuota
from uniffy.core.models.files.storage_usage import StorageUsage
from uniffy.core.models.notes.note import Note
from uniffy.core.search.indexer import SearchIndexer
from uniffy.core.types import AccessMode, ContentType, generate_id
from uniffy.domains.files.attachments.operations import AttachmentOperations
from uniffy.domains.files.quota.operations import QuotaOperations
from uniffy.domains.files.quota.usage import stage_usage_change, stage_usage_recount

pytestmark = pytest.mark.asyncio(loop_scope="session")


def _file(env, *, owner_id, size: int, folder_id=None, is_deleted: bool = False) -> File:
    suffix = generate_id().hex[:8]
    return File(
        organization_id=env.org_id,
        owner_id=owner_id,
        filename=f"itdb-{suffix}.txt",
        original_filename=f"itdb-{suffix}.txt",
        mime_type="text/plain",
        size_bytes=size,
        storage_key=f"itdb/{suffix}",
        storage_bucket="itdb",
        folder_id=folder_id,
        access_mode=AccessMode.OWNER_ONLY,
        baseline_role=None,
        is_deleted=is_deleted,
    )


def _version(file: File, *, number: int, size: int, uploaded_by) -> FileVersion:
    return FileVersion(
        file_id=file.id,
        version_number=number,
        size_bytes=size,
        storage_key=f"{file.storage_key}/v{number}",
        storage_bucket="itdb",
        uploaded_by=uploaded_by,
    )


async def _usage(session, env, user_id) -> tuple[int, int] | None:
    row = (
        await session.execute(
            select(StorageUsage.used_bytes, StorageUsage.file_count).where(
                StorageUsage.organization_id == env.org_id, StorageUsage.user_id == user_id
            )
        )
    ).first()
    return None if row is None else (row.used_bytes, row.file_count)


async def _cleanup(session, org_id) -> None:
    await session.rollback()
    await session.execute(
        update(File).where(File.organization_id == org_id).values(current_version_id=None)
    )
    org_file_ids = select(File.id).where(File.organization_id == org_id)
    await session.execute(delete(FileVersion).where(FileVersion.file_id.in_(org_file_ids)))
    await session.execute(delete(Attachment).where(Attachment.organization_id == org_id))
    await session.execute(delete(File).where(File.organization_id == org_id))
    await session.execute(delete(Folder).where(Folder.organization_id == org_id))
    await session.execute(delete(Note).where(Note.organization_id == org_id))
    await session.execute(delete(StorageUsage).where(StorageUsage.organization_id == org_id))
    await session.execute(delete(StorageQuota).where(StorageQuota.organization_id == org_id))
    await session.commit()


async def _source_and_note(session, env, *, size: int) -> tuple[File, Note]:
    folder = Folder(
        organization_id=env.org_id,
        owner_id=env.admin_id,
        name=f"itdb-docs-{generate_id().hex[:8]}",
        access_mode=AccessMode.OWNER_ONLY,
    )
    session.add(folder)
    await session.flush()
    source = _file(env, owner_id=env.admin_id, size=size, folder_id=folder.id)
    suffix = generate_id().hex[:8]
    note = Note(
        organization_id=env.org_id,
        owner_id=env.admin_id,
        title=f"itdb-note-{suffix}",
        slug=f"itdb-{suffix}",
        access_mode=AccessMode.OWNER_ONLY,
        baseline_role=None,
    )
    session.add_all([source, note])
    await session.commit()
    return source, note


async def test_a_copied_attachment_counts_for_the_attacher_until_it_is_detached(
    session, env
) -> None:
    ops = AttachmentOperations(session, AsyncMock(), MagicMock(spec=SearchIndexer))
    try:
        source, note = await _source_and_note(session, env, size=40)

        attachment = await ops.attach_file(
            env.admin_id, env.org_id, ContentType.NOTE, note.id, source.id
        )
        await session.commit()
        assert attachment.file_id != source.id
        assert await _usage(session, env, env.admin_id) == (40, 1)

        assert await ops.detach_file(env.admin_id, env.org_id, attachment.id)
        await session.commit()
        assert await _usage(session, env, env.admin_id) == (0, 0)
    finally:
        await _cleanup(session, env.org_id)


async def test_a_copy_that_does_not_fit_is_refused_before_any_bytes_move(session, env) -> None:
    storage = AsyncMock()
    ops = AttachmentOperations(session, storage, MagicMock(spec=SearchIndexer))
    try:
        source, note = await _source_and_note(session, env, size=40)
        session.add(StorageQuota(organization_id=env.org_id, org_quota_bytes=60, enforce=True))
        await stage_usage_change(
            session, env.org_id, env.admin_id, bytes_delta=40, file_count_delta=1
        )
        await session.commit()

        with pytest.raises(ValidationError):
            await ops.attach_file(env.admin_id, env.org_id, ContentType.NOTE, note.id, source.id)
        await session.rollback()

        storage.copy_object.assert_not_awaited()
        files = await session.scalar(
            select(func.count(File.id)).where(File.organization_id == env.org_id)
        )
        assert files == 1
        assert await _usage(session, env, env.admin_id) == (40, 1)
    finally:
        await _cleanup(session, env.org_id)


async def test_the_quota_check_creates_no_rows(session, env) -> None:
    try:
        result = await QuotaOperations(session).check_quota(env.org_id, env.member_id, 10**12)

        assert result.allowed
        assert result.quota_bytes is None
        quotas = await session.scalar(
            select(func.count(StorageQuota.id)).where(StorageQuota.organization_id == env.org_id)
        )
        assert quotas == 0
        assert await _usage(session, env, env.member_id) is None
    finally:
        await _cleanup(session, env.org_id)


async def test_usage_changes_create_the_row_and_stop_at_zero(session, env) -> None:
    try:
        await stage_usage_change(
            session, env.org_id, env.member_id, bytes_delta=-5, file_count_delta=-1
        )
        assert await _usage(session, env, env.member_id) == (0, 0)
        await stage_usage_change(
            session, env.org_id, env.member_id, bytes_delta=30, file_count_delta=2
        )
        await stage_usage_change(
            session, env.org_id, env.member_id, bytes_delta=-50, file_count_delta=-1
        )
        await session.commit()
        assert await _usage(session, env, env.member_id) == (0, 1)
    finally:
        await _cleanup(session, env.org_id)


async def test_the_recount_counts_versions_for_their_uploader_and_keeps_trash(session, env) -> None:
    try:
        shared = _file(env, owner_id=env.admin_id, size=30)
        trashed = _file(env, owner_id=env.member_id, size=5, is_deleted=True)
        unversioned = _file(env, owner_id=env.admin_id, size=7)
        session.add_all([shared, trashed, unversioned])
        await session.flush()
        session.add_all([
            _version(shared, number=1, size=10, uploaded_by=env.admin_id),
            _version(shared, number=2, size=30, uploaded_by=env.member_id),
            _version(trashed, number=1, size=5, uploaded_by=env.member_id),
        ])
        session.add(
            StorageUsage(
                organization_id=env.org_id, user_id=env.admin_id, used_bytes=999, file_count=9
            )
        )
        await session.commit()

        await stage_usage_recount(session, env.org_id)
        await session.commit()

        assert await _usage(session, env, env.admin_id) == (17, 2)
        assert await _usage(session, env, env.member_id) == (35, 1)

        await session.execute(
            delete(FileVersion).where(
                FileVersion.file_id.in_([shared.id, trashed.id, unversioned.id])
            )
        )
        await session.execute(delete(File).where(File.organization_id == env.org_id))
        await session.commit()
        await stage_usage_recount(session, env.org_id)
        await session.commit()

        assert await _usage(session, env, env.admin_id) == (0, 0)
        assert await _usage(session, env, env.member_id) == (0, 0)
    finally:
        await _cleanup(session, env.org_id)
