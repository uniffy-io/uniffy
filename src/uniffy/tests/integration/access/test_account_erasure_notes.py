"""What account erasure does to notes, canvases and the note hierarchy, on real rows."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.bookmarks.bookmark import Bookmark
from uniffy.core.models.comments.comment import Comment, CommentAnchorType
from uniffy.core.models.files.attachment import Attachment
from uniffy.core.models.files.file import ExtractionStatus, File, ThumbnailStatus
from uniffy.core.models.files.folder import Folder
from uniffy.core.models.files.media_info import FileMediaInfo
from uniffy.core.models.files.reconciliation import InlineAttachmentReconciliation
from uniffy.core.models.files.rendition import FileRendition
from uniffy.core.models.login.group_member import GroupMember
from uniffy.core.models.login.user import User
from uniffy.core.models.notes.note import Note
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.realtime.yjs_snapshot import RealtimeYjsSnapshot
from uniffy.core.models.search import SearchRemovalQueue
from uniffy.core.models.tags.tag import Tag, TagAssignment
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import (
    AccessMode,
    ContentRole,
    ContentType,
    NodeType,
    SubjectType,
    generate_id,
)
from uniffy.core.users.erasure import ErasureScope, ErasureServices
from uniffy.domains.files.attachments.folders import stage_personal_attachments_folder
from uniffy.domains.files.thumbnails import get_thumbnail_key
from uniffy.domains.notes.erasure import erase_notes_content
from uniffy.domains.notes.projection import NoteProjectionOperations
from uniffy.domains.permissions.succession import OwnershipSuccession
from uniffy.tests.integration.access.recording_search import (
    RecordingSearchEngine,
    recording_indexer,
)
from uniffy.tests.integration.access.recording_storage import RecordingStorage

pytestmark = pytest.mark.asyncio(loop_scope="session")


@pytest_asyncio.fixture(loop_scope="session")
async def departed(session, access) -> AsyncIterator[None]:
    """The accounts are inactive, as they are while erasers run; attachment files the shared
    teardown does not know go before it.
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
        await session.execute(
            delete(Attachment).where(Attachment.organization_id.in_(access.org_ids))
        )
        for org_id in access.org_ids:
            await session.execute(
                delete(FileRendition).where(FileRendition.storage_key.like(f"{org_id}/%"))
            )
        # The dev worker drains this queue too; whichever comes first removes the rows.
        await session.execute(
            delete(SearchRemovalQueue).where(SearchRemovalQueue.organization_id.in_(access.org_ids))
        )
        await session.execute(delete(File).where(File.organization_id.in_(access.org_ids)))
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
    storage: RecordingStorage | None = None,
    engine: RecordingSearchEngine | None = None,
) -> None:
    services = ErasureServices(
        search_indexer=recording_indexer(engine), storage=storage or RecordingStorage()
    )
    await erase_notes_content(session, scope, services)


async def _note(
    session: AsyncSession,
    organization_id: UUID,
    owner_id: UUID,
    *,
    access_mode: AccessMode = AccessMode.OWNER_ONLY,
    baseline_role: ContentRole | None = None,
    node_type: NodeType = NodeType.NOTE,
    parent_id: UUID | None = None,
    is_deleted: bool = False,
) -> Note:
    suffix = generate_id().hex[:10]
    note = Note(
        organization_id=organization_id,
        owner_id=owner_id,
        title=f"Erasure {suffix}",
        slug=f"erasure-{suffix}",
        content="written before the account went",
        access_mode=access_mode,
        baseline_role=baseline_role,
        node_type=node_type,
        parent_id=parent_id,
        is_deleted=is_deleted,
        deleted_at=datetime.now(UTC) if is_deleted else None,
    )
    session.add(note)
    await session.commit()
    return note


async def _grant(
    session: AsyncSession,
    access: NS,
    note_id: UUID,
    subject_id: UUID,
    *,
    role: ContentRole = ContentRole.VIEWER,
    expires_at: datetime | None = None,
    subject_type: SubjectType = SubjectType.USER,
) -> None:
    session.add(
        ContentMember(
            organization_id=access.org_id,
            content_type=ContentType.NOTE,
            content_id=note_id,
            subject_type=subject_type,
            subject_id=subject_id,
            role=role,
            expires_at=expires_at,
            added_by_user_id=access.member_id,
        )
    )
    await session.commit()


async def _attach(session: AsyncSession, access: NS, note_id: UUID) -> File:
    """The member's attachment copy on that note, in the member's own attachments folder."""
    folder = await stage_personal_attachments_folder(session, access.member_id, access.org_id)
    name = f"erasure-{generate_id().hex[:10]}.png"
    file = File(
        organization_id=access.org_id,
        owner_id=access.member_id,
        access_mode=AccessMode.OWNER_ONLY,
        filename=name,
        original_filename=name,
        mime_type="image/png",
        size_bytes=10,
        storage_key=f"{access.org_id}/{access.member_id}/{generate_id()}/{name}",
        storage_bucket="erasure-test",
        folder_id=folder.id,
        extraction_status=ExtractionStatus.COMPLETED,
        thumbnail_status=ThumbnailStatus.COMPLETED,
    )
    session.add(file)
    await session.flush()
    session.add_all([
        FileMediaInfo(file_id=file.id, thumbnail_key=get_thumbnail_key(access.org_id, file.id)),
        Attachment(
            organization_id=access.org_id,
            file_id=file.id,
            source_file_id=file.id,
            content_type=ContentType.NOTE,
            content_id=note_id,
            attached_by_user_id=access.member_id,
        ),
    ])
    await session.commit()
    return file


async def _lock(session: AsyncSession, *user_ids: UUID) -> None:
    """A locked account keeps its membership and can be restored or reactivated."""
    await session.execute(update(User).where(User.id.in_(user_ids)).values(is_active=False))
    await session.commit()


async def _comment(session: AsyncSession, access: NS, note_id: UUID, author_id: UUID) -> None:
    session.add(
        Comment(
            organization_id=access.org_id,
            content_type=ContentType.NOTE,
            content_id=note_id,
            author_id=author_id,
            body="a colleague's remark",
            anchor_type=CommentAnchorType.PAGE,
        )
    )
    await session.commit()


async def _owner(session: AsyncSession, model: type, row_id: UUID) -> UUID | None:
    return (
        await session.execute(select(model.owner_id).where(model.id == row_id))
    ).scalar_one_or_none()


async def _parent(session: AsyncSession, note_id: UUID) -> UUID | None:
    return (
        await session.execute(select(Note.parent_id).where(Note.id == note_id))
    ).scalar_one_or_none()


async def _count(session: AsyncSession, model: type, *conditions) -> int:
    return (
        await session.execute(select(func.count()).select_from(model).where(*conditions))
    ).scalar_one()


def _is_indexed(engine: RecordingSearchEngine, urn: str) -> bool:
    """Sharing patches for other notes leave partial documents, so match on the URN alone."""
    return any(document.get("urn") == urn for document in engine.documents.values())


async def _owned_note_ids(session: AsyncSession, access: NS, owner_id: UUID) -> set[UUID]:
    return set(
        (
            await session.execute(
                select(Note.id).where(
                    Note.organization_id == access.org_id, Note.owner_id == owner_id
                )
            )
        )
        .scalars()
        .all()
    )


class TestPrivateNotes:
    async def test_a_private_note_goes_with_everything_kept_outside_its_row(
        self, session, access, departed
    ) -> None:
        note_id = access.private_note_id
        urn = build_content_urn(ContentType.NOTE, note_id)
        attached = await _attach(session, access, note_id)
        tag = Tag(organization_id=access.org_id, name="Erasure", slug=f"erasure-{note_id.hex}")
        session.add_all([
            RealtimeYjsSnapshot(
                content_type=ContentType.NOTE,
                content_id=note_id,
                organization_id=access.org_id,
                state_vector=b"",
                updates=b"",
            ),
            Comment(
                organization_id=access.org_id,
                content_type=ContentType.NOTE,
                content_id=note_id,
                author_id=access.member_id,
                body="private remark",
                anchor_type=CommentAnchorType.PAGE,
            ),
            Bookmark(
                user_id=access.peer_id,
                organization_id=access.org_id,
                urn=urn,
                content_type=ContentType.NOTE,
            ),
            InlineAttachmentReconciliation(
                content_type=ContentType.NOTE.value,
                content_id=note_id,
                organization_id=access.org_id,
            ),
            tag,
        ])
        await session.flush()
        session.add(
            TagAssignment(
                tag_id=tag.id,
                content_urn=urn,
                content_type=ContentType.NOTE.value,
                sources=["manual"],
            )
        )
        await session.commit()
        engine = RecordingSearchEngine()
        note = (await session.execute(select(Note).where(Note.id == note_id))).scalar_one()
        await NoteProjectionOperations(session, recording_indexer(engine))._index_for_search(note)
        assert _is_indexed(engine, urn)
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage, engine)

        assert await _owner(session, Note, note_id) is None
        assert (
            await _count(session, RealtimeYjsSnapshot, RealtimeYjsSnapshot.content_id == note_id)
            == 0
        )
        assert await _count(session, Attachment, Attachment.content_id == note_id) == 0
        assert await _owner(session, File, attached.id) is None
        assert await _count(session, Comment, Comment.content_id == note_id) == 0
        assert await _count(session, Bookmark, Bookmark.urn == urn) == 0
        assert await _count(session, TagAssignment, TagAssignment.content_urn == urn) == 0
        assert (
            await _count(
                session,
                InlineAttachmentReconciliation,
                InlineAttachmentReconciliation.content_id == note_id,
            )
            == 0
        )
        assert {
            attached.storage_key,
            get_thumbnail_key(access.org_id, attached.id),
        } <= set(storage.deleted)
        assert not _is_indexed(engine, urn)

    async def test_a_private_canvas_goes_like_any_note(self, session, access, departed) -> None:
        canvas = await _note(session, access.org_id, access.member_id, node_type=NodeType.CANVAS)
        await session.execute(
            update(Note).where(Note.id == canvas.id).values(canvas_content={"nodes": []})
        )
        await session.commit()

        await _erase(session, _scope(access))

        assert await _owner(session, Note, canvas.id) is None

    async def test_a_trashed_note_nobody_else_can_reach_goes(
        self, session, access, departed
    ) -> None:
        trashed = await _note(
            session,
            access.org_id,
            access.member_id,
            access_mode=AccessMode.EXPLICIT_MEMBERS,
            is_deleted=True,
        )
        # The only person it was shared with has no active membership.
        await _grant(session, access, trashed.id, access.ghost_id)

        await _erase(session, _scope(access))

        assert await _owner(session, Note, trashed.id) is None
        assert await _count(session, ContentMember, ContentMember.content_id == trashed.id) == 0

    async def test_a_trashed_note_someone_else_can_reach_stays_in_the_trash(
        self, session, access, departed
    ) -> None:
        trashed = await _note(
            session,
            access.org_id,
            access.member_id,
            access_mode=AccessMode.EXPLICIT_MEMBERS,
            is_deleted=True,
        )
        await _grant(session, access, trashed.id, access.peer_id, role=ContentRole.EDITOR)
        await _comment(session, access, trashed.id, access.peer_id)
        attached = await _attach(session, access, trashed.id)
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage)

        kept = (
            await session.execute(
                select(Note.owner_id, Note.is_deleted).where(Note.id == trashed.id)
            )
        ).one()
        assert tuple(kept) == (access.member_id, True)
        assert await _count(session, ContentMember, ContentMember.content_id == trashed.id) == 1
        assert await _count(session, Comment, Comment.content_id == trashed.id) == 1
        assert await _count(session, Attachment, Attachment.file_id == attached.id) == 1
        assert storage.deleted == []

    async def test_a_second_run_changes_nothing(self, session, access, departed) -> None:
        attached = await _attach(session, access, access.private_note_id)
        storage = RecordingStorage()
        await _erase(session, _scope(access), storage)
        deleted = list(storage.deleted)
        owners = {
            owner_id: await _owned_note_ids(session, access, owner_id)
            for owner_id in access.user_ids
        }

        await _erase(session, _scope(access), storage)

        assert storage.deleted == deleted
        assert attached.storage_key in deleted
        assert owners == {
            owner_id: await _owned_note_ids(session, access, owner_id)
            for owner_id in access.user_ids
        }
        assert owners[access.member_id] == set()


class TestSharedNotes:
    async def test_shared_notes_pass_to_someone_who_already_had_access(
        self, session, access, departed
    ) -> None:
        await _erase(session, _scope(access))

        assert await _owner(session, Note, access.shared_note_id) == access.peer_id
        assert await _owner(session, Note, access.group_note_id) == access.peer_id
        assert await _owner(session, Note, access.org_note_id) == access.owner_id
        # The peer is blocked on this one, so the organization's owner takes it.
        assert await _owner(session, Note, access.blocked_note_id) == access.owner_id

    async def test_search_names_the_new_owner_of_a_note_that_passed_on(
        self, session, access, departed
    ) -> None:
        engine = RecordingSearchEngine()
        note = (
            await session.execute(select(Note).where(Note.id == access.shared_note_id))
        ).scalar_one()
        await NoteProjectionOperations(session, recording_indexer(engine))._index_for_search(note)
        urn = build_content_urn(ContentType.NOTE, access.shared_note_id)

        await _erase(session, _scope(access), engine=engine)

        (document,) = [doc for doc in engine.documents.values() if doc.get("urn") == urn]
        assert document["owner_id"] == str(access.peer_id)

    async def test_a_grant_with_an_end_date_never_becomes_ownership(
        self, session, access, departed
    ) -> None:
        lent = await _note(
            session, access.org_id, access.member_id, access_mode=AccessMode.EXPLICIT_MEMBERS
        )
        await _grant(
            session,
            access,
            lent.id,
            access.peer_id,
            role=ContentRole.ADMIN,
            expires_at=datetime.now(UTC) + timedelta(days=1),
        )

        await _erase(session, _scope(access))

        # The grant still lets the peer in, so the note stays, with nobody as its new owner.
        assert await _owner(session, Note, lent.id) == access.member_id
        assert await _owned_note_ids(session, access, access.peer_id) == {
            access.shared_note_id,
            access.group_note_id,
        }
        assert await _count(session, ContentMember, ContentMember.content_id == lent.id) == 1

    async def test_someone_who_could_edit_comes_before_someone_who_could_only_read(
        self, session, access, departed
    ) -> None:
        note = await _note(
            session, access.org_id, access.member_id, access_mode=AccessMode.EXPLICIT_MEMBERS
        )
        await _grant(session, access, note.id, access.admin_id)
        await _grant(session, access, note.id, access.peer_id, role=ContentRole.EDITOR)

        await _erase(session, _scope(access))

        assert await _owner(session, Note, note.id) == access.peer_id

    async def test_the_organization_owner_takes_an_open_note_before_a_reader_does(
        self, session, access, departed
    ) -> None:
        note = await _note(
            session,
            access.org_id,
            access.member_id,
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.VIEWER,
        )
        await _grant(session, access, note.id, access.peer_id)

        await _erase(session, _scope(access))

        assert await _owner(session, Note, note.id) == access.owner_id

    async def test_nobody_without_access_receives_anything(self, session, access, departed) -> None:
        lapsed = await _note(
            session, access.org_id, access.member_id, access_mode=AccessMode.EXPLICIT_MEMBERS
        )
        # The only person it was shared with has no active membership.
        await _grant(session, access, lapsed.id, access.ghost_id)

        await _erase(session, _scope(access))

        assert await _owner(session, Note, access.private_note_id) is None
        assert await _owner(session, Note, lapsed.id) is None
        assert await _owned_note_ids(session, access, access.admin_id) == {access.admin_note_id}
        assert await _owned_note_ids(session, access, access.ghost_id) == set()
        assert await _owned_note_ids(session, access, access.owner_id) == {
            access.org_note_id,
            access.blocked_note_id,
        }
        assert await _owned_note_ids(session, access, access.peer_id) == {
            access.shared_note_id,
            access.group_note_id,
        }

    async def test_an_attachment_on_a_note_that_stays_follows_its_new_owner(
        self, session, access, departed
    ) -> None:
        attached = await _attach(session, access, access.shared_note_id)
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage)

        assert await _owner(session, File, attached.id) == access.peer_id
        folder_owner = (
            await session.execute(
                select(Folder.owner_id)
                .join(File, File.folder_id == Folder.id)
                .where(File.id == attached.id)
            )
        ).scalar_one()
        assert folder_owner == access.peer_id
        assert await _count(session, Attachment, Attachment.file_id == attached.id) == 1
        assert storage.deleted == []


class TestNotesOthersStillReach:
    async def test_a_note_shared_only_with_a_locked_colleague_stays_without_a_new_owner(
        self, session, access, departed
    ) -> None:
        await _lock(session, access.peer_id)
        await _comment(session, access, access.shared_note_id, access.peer_id)
        attached = await _attach(session, access, access.shared_note_id)
        storage = RecordingStorage()

        await _erase(session, _scope(access), storage)

        # Reached through the peer's own grant, and through a group the peer is in.
        assert await _owner(session, Note, access.shared_note_id) == access.member_id
        assert await _owner(session, Note, access.group_note_id) == access.member_id
        assert await _owned_note_ids(session, access, access.peer_id) == set()
        for note_id in (access.shared_note_id, access.group_note_id):
            assert await _count(session, ContentMember, ContentMember.content_id == note_id) == 1
        assert await _count(session, Comment, Comment.content_id == access.shared_note_id) == 1
        assert await _owner(session, File, attached.id) == access.member_id
        assert await _count(session, Attachment, Attachment.file_id == attached.id) == 1
        assert storage.deleted == []
        # What nobody else reaches still goes, and the active owner still takes what is open.
        assert await _owner(session, Note, access.private_note_id) is None
        assert await _owner(session, Note, access.org_note_id) == access.owner_id

    async def test_an_open_note_stays_when_the_organization_owner_is_locked(
        self, session, access, departed
    ) -> None:
        await _lock(session, access.owner_id)
        await _comment(session, access, access.org_note_id, access.admin_id)

        await _erase(session, _scope(access))

        assert await _owner(session, Note, access.org_note_id) == access.member_id
        assert await _owner(session, Note, access.blocked_note_id) == access.member_id
        assert await _owned_note_ids(session, access, access.owner_id) == set()
        assert await _count(session, Comment, Comment.content_id == access.org_note_id) == 1

    async def test_a_note_shared_only_with_an_erased_account_goes(
        self, session, access, departed
    ) -> None:
        await session.execute(
            update(User)
            .where(User.id == access.peer_id)
            .values(is_active=False, erased_at=datetime.now(UTC))
        )
        await session.commit()

        await _erase(session, _scope(access))

        assert await _owner(session, Note, access.shared_note_id) is None
        assert await _owner(session, Note, access.group_note_id) is None

    async def test_a_second_run_keeps_the_same_notes(self, session, access, departed) -> None:
        await _lock(session, access.peer_id)
        await _comment(session, access, access.shared_note_id, access.peer_id)
        await _erase(session, _scope(access))
        owned = await _owned_note_ids(session, access, access.member_id)

        await _erase(session, _scope(access))

        assert owned == {access.shared_note_id, access.group_note_id}
        assert await _owned_note_ids(session, access, access.member_id) == owned
        assert await _count(session, Comment, Comment.content_id == access.shared_note_id) == 1


class TestWhoElseCanReach:
    async def _reach(self, session, access, note_id: UUID) -> bool:
        access_mode = (
            await session.execute(select(Note.access_mode).where(Note.id == note_id))
        ).scalar_one()
        return await OwnershipSuccession(session, recording_indexer()).others_can_reach(
            access.org_id,
            ContentType.NOTE,
            note_id,
            access_mode=access_mode,
            departed_owner_id=access.member_id,
        )

    async def _shared(self, session, access) -> UUID:
        note = await _note(
            session, access.org_id, access.member_id, access_mode=AccessMode.EXPLICIT_MEMBERS
        )
        return note.id

    async def test_grants_and_the_organization_baseline_count(self, session, access) -> None:
        assert await self._reach(session, access, access.shared_note_id)
        assert await self._reach(session, access, access.group_note_id)
        assert await self._reach(session, access, access.org_note_id)
        # The peer is blocked on it; the rest of the organization is not.
        assert await self._reach(session, access, access.blocked_note_id)
        assert not await self._reach(session, access, access.private_note_id)

    async def test_the_departed_owner_and_ended_memberships_do_not_count(
        self, session, access
    ) -> None:
        note_id = await self._shared(session, access)
        await _grant(session, access, note_id, access.member_id, role=ContentRole.ADMIN)
        await _grant(session, access, note_id, access.ghost_id, role=ContentRole.ADMIN)
        # The team holds the departed owner, a ghost and an inactive row of the peer.
        await _grant(session, access, note_id, access.team_id, subject_type=SubjectType.GROUP)

        assert not await self._reach(session, access, note_id)

    async def test_a_grant_counts_only_until_it_ends(self, session, access) -> None:
        lapsed = await self._shared(session, access)
        await _grant(
            session, access, lapsed, access.peer_id, expires_at=datetime.now(UTC) - timedelta(days=1)
        )
        running = await self._shared(session, access)
        await _grant(
            session,
            access,
            running,
            access.peer_id,
            expires_at=datetime.now(UTC) + timedelta(days=1),
        )

        assert not await self._reach(session, access, lapsed)
        assert await self._reach(session, access, running)

    async def test_a_block_on_the_person_or_their_group_shuts_them_out(
        self, session, access
    ) -> None:
        by_group = await self._shared(session, access)
        await _grant(session, access, by_group, access.peer_id, role=ContentRole.EDITOR)
        await _grant(
            session,
            access,
            by_group,
            access.access_group_id,
            role=ContentRole.BLOCKED,
            subject_type=SubjectType.GROUP,
        )
        by_person = await self._shared(session, access)
        await _grant(
            session, access, by_person, access.access_group_id, subject_type=SubjectType.GROUP
        )
        await _grant(session, access, by_person, access.peer_id, role=ContentRole.BLOCKED)

        assert not await self._reach(session, access, by_group)
        assert not await self._reach(session, access, by_person)

    async def test_a_locked_account_counts_and_an_erased_one_does_not(self, session, access) -> None:
        await _lock(session, access.peer_id)
        assert await self._reach(session, access, access.shared_note_id)
        assert await self._reach(session, access, access.group_note_id)

        await session.execute(
            update(GroupMember)
            .where(
                GroupMember.group_id == access.access_group_id,
                GroupMember.user_id == access.peer_id,
            )
            .values(is_active=False)
        )
        await session.execute(
            update(User).where(User.id == access.peer_id).values(erased_at=datetime.now(UTC))
        )
        await session.commit()
        assert not await self._reach(session, access, access.group_note_id)
        assert not await self._reach(session, access, access.shared_note_id)


class TestHierarchy:
    async def test_a_private_child_goes_and_its_shared_parent_stays(
        self, session, access, departed
    ) -> None:
        parent = await _note(
            session,
            access.org_id,
            access.member_id,
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.VIEWER,
            node_type=NodeType.FOLDER,
        )
        child = await _note(session, access.org_id, access.member_id, parent_id=parent.id)

        await _erase(session, _scope(access))

        assert await _owner(session, Note, child.id) is None
        assert await _owner(session, Note, parent.id) == access.owner_id

    async def test_what_others_keep_under_a_private_folder_moves_up(
        self, session, access, departed
    ) -> None:
        outer = await _note(
            session,
            access.org_id,
            access.admin_id,
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.EDITOR,
            node_type=NodeType.FOLDER,
        )
        private = await _note(
            session,
            access.org_id,
            access.member_id,
            node_type=NodeType.FOLDER,
            parent_id=outer.id,
        )
        nested = await _note(
            session,
            access.org_id,
            access.member_id,
            node_type=NodeType.FOLDER,
            parent_id=private.id,
        )
        peers = await _note(session, access.org_id, access.peer_id, parent_id=nested.id)
        shared = await _note(
            session,
            access.org_id,
            access.member_id,
            access_mode=AccessMode.EXPLICIT_MEMBERS,
            parent_id=private.id,
        )
        await _grant(session, access, shared.id, access.peer_id)
        doomed = await _note(session, access.org_id, access.member_id, parent_id=private.id)

        await _erase(session, _scope(access))

        assert await _owner(session, Note, private.id) is None
        assert await _owner(session, Note, nested.id) is None
        assert await _owner(session, Note, doomed.id) is None
        assert await _owner(session, Note, outer.id) == access.admin_id
        assert await _owner(session, Note, peers.id) == access.peer_id
        assert await _owner(session, Note, shared.id) == access.peer_id
        assert await _parent(session, peers.id) == outer.id
        assert await _parent(session, shared.id) == outer.id


class TestOrganizationThatEnds:
    async def test_everything_the_person_owned_goes(self, session, access, departed) -> None:
        org_wide = await _note(
            session,
            access.other_org_id,
            access.outsider_id,
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.EDITOR,
            node_type=NodeType.FOLDER,
        )
        await _note(session, access.other_org_id, access.outsider_id, parent_id=org_wide.id)

        await _erase(session, _scope(access, user_id=access.outsider_id, continues=False))

        assert await _count(session, Note, Note.organization_id == access.other_org_id) == 0
        assert await _count(session, Note, Note.organization_id == access.org_id) == 6

    async def test_what_others_could_reach_goes_too(self, session, access, departed) -> None:
        await _comment(session, access, access.shared_note_id, access.peer_id)
        ending = ErasureScope(
            user_id=access.member_id,
            organization_id=access.org_id,
            organization_continues=False,
            delete_authored_content=False,
        )

        await _erase(session, ending)

        assert await _owned_note_ids(session, access, access.member_id) == set()
        assert await _owned_note_ids(session, access, access.peer_id) == set()
        assert await _owned_note_ids(session, access, access.admin_id) == {access.admin_note_id}
        assert await _count(session, Comment, Comment.content_id == access.shared_note_id) == 0
