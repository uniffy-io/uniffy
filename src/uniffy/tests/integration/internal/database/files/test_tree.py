"""GetFilesTree: folder shape, totals over every file, the hidden-parent graft, fixed query count."""

from datetime import timedelta
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import pytest
from sqlalchemy import event
from uniffy_proto.common.v1.common_pb import AccessMode as ProtoAccessMode
from uniffy_proto.files.v1.files_pb import GetFilesTreeRequest, TreeNode

from uniffy.core.models.files.folder import Folder
from uniffy.core.models.permissions.org_permission_defaults import OrganizationPermissionDefaults
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.search import SearchIndexer
from uniffy.core.storage import ObjectStorage
from uniffy.core.types import AccessMode, ContentRole, ContentType
from uniffy.domains.files.service import FilesServiceImpl
from uniffy.tests.integration.access.rpc_calls import call_rpc
from uniffy.tests.integration.internal.database.files.conftest import (
    ROW_MOMENT,
    file_row,
    grant,
    insert_files,
)

pytestmark = pytest.mark.asyncio(loop_scope="session")


def _folder(
    world,
    name: str,
    *,
    parent: Folder | None = None,
    owner_id: UUID | None = None,
    access_mode: AccessMode | None = AccessMode.OWNER_ONLY,
    baseline_role: ContentRole | None = None,
    organization_id: UUID | None = None,
) -> Folder:
    return Folder(
        organization_id=organization_id or world.org_id,
        owner_id=owner_id or world.owner_id,
        name=name,
        parent_id=parent.id if parent else None,
        access_mode=access_mode,
        baseline_role=baseline_role,
    )


def _open(world, name: str, **fields) -> Folder:
    return _folder(
        world, name, access_mode=AccessMode.OPEN_TO_ORG, baseline_role=ContentRole.VIEWER, **fields
    )


async def _tree(world, viewer_id: UUID, **fields) -> list[TreeNode]:
    service = FilesServiceImpl(
        MagicMock(spec=ObjectStorage), AsyncMock(spec=SearchIndexer), MagicMock(spec=UpdateBuffer)
    )
    request = GetFilesTreeRequest(organization_id=str(world.org_id), **fields)
    response = await call_rpc(
        service.get_files_tree, request, user_id=viewer_id, organization_id=world.org_id
    )
    # Field assignment accepts any number; only wire encoding refuses a numeric aggregate.
    response.to_binary()
    return list(response.nodes)


def _named(nodes: list[TreeNode]) -> dict[str, TreeNode]:
    return {node.name: node for node in nodes}


def _folder_names(nodes: list[TreeNode]) -> list[str]:
    return [node.name for node in nodes if node.is_folder]


async def test_folders_nest_under_their_parents_with_totals_over_the_subtree(session, world) -> None:
    docs = _folder(world, "docs")
    drafts = _folder(world, "drafts", parent=docs)
    final = _folder(world, "final", parent=docs)
    media = _folder(world, "media")
    session.add_all([docs, drafts, final, media])
    await session.commit()
    await insert_files(
        session,
        [
            file_row(world.org_id, world.owner_id, folder_id=docs.id, size_bytes=5),
            file_row(world.org_id, world.owner_id, folder_id=drafts.id, size_bytes=10),
            file_row(world.org_id, world.owner_id, folder_id=drafts.id, size_bytes=20),
            file_row(world.org_id, world.owner_id, size_bytes=7),
        ],
    )

    nodes = await _tree(world, world.owner_id)

    assert [node.name for node in nodes] == ["docs", "media"]
    roots = _named(nodes)
    assert not roots["docs"].has_field("parent_id")
    assert (roots["docs"].child_count, roots["docs"].size_bytes) == (3, 35)
    assert (roots["media"].child_count, roots["media"].size_bytes) == (0, 0)
    assert _folder_names(list(roots["docs"].children)) == ["drafts", "final"]
    children = _named(list(roots["docs"].children))
    assert children["drafts"].parent_id == str(docs.id)
    assert (children["drafts"].child_count, children["drafts"].size_bytes) == (2, 30)
    assert (children["final"].child_count, children["final"].size_bytes) == (0, 0)
    assert all(node.is_folder for node in roots["docs"].children)


async def test_totals_count_every_file_and_the_tree_holds_no_file_nodes(session, world) -> None:
    crowded = _folder(world, "crowded")
    session.add(crowded)
    await session.commit()
    # Well past one list page, so the totals cannot come from a capped listing.
    stored = 260
    await insert_files(
        session,
        [
            file_row(
                world.org_id,
                world.owner_id,
                folder_id=crowded.id,
                size_bytes=3,
                updated_at=ROW_MOMENT + timedelta(minutes=minute),
            )
            for minute in range(stored)
        ],
    )
    await insert_files(session, [file_row(world.org_id, world.owner_id, size_bytes=9)])

    (folder_node,) = await _tree(world, world.owner_id)

    assert (folder_node.child_count, folder_node.size_bytes) == (stored, 3 * stored)
    assert not folder_node.children


async def test_a_visible_folder_under_a_hidden_parent_is_grafted_as_a_root(session, world) -> None:
    hidden = _folder(world, "hidden")
    shared = _folder(world, "shared", parent=hidden, access_mode=AccessMode.EXPLICIT_MEMBERS)
    inner = _open(world, "inner", parent=shared)
    session.add_all([hidden, shared, inner])
    await session.flush()
    session.add(
        grant(
            world.org_id,
            shared.id,
            world.peer_id,
            ContentRole.VIEWER,
            added_by=world.owner_id,
            content_type=ContentType.FOLDER,
        )
    )
    await session.commit()
    await insert_files(
        session,
        [
            file_row(
                world.org_id,
                world.owner_id,
                folder_id=inner.id,
                size_bytes=4,
                access_mode=AccessMode.OPEN_TO_ORG,
                baseline_role=ContentRole.VIEWER,
            ),
            file_row(world.org_id, world.owner_id, folder_id=inner.id, size_bytes=100),
            file_row(world.org_id, world.owner_id, folder_id=hidden.id, size_bytes=1000),
        ],
    )

    (grafted,) = await _tree(world, world.peer_id)

    assert grafted.id == str(shared.id)
    assert not grafted.has_field("parent_id")
    assert (grafted.child_count, grafted.size_bytes) == (1, 4)
    (nested,) = grafted.children
    assert nested.id == str(inner.id)
    assert nested.parent_id == str(shared.id)
    assert (nested.child_count, nested.size_bytes) == (1, 4)
    assert nested.access_mode == ProtoAccessMode.OPEN_TO_ORG

    owner_view = await _tree(world, world.owner_id)
    assert [node.id for node in owner_view] == [str(hidden.id)]
    assert owner_view[0].size_bytes == 1104
    assert await _tree(world, world.peer_id, personal_only=True) == []


async def test_the_personal_tree_holds_only_what_the_caller_owns(session, world) -> None:
    team = _open(world, "team")
    peer_space = _open(world, "peer space", owner_id=world.peer_id)
    mine_inside = _open(world, "mine inside", parent=peer_space)
    session.add_all([team, peer_space, mine_inside])
    await session.commit()
    org_wide = {"access_mode": AccessMode.OPEN_TO_ORG, "baseline_role": ContentRole.VIEWER}
    await insert_files(
        session,
        [
            file_row(world.org_id, world.owner_id, folder_id=team.id, size_bytes=2, **org_wide),
            file_row(world.org_id, world.peer_id, folder_id=team.id, size_bytes=30, **org_wide),
        ],
    )

    full = _named(await _tree(world, world.owner_id))
    personal = await _tree(world, world.owner_id, personal_only=True)

    assert set(full) == {"team", "peer space"}
    assert (full["team"].child_count, full["team"].size_bytes) == (2, 32)
    assert _folder_names(list(full["peer space"].children)) == ["mine inside"]
    assert [node.name for node in personal] == ["team"]
    assert (personal[0].child_count, personal[0].size_bytes) == (1, 2)


async def test_blocked_rows_leave_the_tree_and_their_visible_children_graft(session, world) -> None:
    kept = _open(world, "kept")
    barred = _open(world, "barred")
    below_barred = _open(world, "below barred", parent=barred)
    session.add_all([kept, barred, below_barred])
    await session.commit()
    org_wide = {"access_mode": AccessMode.OPEN_TO_ORG, "baseline_role": ContentRole.VIEWER}
    _, blocked_file = await insert_files(
        session,
        [
            file_row(world.org_id, world.owner_id, folder_id=kept.id, size_bytes=6, **org_wide),
            file_row(world.org_id, world.owner_id, folder_id=kept.id, size_bytes=60, **org_wide),
        ],
    )
    session.add_all([
        grant(
            world.org_id,
            barred.id,
            world.peer_id,
            ContentRole.BLOCKED,
            added_by=world.owner_id,
            content_type=ContentType.FOLDER,
        ),
        grant(
            world.org_id, blocked_file, world.peer_id, ContentRole.BLOCKED, added_by=world.owner_id
        ),
    ])
    await session.commit()

    nodes = _named(await _tree(world, world.peer_id))

    assert set(nodes) == {"kept", "below barred"}
    assert not nodes["below barred"].has_field("parent_id")
    assert (nodes["kept"].child_count, nodes["kept"].size_bytes) == (1, 6)
    assert not nodes["kept"].children


async def test_other_organizations_and_inactive_members_see_nothing(session, world) -> None:
    session.add_all([
        _open(world, "ours"),
        _open(
            world,
            "theirs",
            owner_id=world.outsider_id,
            organization_id=world.other_org_id,
        ),
    ])
    await session.commit()

    assert [node.name for node in await _tree(world, world.admin_id)] == ["ours"]
    assert await _tree(world, world.outsider_id) == []
    assert await _tree(world, world.ghost_id) == []


async def test_an_inherited_folder_mode_reports_the_org_default(session, world) -> None:
    session.add(
        OrganizationPermissionDefaults(
            organization_id=world.org_id,
            content_type=ContentType.FOLDER,
            default_access_mode=AccessMode.OPEN_TO_ORG,
            default_baseline_role=ContentRole.VIEWER,
            updated_by_user_id=world.owner_id,
        )
    )
    session.add(_folder(world, "inherits", access_mode=None))
    await session.commit()

    (node,) = await _tree(world, world.peer_id)

    assert node.name == "inherits"
    assert node.access_mode == ProtoAccessMode.OPEN_TO_ORG


async def test_a_requested_folder_returns_its_subtree_without_grafted_roots(session, world) -> None:
    docs = _open(world, "docs")
    drafts = _open(world, "drafts", parent=docs)
    deep = _open(world, "deep", parent=drafts)
    hidden = _folder(world, "hidden", parent=docs)
    under_hidden = _open(world, "under hidden", parent=hidden)
    media = _open(world, "media")
    session.add_all([docs, drafts, deep, hidden, under_hidden, media])
    await session.commit()
    org_wide = {"access_mode": AccessMode.OPEN_TO_ORG, "baseline_role": ContentRole.VIEWER}
    await insert_files(
        session,
        [
            file_row(world.org_id, world.owner_id, folder_id=docs.id, size_bytes=1, **org_wide),
            file_row(world.org_id, world.owner_id, folder_id=drafts.id, size_bytes=10, **org_wide),
            file_row(world.org_id, world.owner_id, folder_id=deep.id, size_bytes=100, **org_wide),
            file_row(world.org_id, world.owner_id, folder_id=media.id, size_bytes=1000, **org_wide),
        ],
    )

    (subtree,) = await _tree(world, world.peer_id, root_folder_id=str(docs.id))
    whole = _named(await _tree(world, world.peer_id))

    assert subtree.id == str(drafts.id)
    assert subtree.parent_id == str(docs.id)
    assert (subtree.child_count, subtree.size_bytes) == (2, 110)
    (nested,) = subtree.children
    assert nested.id == str(deep.id)
    assert (nested.child_count, nested.size_bytes) == (1, 100)
    # The whole tree grafts the folder under the hidden one; a subtree request does not.
    assert set(whole) == {"docs", "media", "under hidden"}
    assert not whole["under hidden"].has_field("parent_id")
    owner_subtree = await _tree(world, world.owner_id, root_folder_id=str(docs.id))
    assert _folder_names(owner_subtree) == ["drafts", "hidden"]


async def _seed_folders(session, world, count: int) -> None:
    """Half a deep chain, half a wide fan under its first link, each with a file."""
    chain: list[Folder] = []
    for depth in range(count // 2):
        chain.append(_open(world, f"chain {depth:04}", parent=chain[-1] if chain else None))
    fan = [_open(world, f"fan {index:04}", parent=chain[0]) for index in range(count - len(chain))]
    session.add_all(chain + fan)
    await session.commit()
    await insert_files(
        session,
        [
            file_row(
                world.org_id,
                world.owner_id,
                folder_id=folder.id,
                access_mode=AccessMode.OPEN_TO_ORG,
                baseline_role=ContentRole.VIEWER,
            )
            for folder in chain + fan
        ],
    )


async def _statements(session, world, **fields) -> int:
    count = 0
    engine = session.bind.sync_engine

    def before_cursor_execute(*_args) -> None:
        nonlocal count
        count += 1

    event.listen(engine, "before_cursor_execute", before_cursor_execute)
    try:
        await _tree(world, world.peer_id, **fields)
    finally:
        event.remove(engine, "before_cursor_execute", before_cursor_execute)
    return count


async def test_the_query_count_does_not_grow_with_folders_or_depth(session, world) -> None:
    await _seed_folders(session, world, 10)
    small = await _statements(session, world)

    await _seed_folders(session, world, 190)
    large = await _statements(session, world)
    nodes = await _tree(world, world.peer_id)

    assert large == small
    assert small <= 3
    assert len(nodes) == 2
