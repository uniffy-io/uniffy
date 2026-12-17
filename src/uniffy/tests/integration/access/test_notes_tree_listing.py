"""The notes sidebar listing places every note where the client's section rules put it.

Sections come from each note's reported access mode and owner, as the caller sees them. A note
whose parent is not a live note of the same section the caller can see is a root of its own
section. Every assertion reads rows from PostgreSQL through the same path the RPC uses.
"""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS
from uuid import UUID

import pytest
from sqlalchemy import update
from uniffy_proto.notes.v1.notes_pb import GetNoteRequest, ListNotesRequest
from uniffy_proto.notes.v1.notes_pb import NoteSection as ProtoNoteSection

from uniffy.core.errors import ValidationError
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.notes.note import Note
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.permissions.org_permission_defaults import OrganizationPermissionDefaults
from uniffy.core.types import (
    AccessMode,
    ContentRole,
    ContentType,
    NodeType,
    ParentSelection,
    SubjectType,
    generate_id,
)
from uniffy.domains.notes.browse import pages
from uniffy.domains.notes.browse.listing import NoteListOrder, NoteListQuery, NoteSection
from uniffy.domains.notes.reader import NoteReader
from uniffy.domains.notes.rpc.queries import NoteQueryHandlers

from .rpc_calls import call_rpc

pytestmark = pytest.mark.asyncio(loop_scope="session")

ROOT = ParentSelection.ROOT
OPEN = AccessMode.OPEN_TO_ORG
PRIVATE = AccessMode.OWNER_ONLY
EXPLICIT = AccessMode.EXPLICIT_MEMBERS
FOLDER = NodeType.FOLDER


def _note(
    org_id: UUID,
    owner_id: UUID,
    title: str,
    mode: AccessMode | None,
    *,
    parent: Note | None = None,
    node_type: NodeType = NodeType.NOTE,
    deleted: bool = False,
    updated_minutes_ago: int = 0,
) -> Note:
    updated = datetime.now(UTC) - timedelta(minutes=updated_minutes_ago)
    return Note(
        organization_id=org_id,
        owner_id=owner_id,
        title=title,
        slug=f"{title.lower().replace(' ', '-')}-{generate_id().hex[:8]}",
        access_mode=mode,
        baseline_role=ContentRole.VIEWER if mode == OPEN else None,
        node_type=node_type,
        parent_id=parent.id if parent else None,
        is_deleted=deleted,
        deleted_at=updated if deleted else None,
        updated_at=updated,
    )


async def _tree(session, access: NS) -> NS:
    """A member's notes across sections, with hidden, deleted and cross-section parents."""
    org, member, peer = access.org_id, access.member_id, access.peer_id
    t = NS()
    t.personal_folder = _note(org, member, "Plans", PRIVATE, node_type=FOLDER)
    t.org_folder = _note(org, member, "Handbook", OPEN, node_type=FOLDER)
    t.hidden_folder = _note(org, member, "Drafts", PRIVATE, node_type=FOLDER)
    t.trashed_folder = _note(org, member, "Old", OPEN, node_type=FOLDER, deleted=True)
    t.peer_folder = _note(org, peer, "Peer stuff", PRIVATE, node_type=FOLDER)
    session.add_all([
        t.personal_folder,
        t.org_folder,
        t.hidden_folder,
        t.trashed_folder,
        t.peer_folder,
    ])
    await session.flush()

    t.sub_folder = _note(org, member, "Sub", PRIVATE, parent=t.personal_folder, node_type=FOLDER)
    t.personal_child = _note(org, member, "Agenda", PRIVATE, parent=t.personal_folder)
    t.org_child_of_personal = _note(org, member, "Roadmap", OPEN, parent=t.personal_folder)
    t.org_in_org = _note(org, member, "Onboarding", OPEN, parent=t.org_folder)
    t.private_in_org = _note(org, member, "My notes", PRIVATE, parent=t.org_folder)
    t.shared_in_org = _note(org, member, "For peer", EXPLICIT, parent=t.org_folder)
    t.deleted_in_org = _note(org, member, "Gone", OPEN, parent=t.org_folder, deleted=True)
    t.shared_under_hidden = _note(org, member, "Shared draft", EXPLICIT, parent=t.hidden_folder)
    t.child_of_trashed = _note(org, member, "Survivor", OPEN, parent=t.trashed_folder)
    t.peer_child = _note(org, peer, "Peer todo", PRIVATE, parent=t.peer_folder)
    t.hidden_middle = _note(org, member, "Mid", PRIVATE, parent=t.org_folder, node_type=FOLDER)
    session.add_all([
        t.sub_folder,
        t.personal_child,
        t.org_child_of_personal,
        t.org_in_org,
        t.private_in_org,
        t.shared_in_org,
        t.deleted_in_org,
        t.shared_under_hidden,
        t.child_of_trashed,
        t.peer_child,
        t.hidden_middle,
    ])
    await session.flush()

    t.deep = _note(org, member, "Deep", PRIVATE, parent=t.sub_folder)
    t.open_under_hidden_middle = _note(org, member, "Leaf", OPEN, parent=t.hidden_middle)
    session.add_all([t.deep, t.open_under_hidden_middle])
    for shared in (t.shared_in_org, t.shared_under_hidden):
        session.add(
            ContentMember(
                organization_id=org,
                content_type=ContentType.NOTE,
                content_id=shared.id,
                subject_type=SubjectType.USER,
                subject_id=peer,
                role=ContentRole.VIEWER,
                added_by_user_id=member,
            )
        )
    await session.commit()
    t.ids = {value.id for value in vars(t).values() if isinstance(value, Note)}
    return t


async def _walk(
    session,
    user_id: UUID,
    org_id: UUID,
    listing: NoteListQuery,
    *,
    limit: int = 500,
) -> list[Note]:
    reader = NoteReader(session)
    notes: list[Note] = []
    cursor = None
    while True:
        page = await reader.list_page(user_id, org_id, listing, cursor=cursor, limit=limit)
        notes.extend(page.notes)
        cursor = page.next_cursor
        if cursor is None:
            return notes


async def _ids(session, user_id, org_id, section, parent=ROOT, **kwargs) -> set[UUID]:
    listing = NoteListQuery(section=section, parent=parent, **kwargs)
    return {note.id for note in await _walk(session, user_id, org_id, listing)}


class TestSectionsForTheOwner:
    async def test_personal_roots(self, session, access) -> None:
        t = await _tree(session, access)
        listed = await _ids(session, access.member_id, access.org_id, NoteSection.PERSONAL)
        assert listed & t.ids == {
            t.personal_folder.id,
            t.hidden_folder.id,
            t.private_in_org.id,
            t.shared_in_org.id,
            t.hidden_middle.id,
        }

    async def test_personal_children_skip_other_sections(self, session, access) -> None:
        t = await _tree(session, access)
        listed = await _ids(
            session,
            access.member_id,
            access.org_id,
            NoteSection.PERSONAL,
            parent=t.personal_folder.id,
        )
        assert listed == {t.sub_folder.id, t.personal_child.id}

    async def test_organization_roots_include_children_of_other_sections(
        self, session, access
    ) -> None:
        t = await _tree(session, access)
        listed = await _ids(session, access.member_id, access.org_id, NoteSection.ORGANIZATION)
        assert listed & t.ids == {
            t.org_folder.id,
            t.org_child_of_personal.id,
            t.child_of_trashed.id,
            t.open_under_hidden_middle.id,
        }

    async def test_trash_lists_deleted_notes_flat(self, session, access) -> None:
        t = await _tree(session, access)
        listed = await _ids(session, access.member_id, access.org_id, NoteSection.TRASH, None)
        assert listed & t.ids == {t.trashed_folder.id, t.deleted_in_org.id}

    async def test_trash_refuses_a_parent(self, session, access) -> None:
        with pytest.raises(ValidationError):
            NoteListQuery(section=NoteSection.TRASH, parent=ROOT)


class TestSectionsForAPeer:
    async def test_shared_roots_under_visible_and_hidden_parents(self, session, access) -> None:
        t = await _tree(session, access)
        listed = await _ids(session, access.peer_id, access.org_id, NoteSection.SHARED)
        assert listed & t.ids == {t.shared_in_org.id, t.shared_under_hidden.id}
        assert access.shared_note_id in listed
        assert access.group_note_id in listed

    async def test_organization_roots_where_the_parent_is_hidden(self, session, access) -> None:
        t = await _tree(session, access)
        listed = await _ids(session, access.peer_id, access.org_id, NoteSection.ORGANIZATION)
        assert listed & t.ids == {
            t.org_folder.id,
            t.org_child_of_personal.id,
            t.child_of_trashed.id,
            t.open_under_hidden_middle.id,
        }
        assert access.org_note_id in listed
        assert access.blocked_note_id not in listed

    async def test_organization_children_hide_private_siblings(self, session, access) -> None:
        t = await _tree(session, access)
        listed = await _ids(
            session, access.peer_id, access.org_id, NoteSection.ORGANIZATION, t.org_folder.id
        )
        assert listed == {t.org_in_org.id}

    async def test_peer_personal_tree(self, session, access) -> None:
        t = await _tree(session, access)
        roots = await _ids(session, access.peer_id, access.org_id, NoteSection.PERSONAL)
        assert roots & t.ids == {t.peer_folder.id}
        children = await _ids(
            session, access.peer_id, access.org_id, NoteSection.PERSONAL, t.peer_folder.id
        )
        assert children == {t.peer_child.id}


class TestNoBypass:
    async def test_admin_sees_no_private_note_in_any_section(self, session, access) -> None:
        t = await _tree(session, access)
        private = {
            t.personal_folder.id,
            t.hidden_folder.id,
            t.private_in_org.id,
            t.sub_folder.id,
            t.personal_child.id,
            t.deep.id,
            t.hidden_middle.id,
            t.shared_in_org.id,
            t.shared_under_hidden.id,
            access.private_note_id,
        }
        for section in (NoteSection.PERSONAL, NoteSection.SHARED, NoteSection.ORGANIZATION):
            for user_id in (access.admin_id, access.owner_id):
                listed = await _ids(session, user_id, access.org_id, section, None)
                assert not listed & private, (section, user_id)

    async def test_a_deactivated_member_lists_nothing(self, session, access) -> None:
        await _tree(session, access)
        await session.execute(
            update(OrganizationMember)
            .where(
                OrganizationMember.organization_id == access.org_id,
                OrganizationMember.user_id == access.member_id,
            )
            .values(is_active=False)
        )
        await session.commit()
        for section in NoteSection:
            parent = None if section is NoteSection.TRASH else ROOT
            assert await _ids(session, access.member_id, access.org_id, section, parent) == set()


class TestChildren:
    async def test_has_children_follows_the_section(self, session, access) -> None:
        t = await _tree(session, access)
        page = await NoteReader(session).list_page(
            access.member_id,
            access.org_id,
            NoteListQuery(section=NoteSection.PERSONAL, parent=ROOT),
        )
        flags = page.has_children
        assert flags[t.personal_folder.id] is True
        # Its only live child is open to the organization, so it lists elsewhere.
        assert flags[t.hidden_middle.id] is False
        assert flags[t.hidden_folder.id] is True
        assert flags[t.private_in_org.id] is False

    async def test_has_children_ignores_hidden_and_deleted_children(self, session, access) -> None:
        t = await _tree(session, access)
        page = await NoteReader(session).list_page(
            access.peer_id,
            access.org_id,
            NoteListQuery(section=NoteSection.ORGANIZATION, parent=ROOT),
        )
        assert page.has_children[t.org_folder.id] is True
        page = await NoteReader(session).list_page(
            access.peer_id,
            access.org_id,
            NoteListQuery(section=NoteSection.ORGANIZATION, parent=t.org_folder.id),
        )
        assert page.has_children == {t.org_in_org.id: False}

    async def test_node_types_narrow_rows_and_children(self, session, access) -> None:
        t = await _tree(session, access)
        page = await NoteReader(session).list_page(
            access.member_id,
            access.org_id,
            NoteListQuery(section=NoteSection.PERSONAL, parent=ROOT, node_types=(FOLDER,)),
        )
        mine = {note.id for note in page.notes} & t.ids
        assert mine == {t.personal_folder.id, t.hidden_folder.id, t.hidden_middle.id}
        assert page.has_children[t.personal_folder.id] is True
        assert page.has_children[t.hidden_folder.id] is False


class TestOrderAndPaging:
    async def test_tree_order_puts_folders_first_then_titles(self, session, access) -> None:
        t = await _tree(session, access)
        notes = await _walk(
            session,
            access.member_id,
            access.org_id,
            NoteListQuery(section=NoteSection.PERSONAL, parent=t.personal_folder.id),
        )
        assert [note.id for note in notes] == [t.sub_folder.id, t.personal_child.id]

    async def test_a_cursor_walk_returns_every_row_once_in_order(self, session, access) -> None:
        await _tree(session, access)
        for listing in (
            NoteListQuery(section=NoteSection.PERSONAL, parent=ROOT),
            NoteListQuery(order=NoteListOrder.RECENT),
            NoteListQuery(section=NoteSection.TRASH),
        ):
            whole = await _walk(session, access.member_id, access.org_id, listing)
            paged = await _walk(session, access.member_id, access.org_id, listing, limit=2)
            assert [note.id for note in paged] == [note.id for note in whole]
            assert len({note.id for note in paged}) == len(paged)

    async def test_recent_order_is_newest_first(self, session, access) -> None:
        await _tree(session, access)
        notes = await _walk(
            session, access.member_id, access.org_id, NoteListQuery(order=NoteListOrder.RECENT)
        )
        stamps = [note.updated_at for note in notes]
        assert stamps == sorted(stamps, reverse=True)
        assert all(not note.is_deleted for note in notes)

    async def test_a_cursor_from_another_listing_is_refused(self, session, access) -> None:
        await _tree(session, access)
        reader = NoteReader(session)
        page = await reader.list_page(
            access.member_id,
            access.org_id,
            NoteListQuery(section=NoteSection.PERSONAL, parent=ROOT),
            limit=1,
        )
        assert page.next_cursor is not None
        with pytest.raises(ValidationError):
            await reader.list_page(
                access.member_id,
                access.org_id,
                NoteListQuery(section=NoteSection.ORGANIZATION, parent=ROOT),
                cursor=page.next_cursor,
            )

    async def test_counts_cover_the_whole_listing(self, session, access, monkeypatch) -> None:
        t = await _tree(session, access)
        listing = NoteListQuery(section=NoteSection.PERSONAL, parent=t.personal_folder.id)
        reader = NoteReader(session)
        page = await reader.list_page(
            access.member_id, access.org_id, listing, limit=1, include_counts=True
        )
        assert (page.total_count, page.folder_count, page.counts_capped) == (2, 1, False)
        monkeypatch.setattr(pages, "COUNT_CAP", 1)
        page = await reader.list_page(
            access.member_id, access.org_id, listing, limit=1, include_counts=True
        )
        assert (page.total_count, page.counts_capped) == (1, True)


class TestDefaults:
    async def _set_default(self, session, access, mode: AccessMode) -> Note:
        session.add(
            OrganizationPermissionDefaults(
                organization_id=access.org_id,
                content_type=ContentType.NOTE,
                default_access_mode=mode,
                default_baseline_role=ContentRole.VIEWER if mode == OPEN else None,
                updated_by_user_id=access.owner_id,
            )
        )
        inherited = _note(access.org_id, access.member_id, "Inherits", None)
        session.add(inherited)
        await session.commit()
        return inherited

    async def test_a_null_mode_follows_an_open_default(self, session, access) -> None:
        inherited = await self._set_default(session, access, OPEN)
        org_section = await _ids(session, access.peer_id, access.org_id, NoteSection.ORGANIZATION)
        assert inherited.id in org_section
        personal = await _ids(session, access.member_id, access.org_id, NoteSection.PERSONAL)
        assert inherited.id not in personal

    async def test_a_null_mode_follows_a_private_default(self, session, access) -> None:
        inherited = await self._set_default(session, access, PRIVATE)
        personal = await _ids(session, access.member_id, access.org_id, NoteSection.PERSONAL)
        assert inherited.id in personal
        for section in (NoteSection.SHARED, NoteSection.ORGANIZATION):
            assert inherited.id not in await _ids(session, access.peer_id, access.org_id, section)


class TestAncestors:
    async def test_the_whole_visible_chain_root_first(self, session, access) -> None:
        t = await _tree(session, access)
        chain = await NoteReader(session).ancestors(access.member_id, access.org_id, t.deep)
        assert [note.id for note in chain] == [t.personal_folder.id, t.sub_folder.id]

    async def test_the_chain_stops_below_a_hidden_parent(self, session, access) -> None:
        t = await _tree(session, access)
        reader = NoteReader(session)
        assert await reader.ancestors(access.peer_id, access.org_id, t.shared_under_hidden) == []
        # The organization folder above the hidden one stays out too.
        assert (
            await reader.ancestors(access.peer_id, access.org_id, t.open_under_hidden_middle) == []
        )
        chain = await reader.ancestors(access.peer_id, access.org_id, t.org_in_org)
        assert [note.id for note in chain] == [t.org_folder.id]

    async def test_the_chain_stops_below_a_deleted_parent(self, session, access) -> None:
        t = await _tree(session, access)
        chain = await NoteReader(session).ancestors(
            access.member_id, access.org_id, t.child_of_trashed
        )
        assert chain == []


class TestRpc:
    async def test_list_and_get_carry_the_tree_fields(self, session, access) -> None:
        t = await _tree(session, access)
        handlers = NoteQueryHandlers()
        listed = await call_rpc(
            handlers.list_notes,
            ListNotesRequest(
                organization_id=str(access.org_id),
                section=ProtoNoteSection.PERSONAL,
                parent_id=str(t.personal_folder.id),
                limit=1,
                include_counts=True,
            ),
            user_id=access.member_id,
            organization_id=access.org_id,
        )
        assert [note.id for note in listed.notes] == [str(t.sub_folder.id)]
        assert listed.notes[0].has_children is True
        assert listed.notes[0].content == ""
        assert listed.next_cursor
        assert (listed.total_count, listed.folder_count) == (2, 1)

        fetched = await call_rpc(
            handlers.get_note,
            GetNoteRequest(organization_id=str(access.org_id), note_id=str(t.deep.id)),
            user_id=access.member_id,
            organization_id=access.org_id,
        )
        assert [ancestor.id for ancestor in fetched.ancestors] == [
            str(t.personal_folder.id),
            str(t.sub_folder.id),
        ]
