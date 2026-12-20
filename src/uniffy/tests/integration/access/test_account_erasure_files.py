"""What account erasure does to files, folders, attachments and uploads, on real rows."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit.actions import Action
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.comments.comment import Comment, CommentAnchorType
from uniffy.core.models.files.attachment import Attachment
from uniffy.core.models.files.file import (
    ExtractionStatus,
    File,
    PlaybackStatus,
    ThumbnailStatus,
)
from uniffy.core.models.files.file_version import FileVersion
from uniffy.core.models.files.folder import Folder
from uniffy.core.models.files.media_info import FileMediaInfo
from uniffy.core.models.files.multipart_part import MultipartPart
from uniffy.core.models.files.multipart_upload import MultipartUpload, UploadStatus
from uniffy.core.models.files.rendition import FileRendition
from uniffy.core.models.files.storage_usage import StorageUsage
from uniffy.core.models.login.user import User
from uniffy.core.models.notes.note import Note
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.projects.project import Project
from uniffy.core.models.projects.task import Task
from uniffy.core.models.search import SearchRemovalQueue
from uniffy.core.models.tags.tag import Tag, TagAssignment
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import AccessMode, ContentRole, ContentType, SubjectType, generate_id
from uniffy.core.users.erasure import ErasureScope, ErasureServices
from uniffy.domains.files.attachments.folders import (
    ATTACHMENTS_FOLDER_NAME,
    stage_personal_attachments_folder,
)
from uniffy.domains.files.erasure import erase_files_content
from uniffy.domains.files.quota.usage import stage_usage_recount
from uniffy.domains.files.search import FileSearchOperations
from uniffy.domains.files.thumbnails import get_thumbnail_key
from uniffy.domains.notes.erasure import erase_notes_content
from uniffy.tests.integration.access.recording_search import (
    RecordingSearchEngine,
    recording_indexer,
)
from uniffy.tests.integration.access.recording_storage import RecordingStorage

pytestmark = pytest.mark.asyncio(loop_scope="session")

_UPLOAD_ID = "erasure-test-upload"


@pytest_asyncio.fixture(loop_scope="session")
async def departed(session, access) -> AsyncIterator[None]:
    """The accounts are inactive, as they are while erasers run; file rows the shared teardown
    does not know go before it.
    """
    await session.execute(
        update(User)
        .where(User.id.in_([access.member_id, access.outsider_id]))
        .values(is_active=False)
    )
    await session.commit()
    try:
        yield
    finally:
        await session.rollback()
        in_orgs = File.organization_id.in_(access.org_ids)
        await session.execute(update(File).where(in_orgs).values(current_version_id=None))
        await session.execute(
            delete(FileVersion).where(FileVersion.file_id.in_(select(File.id).where(in_orgs)))
        )
        await session.execute(
            delete(Attachment).where(Attachment.organization_id.in_(access.org_ids))
        )
        await session.execute(
            delete(MultipartUpload).where(MultipartUpload.organization_id.in_(access.org_ids))
        )
        for org_id in access.org_ids:
            await session.execute(
                delete(FileRendition).where(FileRendition.storage_key.like(f"{org_id}/%"))
            )
        # The dev worker drains this queue too; whichever comes first removes the rows.
        await session.execute(
            delete(SearchRemovalQueue).where(SearchRemovalQueue.organization_id.in_(access.org_ids))
        )
        await session.execute(delete(File).where(in_orgs))
        await session.commit()


def _scope(access: NS, *, user_id: UUID | None = None, continues: bool = True) -> ErasureScope:
    return ErasureScope(
        user_id=user_id or access.member_id,
        organization_id=access.org_id if continues else access.other_org_id,
        organization_continues=continues,
        delete_authored_content=False,
    )


async def _erase(
    session: AsyncSession,
    scope: ErasureScope,
    storage: RecordingStorage,
    engine: RecordingSearchEngine | None = None,
) -> None:
    services = ErasureServices(search_indexer=recording_indexer(engine), storage=storage)
    await erase_files_content(session, scope, services)


async def _file(
    session: AsyncSession,
    organization_id: UUID,
    owner_id: UUID,
    *,
    access_mode: AccessMode = AccessMode.OWNER_ONLY,
    baseline_role: ContentRole | None = None,
    folder_id: UUID | None = None,
    is_deleted: bool = False,
    version_sizes: dict[UUID, int] | None = None,
) -> File:
    """A stored file; ``version_sizes`` gives it one version per uploader."""
    name = f"erasure-{generate_id().hex[:10]}.txt"
    file = File(
        organization_id=organization_id,
        owner_id=owner_id,
        access_mode=access_mode,
        baseline_role=baseline_role,
        filename=name,
        original_filename=name,
        mime_type="text/plain",
        size_bytes=10,
        storage_key=f"{organization_id}/{owner_id}/{generate_id()}/{name}",
        storage_bucket="erasure-test",
        folder_id=folder_id,
        extraction_status=ExtractionStatus.SKIPPED,
        is_deleted=is_deleted,
        deleted_at=datetime.now(UTC) if is_deleted else None,
    )
    session.add(file)
    await session.flush()
    for number, (uploader_id, size) in enumerate((version_sizes or {}).items(), start=1):
        version = FileVersion(
            file_id=file.id,
            version_number=number,
            size_bytes=size,
            storage_key=f"{file.storage_key}.v{number}",
            storage_bucket="erasure-test",
            uploaded_by=uploader_id,
        )
        session.add(version)
        await session.flush()
        file.current_version_id = version.id
    await session.commit()
    return file


async def _folder(
    session: AsyncSession,
    access: NS,
    owner_id: UUID,
    *,
    access_mode: AccessMode = AccessMode.OWNER_ONLY,
    baseline_role: ContentRole | None = None,
    parent_id: UUID | None = None,
    is_deleted: bool = False,
) -> Folder:
    folder = Folder(
        organization_id=access.org_id,
        owner_id=owner_id,
        name=f"erasure-{generate_id().hex[:10]}",
        access_mode=access_mode,
        baseline_role=baseline_role,
        parent_id=parent_id,
        is_deleted=is_deleted,
        deleted_at=datetime.now(UTC) if is_deleted else None,
    )
    session.add(folder)
    await session.commit()
    return folder


async def _grant(
    session: AsyncSession,
    access: NS,
    content_type: ContentType,
    content_id: UUID,
    subject_id: UUID,
) -> None:
    session.add(
        ContentMember(
            organization_id=access.org_id,
            content_type=content_type,
            content_id=content_id,
            subject_type=SubjectType.USER,
            subject_id=subject_id,
            role=ContentRole.VIEWER,
            added_by_user_id=access.member_id,
        )
    )
    await session.commit()


async def _lock(session: AsyncSession, *user_ids: UUID) -> None:
    """A locked account keeps its membership and can be restored or reactivated."""
    await session.execute(update(User).where(User.id.in_(user_ids)).values(is_active=False))
    await session.commit()


async def _comment(
    session: AsyncSession, access: NS, content_type: ContentType, content_id: UUID, author_id: UUID
) -> None:
    session.add(
        Comment(
            organization_id=access.org_id,
            content_type=content_type,
            content_id=content_id,
            author_id=author_id,
            body="a colleague's remark",
            anchor_type=CommentAnchorType.PAGE,
        )
    )
    await session.commit()


async def _attach(
    session: AsyncSession, access: NS, content_type: ContentType, content_id: UUID
) -> File:
    """The member's attachment copy on that content, in the member's own attachments folder."""
    folder = await stage_personal_attachments_folder(session, access.member_id, access.org_id)
    file = await _file(session, access.org_id, access.member_id, folder_id=folder.id)
    session.add(
        Attachment(
            organization_id=access.org_id,
            file_id=file.id,
            source_file_id=file.id,
            content_type=content_type,
            content_id=content_id,
            attached_by_user_id=access.member_id,
        )
    )
    await session.commit()
    return file


async def _owner(session: AsyncSession, model: type, row_id: UUID) -> UUID | None:
    return (
        await session.execute(select(model.owner_id).where(model.id == row_id))
    ).scalar_one_or_none()


async def _folder_of(session: AsyncSession, file_id: UUID) -> UUID | None:
    return (
        await session.execute(select(File.folder_id).where(File.id == file_id))
    ).scalar_one_or_none()


async def _count(session: AsyncSession, model: type, *conditions) -> int:
    return (
        await session.execute(select(func.count()).select_from(model).where(*conditions))
    ).scalar_one()


async def _usage(session: AsyncSession, access: NS, user_id: UUID) -> tuple[int, int] | None:
    row = (
        await session.execute(
            select(StorageUsage.used_bytes, StorageUsage.file_count).where(
                StorageUsage.organization_id == access.org_id, StorageUsage.user_id == user_id
            )
        )
    ).first()
    return None if row is None else (row.used_bytes, row.file_count)


class TestPrivateFiles:
    async def test_a_private_file_goes_with_every_object_stored_for_it(
        self, session, access, departed
    ) -> None:
        file = await _file(
            session, access.org_id, access.member_id, version_sizes={access.member_id: 10}
        )
        file_id, source_key = file.id, file.storage_key
        thumbnail_key = get_thumbnail_key(access.org_id, file_id)
        playback_key = f"{access.org_id}/renditions/{file_id}/1/{generate_id()}.mp4"
        file.playback_key = playback_key
        file.playback_status = PlaybackStatus.COMPLETED
        tag = Tag(organization_id=access.org_id, name="Erasure", slug=f"erasure-{file_id.hex}")
        session.add_all([
            FileMediaInfo(file_id=file_id, thumbnail_key=thumbnail_key),
            FileRendition(storage_key=playback_key, file_id=file_id, expires_at=datetime.now(UTC)),
            Comment(
                organization_id=access.org_id,
                content_type=ContentType.FILE,
                content_id=file_id,
                author_id=access.member_id,
                body="private remark",
                anchor_type=CommentAnchorType.PAGE,
            ),
            tag,
        ])
        await session.flush()
        session.add(
            TagAssignment(
                tag_id=tag.id,
                content_urn=build_content_urn(ContentType.FILE, file_id),
                content_type=ContentType.FILE.value,
                sources=["manual"],
            )
        )
        await session.commit()
        engine = RecordingSearchEngine()
        await FileSearchOperations(session, recording_indexer(engine))._index_for_search(model=file)
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage, engine)

        assert await _count(session, File, File.id == file_id) == 0
        assert await _count(session, FileVersion, FileVersion.file_id == file_id) == 0
        assert await _count(session, FileMediaInfo, FileMediaInfo.file_id == file_id) == 0
        assert await _count(session, FileRendition, FileRendition.file_id == file_id) == 0
        assert await _count(session, Comment, Comment.content_id == file_id) == 0
        assert await _count(session, TagAssignment, TagAssignment.tag_id == tag.id) == 0
        assert {source_key, f"{source_key}.v1", thumbnail_key, playback_key} <= set(storage.deleted)
        assert engine.indexed(ContentType.FILE, file_id) is None

    async def test_a_file_still_being_processed_leaves_its_thumbnail_to_the_reaper(
        self, session, access, departed
    ) -> None:
        file = await _file(session, access.org_id, access.member_id)
        file.thumbnail_status = ThumbnailStatus.PROCESSING
        await session.commit()
        thumbnail_key = get_thumbnail_key(access.org_id, file.id)

        await _erase(session, _scope(access), RecordingStorage())

        assert await _owner(session, File, file.id) is None
        pending = (
            (await session.execute(select(FileRendition).where(FileRendition.file_id == file.id)))
            .scalars()
            .all()
        )
        assert [fact.storage_key for fact in pending] == [thumbnail_key]
        assert pending[0].expires_at > datetime.now(UTC)

    async def test_a_trashed_file_nobody_else_can_reach_goes(
        self, session, access, departed
    ) -> None:
        file = await _file(
            session,
            access.org_id,
            access.member_id,
            access_mode=AccessMode.EXPLICIT_MEMBERS,
            is_deleted=True,
        )
        # The only person it was shared with has no active membership.
        await _grant(session, access, ContentType.FILE, file.id, access.ghost_id)
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage)

        assert await _owner(session, File, file.id) is None
        assert file.storage_key in storage.deleted
        assert await _count(session, ContentMember, ContentMember.content_id == file.id) == 0

    async def test_a_trashed_file_someone_else_can_reach_stays_in_the_trash(
        self, session, access, departed
    ) -> None:
        file = await _file(
            session,
            access.org_id,
            access.member_id,
            access_mode=AccessMode.EXPLICIT_MEMBERS,
            is_deleted=True,
        )
        folder = await _folder(
            session,
            access,
            access.member_id,
            access_mode=AccessMode.EXPLICIT_MEMBERS,
            is_deleted=True,
        )
        await _grant(session, access, ContentType.FILE, file.id, access.peer_id)
        await _grant(session, access, ContentType.FOLDER, folder.id, access.peer_id)
        await _comment(session, access, ContentType.FILE, file.id, access.peer_id)
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage)

        kept = (
            await session.execute(select(File.owner_id, File.is_deleted).where(File.id == file.id))
        ).one()
        assert tuple(kept) == (access.member_id, True)
        kept_folder = (
            await session.execute(
                select(Folder.owner_id, Folder.is_deleted).where(Folder.id == folder.id)
            )
        ).one()
        assert tuple(kept_folder) == (access.member_id, True)
        assert await _count(session, ContentMember, ContentMember.content_id == file.id) == 1
        assert await _count(session, Comment, Comment.content_id == file.id) == 1
        assert storage.deleted == []

    async def test_a_second_run_changes_nothing(self, session, access, departed) -> None:
        private = await _file(session, access.org_id, access.member_id)
        shared = await _file(
            session, access.org_id, access.member_id, access_mode=AccessMode.EXPLICIT_MEMBERS
        )
        await _grant(session, access, ContentType.FILE, shared.id, access.peer_id)
        storage = RecordingStorage()
        await _erase(session, _scope(access), storage)
        deleted = list(storage.deleted)

        await _erase(session, _scope(access), storage)

        assert storage.deleted == deleted
        assert await _owner(session, File, private.id) is None
        assert await _owner(session, File, shared.id) == access.peer_id


class TestSharedFiles:
    async def test_a_shared_file_passes_to_someone_who_already_had_access(
        self, session, access, departed
    ) -> None:
        granted = await _file(
            session, access.org_id, access.member_id, access_mode=AccessMode.EXPLICIT_MEMBERS
        )
        await _grant(session, access, ContentType.FILE, granted.id, access.peer_id)
        org_wide = await _file(
            session,
            access.org_id,
            access.member_id,
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.VIEWER,
        )
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage)

        assert await _owner(session, File, granted.id) == access.peer_id
        assert await _owner(session, File, org_wide.id) == access.owner_id
        assert storage.deleted == []

    async def test_nobody_without_access_receives_anything(self, session, access, departed) -> None:
        private = await _file(session, access.org_id, access.member_id)
        lapsed = await _file(
            session, access.org_id, access.member_id, access_mode=AccessMode.EXPLICIT_MEMBERS
        )
        # The only person it was shared with has no active membership.
        await _grant(session, access, ContentType.FILE, lapsed.id, access.ghost_id)
        others = await _file(session, access.org_id, access.admin_id)
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage)

        assert await _owner(session, File, private.id) is None
        assert await _owner(session, File, lapsed.id) is None
        assert await _owner(session, File, others.id) == access.admin_id
        assert {private.storage_key, lapsed.storage_key} <= set(storage.deleted)
        assert others.storage_key not in storage.deleted
        assert await _count(session, File, File.organization_id == access.org_id) == 1


class TestFilesOthersStillReach:
    async def test_a_file_shared_only_with_a_locked_colleague_stays_without_a_new_owner(
        self, session, access, departed
    ) -> None:
        await _lock(session, access.peer_id)
        shared = await _file(
            session,
            access.org_id,
            access.member_id,
            access_mode=AccessMode.EXPLICIT_MEMBERS,
            version_sizes={access.member_id: 10},
        )
        await _grant(session, access, ContentType.FILE, shared.id, access.peer_id)
        await _comment(session, access, ContentType.FILE, shared.id, access.peer_id)
        attached = await _attach(session, access, ContentType.FILE, shared.id)
        private = await _file(session, access.org_id, access.member_id)
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage)
        await _erase(session, _scope(access), storage)

        assert await _owner(session, File, shared.id) == access.member_id
        assert await _count(session, File, File.owner_id == access.peer_id) == 0
        assert await _count(session, FileVersion, FileVersion.file_id == shared.id) == 1
        assert await _count(session, ContentMember, ContentMember.content_id == shared.id) == 1
        assert await _count(session, Comment, Comment.content_id == shared.id) == 1
        assert await _owner(session, File, attached.id) == access.member_id
        assert await _count(session, Attachment, Attachment.file_id == attached.id) == 1
        assert await _owner(session, File, private.id) is None
        assert storage.deleted == [private.storage_key]
        # The bytes are still stored under the erased account, so its counter stays.
        assert await _usage(session, access, access.member_id) == (20, 2)

    async def test_a_file_lent_for_a_while_stays_with_its_old_owner(
        self, session, access, departed
    ) -> None:
        lent = await _file(
            session, access.org_id, access.member_id, access_mode=AccessMode.EXPLICIT_MEMBERS
        )
        session.add(
            ContentMember(
                organization_id=access.org_id,
                content_type=ContentType.FILE,
                content_id=lent.id,
                subject_type=SubjectType.USER,
                subject_id=access.peer_id,
                role=ContentRole.ADMIN,
                expires_at=datetime.now(UTC) + timedelta(days=1),
                added_by_user_id=access.member_id,
            )
        )
        await session.commit()
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage)

        assert await _owner(session, File, lent.id) == access.member_id
        assert storage.deleted == []

    async def test_an_open_file_stays_when_the_organization_owner_is_locked(
        self, session, access, departed
    ) -> None:
        await _lock(session, access.owner_id)
        org_wide = await _file(
            session,
            access.org_id,
            access.member_id,
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.VIEWER,
        )
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage)

        assert await _owner(session, File, org_wide.id) == access.member_id
        assert storage.deleted == []

    async def test_an_attachment_on_a_note_that_stays_unowned_stays_with_it(
        self, session, access, departed
    ) -> None:
        await _lock(session, access.peer_id)
        attached = await _attach(session, access, ContentType.NOTE, access.shared_note_id)
        storage = RecordingStorage()
        services = ErasureServices(search_indexer=recording_indexer(), storage=storage)

        await erase_notes_content(session, _scope(access), services)
        await erase_files_content(session, _scope(access), services)

        assert await _owner(session, Note, access.shared_note_id) == access.member_id
        assert await _owner(session, File, attached.id) == access.member_id
        assert await _count(session, Attachment, Attachment.file_id == attached.id) == 1
        assert attached.storage_key not in storage.deleted


class TestFolders:
    async def test_a_private_folder_goes_and_what_others_keep_in_it_moves_up(
        self, session, access, departed
    ) -> None:
        outer = await _folder(
            session,
            access,
            access.admin_id,
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.EDITOR,
        )
        private = await _folder(session, access, access.member_id, parent_id=outer.id)
        nested = await _folder(session, access, access.member_id, parent_id=private.id)
        peers = await _file(session, access.org_id, access.peer_id, folder_id=nested.id)
        shared = await _file(
            session,
            access.org_id,
            access.member_id,
            access_mode=AccessMode.EXPLICIT_MEMBERS,
            folder_id=private.id,
        )
        await _grant(session, access, ContentType.FILE, shared.id, access.peer_id)
        doomed = await _file(session, access.org_id, access.member_id, folder_id=private.id)
        peers_folder = await _folder(session, access, access.peer_id, parent_id=private.id)
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage)

        assert await _owner(session, Folder, private.id) is None
        assert await _owner(session, Folder, nested.id) is None
        assert await _owner(session, Folder, outer.id) == access.admin_id
        assert await _owner(session, File, doomed.id) is None
        assert await _owner(session, File, peers.id) == access.peer_id
        assert await _owner(session, File, shared.id) == access.peer_id
        assert await _folder_of(session, peers.id) == outer.id
        assert await _folder_of(session, shared.id) == outer.id
        moved_parent = (
            await session.execute(select(Folder.parent_id).where(Folder.id == peers_folder.id))
        ).scalar_one()
        assert moved_parent == outer.id
        assert storage.deleted.count(doomed.storage_key) == 1
        assert peers.storage_key not in storage.deleted

    async def test_a_shared_folder_passes_to_a_successor_with_its_contents(
        self, session, access, departed
    ) -> None:
        folder = await _folder(
            session,
            access,
            access.member_id,
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.VIEWER,
        )
        peers = await _file(session, access.org_id, access.peer_id, folder_id=folder.id)

        await _erase(session, _scope(access), RecordingStorage())

        assert await _owner(session, Folder, folder.id) == access.owner_id
        assert await _folder_of(session, peers.id) == folder.id

    async def test_a_folder_a_locked_colleague_can_reach_stays_with_what_is_kept_in_it(
        self, session, access, departed
    ) -> None:
        await _lock(session, access.peer_id)
        folder = await _folder(
            session, access, access.member_id, access_mode=AccessMode.EXPLICIT_MEMBERS
        )
        await _grant(session, access, ContentType.FOLDER, folder.id, access.peer_id)
        await _comment(session, access, ContentType.FOLDER, folder.id, access.peer_id)
        peers = await _file(session, access.org_id, access.peer_id, folder_id=folder.id)
        shared = await _file(
            session,
            access.org_id,
            access.member_id,
            access_mode=AccessMode.EXPLICIT_MEMBERS,
            folder_id=folder.id,
        )
        await _grant(session, access, ContentType.FILE, shared.id, access.peer_id)
        private = await _file(session, access.org_id, access.member_id, folder_id=folder.id)
        inner = await _folder(session, access, access.member_id, parent_id=folder.id)
        nested = await _file(session, access.org_id, access.peer_id, folder_id=inner.id)
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage)

        assert await _owner(session, Folder, folder.id) == access.member_id
        assert await _count(session, ContentMember, ContentMember.content_id == folder.id) == 1
        assert await _count(session, Comment, Comment.content_id == folder.id) == 1
        assert await _owner(session, File, shared.id) == access.member_id
        assert await _folder_of(session, shared.id) == folder.id
        assert await _folder_of(session, peers.id) == folder.id
        # Files do not inherit the folder's sharing, so what nobody else reaches still goes.
        assert await _owner(session, File, private.id) is None
        assert await _owner(session, Folder, inner.id) is None
        assert await _folder_of(session, nested.id) == folder.id
        assert storage.deleted == [private.storage_key]

    async def test_a_shared_system_folder_never_changes_hands(
        self, session, access, departed
    ) -> None:
        members = await stage_personal_attachments_folder(session, access.member_id, access.org_id)
        peers = await stage_personal_attachments_folder(session, access.peer_id, access.org_id)
        members.access_mode = AccessMode.EXPLICIT_MEMBERS
        await session.commit()
        members_id, peers_id = members.id, peers.id
        session.add(
            ContentMember(
                organization_id=access.org_id,
                content_type=ContentType.FOLDER,
                content_id=members_id,
                subject_type=SubjectType.USER,
                subject_id=access.peer_id,
                role=ContentRole.EDITOR,
                added_by_user_id=access.member_id,
            )
        )
        await session.commit()
        shared = await _file(
            session,
            access.org_id,
            access.member_id,
            access_mode=AccessMode.EXPLICIT_MEMBERS,
            folder_id=members_id,
        )
        await _grant(session, access, ContentType.FILE, shared.id, access.peer_id)
        private = await _file(session, access.org_id, access.member_id, folder_id=members_id)
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage)
        await _erase(session, _scope(access), storage)

        # The peer already owns a folder of that name, so this one stays where it is.
        assert await _owner(session, Folder, members_id) == access.member_id
        assert await _owner(session, Folder, peers_id) == access.peer_id
        assert await _count(session, ContentMember, ContentMember.content_id == members_id) == 1
        assert await _owner(session, File, shared.id) == access.peer_id
        assert await _folder_of(session, shared.id) == members_id
        assert await _owner(session, File, private.id) is None

    async def test_a_system_folder_nobody_else_can_reach_goes(
        self, session, access, departed
    ) -> None:
        members = await stage_personal_attachments_folder(session, access.member_id, access.org_id)
        await session.commit()
        members_id = members.id
        peers = await _file(session, access.org_id, access.peer_id, folder_id=members_id)

        await _erase(session, _scope(access), RecordingStorage())

        assert await _owner(session, Folder, members_id) is None
        assert await _owner(session, File, peers.id) == access.peer_id
        assert await _folder_of(session, peers.id) is None


class TestAttachments:
    async def test_an_attachment_follows_the_content_it_hangs_on(
        self, session, access, departed
    ) -> None:
        file = await _attach(session, access, ContentType.NOTE, access.admin_note_id)
        members_folder_id = file.folder_id
        engine = RecordingSearchEngine()
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage, engine)

        assert await _owner(session, File, file.id) == access.admin_id
        admins_folder = (
            await session.execute(
                select(Folder).where(Folder.id == await _folder_of(session, file.id))
            )
        ).scalar_one()
        assert admins_folder.owner_id == access.admin_id
        assert (admins_folder.name, admins_folder.is_system) == (ATTACHMENTS_FOLDER_NAME, True)
        assert await _owner(session, Folder, members_folder_id) is None
        assert await _count(session, Attachment, Attachment.file_id == file.id) == 1
        indexed = engine.indexed(ContentType.FILE, file.id)
        assert indexed is not None
        assert str(indexed["owner_id"]) == str(access.admin_id)
        assert storage.deleted == []
        transfer = (
            await session.execute(
                select(AuditEvent).where(
                    AuditEvent.organization_id == access.org_id,
                    AuditEvent.resource_id == file.id,
                    AuditEvent.action == Action.PERMISSIONS_OWNERSHIP_TRANSFERRED,
                )
            )
        ).scalar_one()
        assert transfer.actor_user_id == access.member_id
        assert transfer.details["previous_owner_id"] == str(access.member_id)
        assert transfer.details["new_owner_id"] == str(access.admin_id)

    async def test_an_attachment_on_a_shared_file_follows_the_file_to_its_new_owner(
        self, session, access, departed
    ) -> None:
        """The file is itself the parent, and it only changes hands while files are settled."""
        parent = await _file(
            session, access.org_id, access.member_id, access_mode=AccessMode.EXPLICIT_MEMBERS
        )
        await _grant(session, access, ContentType.FILE, parent.id, access.peer_id)
        copy = await _attach(session, access, ContentType.FILE, parent.id)
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage)

        assert await _owner(session, File, parent.id) == access.peer_id
        assert await _owner(session, File, copy.id) == access.peer_id
        assert await _count(session, Attachment, Attachment.file_id == copy.id) == 1
        assert storage.deleted == []

    async def test_an_attachment_on_a_task_follows_the_project_owner(
        self, session, access, departed
    ) -> None:
        project = Project(
            organization_id=access.org_id,
            owner_id=access.admin_id,
            name="Erasure",
            slug=f"erasure-{generate_id().hex[:10]}",
            access_mode=AccessMode.OPEN_TO_ORG,
            task_counter=1,
        )
        session.add(project)
        await session.flush()
        # The member wrote the task; the project it lives in is the admin's.
        task = Task(
            organization_id=access.org_id,
            project_id=project.id,
            owner_id=access.member_id,
            title="Erasure",
            number=1,
        )
        session.add(task)
        await session.commit()
        file = await _attach(session, access, ContentType.TASK, task.id)

        await _erase(session, _scope(access), RecordingStorage())

        assert await _owner(session, File, file.id) == access.admin_id
        assert await _count(session, Attachment, Attachment.file_id == file.id) == 1

    async def test_an_attachment_whose_content_is_gone_is_destroyed(
        self, session, access, departed
    ) -> None:
        file = await _attach(session, access, ContentType.NOTE, generate_id())
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage)

        assert await _owner(session, File, file.id) is None
        assert await _count(session, Attachment, Attachment.file_id == file.id) == 0
        assert file.storage_key in storage.deleted

    @pytest.mark.parametrize("files_first", [True, False], ids=["files-first", "notes-first"])
    async def test_attachments_settle_whichever_eraser_runs_first(
        self, session, access, departed, files_first: bool
    ) -> None:
        kept = await _attach(session, access, ContentType.NOTE, access.shared_note_id)
        doomed = await _attach(session, access, ContentType.NOTE, access.private_note_id)
        storage = RecordingStorage()
        services = ErasureServices(search_indexer=recording_indexer(), storage=storage)
        erasers = [erase_files_content, erase_notes_content]

        for eraser in erasers if files_first else reversed(erasers):
            await eraser(session, _scope(access), services)

        assert await _owner(session, Note, access.shared_note_id) == access.peer_id
        assert await _owner(session, Note, access.private_note_id) is None
        assert await _owner(session, File, kept.id) == access.peer_id
        peers_folder_owner = (
            await session.execute(
                select(Folder.owner_id).where(Folder.id == await _folder_of(session, kept.id))
            )
        ).scalar_one()
        assert peers_folder_owner == access.peer_id
        assert await _owner(session, File, doomed.id) is None
        assert doomed.storage_key in storage.deleted
        assert kept.storage_key not in storage.deleted
        assert await _count(session, File, File.owner_id == access.member_id) == 0
        assert await _count(session, Folder, Folder.owner_id == access.member_id) == 0


class TestUploads:
    async def test_unfinished_uploads_are_aborted_and_every_upload_row_goes(
        self, session, access, departed
    ) -> None:
        def upload(user_id: UUID, status: UploadStatus) -> MultipartUpload:
            return MultipartUpload(
                organization_id=access.org_id,
                user_id=user_id,
                s3_upload_id=_UPLOAD_ID,
                storage_key=f"{access.org_id}/{user_id}/{generate_id()}/upload.bin",
                storage_bucket="erasure-test",
                filename="upload.bin",
                mime_type="application/octet-stream",
                total_size=10,
                total_chunks=1,
                chunk_size=10,
                status=status,
                expires_at=datetime.now(UTC) + timedelta(days=1),
            )

        active = upload(access.member_id, UploadStatus.ACTIVE)
        finished = upload(access.member_id, UploadStatus.COMPLETED)
        peers = upload(access.peer_id, UploadStatus.ACTIVE)
        session.add_all([active, finished, peers])
        await session.flush()
        session.add(MultipartPart(upload_id=active.id, part_number=1, etag="etag", size=10))
        await session.commit()
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage)

        assert storage.aborted == [(active.storage_key, _UPLOAD_ID)]
        remaining = (
            (
                await session.execute(
                    select(MultipartUpload.id).where(
                        MultipartUpload.organization_id == access.org_id
                    )
                )
            )
            .scalars()
            .all()
        )
        assert remaining == [peers.id]
        assert await _count(session, MultipartPart, MultipartPart.upload_id == active.id) == 0


class TestUsage:
    async def test_whoever_keeps_the_bytes_accounts_for_them(
        self, session, access, departed
    ) -> None:
        handed = await _file(
            session,
            access.org_id,
            access.member_id,
            access_mode=AccessMode.EXPLICIT_MEMBERS,
            version_sizes={access.member_id: 40},
        )
        await _grant(session, access, ContentType.FILE, handed.id, access.peer_id)
        await _file(session, access.org_id, access.member_id, version_sizes={access.member_id: 100})
        await _file(
            session,
            access.org_id,
            access.admin_id,
            version_sizes={access.admin_id: 5, access.member_id: 7},
        )
        await stage_usage_recount(session, access.org_id)
        await session.commit()
        assert await _usage(session, access, access.member_id) == (147, 2)

        await _erase(session, _scope(access), RecordingStorage())

        assert await _usage(session, access, access.member_id) is None
        assert await _usage(session, access, access.peer_id) == (40, 1)
        assert await _usage(session, access, access.admin_id) == (12, 1)

    async def test_a_later_recount_keeps_the_erased_account_without_a_counter(
        self, session, access, departed
    ) -> None:
        await _file(
            session,
            access.org_id,
            access.admin_id,
            version_sizes={access.admin_id: 5, access.member_id: 7},
        )
        await _erase(session, _scope(access), RecordingStorage())
        await session.execute(
            update(User).where(User.id == access.member_id).values(erased_at=datetime.now(UTC))
        )
        session.add(StorageUsage(organization_id=access.org_id, user_id=access.member_id))
        await session.commit()

        await stage_usage_recount(session, access.org_id)
        await session.commit()

        assert await _usage(session, access, access.member_id) is None
        assert await _usage(session, access, access.admin_id) == (12, 1)


class TestOrganizationThatEnds:
    async def test_everything_the_person_owned_goes(self, session, access, departed) -> None:
        folder = Folder(
            organization_id=access.other_org_id,
            owner_id=access.outsider_id,
            name="Shared with nobody left",
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.EDITOR,
        )
        session.add(folder)
        await session.commit()
        org_wide = await _file(
            session,
            access.other_org_id,
            access.outsider_id,
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.VIEWER,
            folder_id=folder.id,
        )
        private = await _file(session, access.other_org_id, access.outsider_id)
        elsewhere = await _file(session, access.org_id, access.admin_id)
        storage = RecordingStorage()

        await _erase(session, _scope(access, user_id=access.outsider_id, continues=False), storage)

        assert await _count(session, File, File.organization_id == access.other_org_id) == 0
        assert await _count(session, Folder, Folder.organization_id == access.other_org_id) == 0
        assert {org_wide.storage_key, private.storage_key} <= set(storage.deleted)
        assert await _owner(session, File, elsewhere.id) == access.admin_id
        assert (
            await _count(session, StorageUsage, StorageUsage.organization_id == access.other_org_id)
            == 0
        )

    async def test_what_others_could_reach_goes_too(self, session, access, departed) -> None:
        folder = await _folder(
            session, access, access.member_id, access_mode=AccessMode.EXPLICIT_MEMBERS
        )
        shared = await _file(
            session,
            access.org_id,
            access.member_id,
            access_mode=AccessMode.EXPLICIT_MEMBERS,
            folder_id=folder.id,
        )
        await _grant(session, access, ContentType.FOLDER, folder.id, access.peer_id)
        await _grant(session, access, ContentType.FILE, shared.id, access.peer_id)
        await _comment(session, access, ContentType.FILE, shared.id, access.peer_id)
        storage = RecordingStorage()
        ending = ErasureScope(
            user_id=access.member_id,
            organization_id=access.org_id,
            organization_continues=False,
            delete_authored_content=False,
        )

        await _erase(session, ending, storage)

        assert await _owner(session, File, shared.id) is None
        assert await _owner(session, Folder, folder.id) is None
        assert await _count(session, Comment, Comment.content_id == shared.id) == 0
        assert shared.storage_key in storage.deleted
