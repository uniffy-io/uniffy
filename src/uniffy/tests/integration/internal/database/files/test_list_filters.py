"""Saved-filter criteria and tag filters select files on the live PostgreSQL."""

from datetime import UTC, datetime, timedelta

import pytest

from uniffy.core.models.files.folder import Folder
from uniffy.core.models.login.group import Group, GroupKind
from uniffy.core.models.tags.tag import Tag, TagAssignment
from uniffy.core.types import (
    AccessMode,
    ContentRole,
    ContentType,
    ParentSelection,
    SortOrder,
    SubjectType,
    generate_id,
)
from uniffy.domains.files.listing import FileFilters, FileListQuery, FileSortField, FileViewScope
from uniffy.tests.integration.internal.database.files.conftest import (
    grant,
    list_all,
    listed_ids,
    make_file,
    walked_ids,
)

pytestmark = pytest.mark.asyncio(loop_scope="session")

BASE = datetime(2026, 11, 1, tzinfo=UTC)


async def _ids(session, world, filters: FileFilters) -> set:
    return await listed_ids(
        session,
        world.owner_id,
        world.org_id,
        FileListQuery(folder_id=ParentSelection.ALL, filters=filters),
    )


async def test_criteria_select_the_files_the_client_would(session, world) -> None:
    pdf = make_file(
        world.org_id,
        world.owner_id,
        "Report.PDF",
        mime_type="application/pdf",
        size_bytes=100,
        created_at=BASE,
    )
    sheet = make_file(
        world.org_id,
        world.owner_id,
        "budget.xlsx",
        mime_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        size_bytes=200,
        created_at=BASE + timedelta(days=1),
    )
    photo = make_file(
        world.org_id,
        world.owner_id,
        "photo.JPG",
        mime_type="IMAGE/JPEG",
        size_bytes=300,
        created_at=BASE + timedelta(days=2),
    )
    tarball = make_file(
        world.org_id,
        world.owner_id,
        "backup.tar.gz",
        mime_type="application/gzip",
        size_bytes=400,
        created_at=BASE + timedelta(days=3),
    )
    readme = make_file(
        world.org_id,
        world.peer_id,
        "README",
        access_mode=AccessMode.OPEN_TO_ORG,
        baseline_role=ContentRole.VIEWER,
        mime_type="application/octet-stream",
        size_bytes=500,
        created_at=BASE + timedelta(days=4),
    )
    trailing = make_file(
        world.org_id,
        world.owner_id,
        "draft.",
        mime_type="application/json",
        size_bytes=600,
        created_at=BASE + timedelta(days=5),
    )
    session.add_all([pdf, sheet, photo, tarball, readme, trailing])
    await session.commit()
    everything = {pdf.id, sheet.id, photo.id, tarball.id, readme.id, trailing.id}
    assert await _ids(session, world, FileFilters()) == everything

    cases = [
        (FileFilters(extensions=("pdf",)), {pdf.id}),
        (FileFilters(extensions=("JPG", "gz")), {photo.id, tarball.id}),
        (FileFilters(extensions=("readme",)), {readme.id}),
        (FileFilters(extensions=("",)), {trailing.id}),
        (FileFilters(mime_categories=("document",)), {pdf.id, sheet.id}),
        (FileFilters(mime_categories=("image", "archive")), {photo.id, tarball.id}),
        (FileFilters(mime_categories=("spreadsheet",)), set()),
        (FileFilters(owner_ids=(world.peer_id,)), {readme.id}),
        (FileFilters(size_min_bytes=200, size_max_bytes=400), {sheet.id, photo.id, tarball.id}),
        (FileFilters(size_max_bytes=100), {pdf.id}),
        (
            FileFilters(
                created_after=BASE + timedelta(days=1), created_before=BASE + timedelta(days=2)
            ),
            {sheet.id, photo.id},
        ),
        (
            FileFilters(mime_categories=("document", "image"), size_min_bytes=150),
            {sheet.id, photo.id},
        ),
    ]
    for filters, expected in cases:
        assert await _ids(session, world, filters) == expected, filters


async def test_tag_filters_are_and_joined_and_org_scoped(session, world) -> None:
    both = make_file(world.org_id, world.owner_id, "both.txt")
    only_red = make_file(world.org_id, world.owner_id, "red.txt")
    only_blue = make_file(world.org_id, world.owner_id, "blue.txt")
    untagged = make_file(world.org_id, world.owner_id, "plain.txt")
    red, blue, unused = (
        Tag(organization_id=world.org_id, name=name, slug=f"{name}-{generate_id().hex[:8]}")
        for name in ("red", "blue", "unused")
    )
    foreign = Tag(organization_id=world.other_org_id, name="red", slug="red")
    session.add_all([both, only_red, only_blue, untagged, red, blue, unused, foreign])
    await session.flush()

    def assign(tag: Tag, file) -> TagAssignment:
        return TagAssignment(
            tag_id=tag.id, content_urn=file.urn, content_type=ContentType.FILE.value
        )

    session.add_all([
        assign(red, both),
        assign(blue, both),
        assign(red, only_red),
        assign(blue, only_blue),
        # A stray assignment from another organization's tag selects nothing here.
        assign(foreign, untagged),
    ])
    await session.commit()

    cases = [
        ((), {both.id, only_red.id, only_blue.id, untagged.id}),
        ((red.id,), {both.id, only_red.id}),
        ((red.id, blue.id), {both.id}),
        ((red.id, blue.id, red.id), {both.id}),
        ((unused.id,), set()),
        ((red.id, unused.id), set()),
        ((generate_id(),), set()),
        ((foreign.id,), set()),
    ]
    for tag_ids, expected in cases:
        assert await _ids(session, world, FileFilters(tag_ids=tag_ids)) == expected, tag_ids


async def test_a_dotfile_extension_is_the_text_after_its_dot(session, world) -> None:
    dotfile = make_file(world.org_id, world.owner_id, ".env")
    named = make_file(world.org_id, world.owner_id, "settings.ENV")
    other = make_file(world.org_id, world.owner_id, "env.txt")
    session.add_all([dotfile, named, other])
    await session.commit()

    assert await _ids(session, world, FileFilters(extensions=("env",))) == {dotfile.id, named.id}


async def test_a_tag_on_other_content_with_the_same_id_selects_no_file(session, world) -> None:
    file = make_file(world.org_id, world.owner_id, "plain.txt")
    red = Tag(organization_id=world.org_id, name="red", slug=f"red-{generate_id().hex[:8]}")
    session.add_all([file, red])
    await session.flush()
    session.add(
        TagAssignment(
            tag_id=red.id,
            content_urn=f"urn:uniffy:content:{ContentType.NOTE.value}:{file.id}",
            content_type=ContentType.NOTE.value,
        )
    )
    await session.commit()

    assert await _ids(session, world, FileFilters(tag_ids=(red.id,))) == set()


async def test_deleted_files_are_listed_only_when_asked(session, world) -> None:
    kept = make_file(world.org_id, world.owner_id, "kept.txt")
    trashed = make_file(
        world.org_id,
        world.owner_id,
        "trashed.txt",
        is_deleted=True,
        deleted_at=datetime.now(UTC),
    )
    session.add_all([kept, trashed])
    await session.commit()

    without = await _ids(session, world, FileFilters())
    with_deleted = await listed_ids(
        session,
        world.owner_id,
        world.org_id,
        FileListQuery(folder_id=ParentSelection.ALL, include_deleted=True),
    )

    assert without == {kept.id}
    assert with_deleted == {kept.id, trashed.id}


async def test_a_folder_listing_holds_only_that_folders_files(session, world) -> None:
    folder, other_folder = (
        Folder(organization_id=world.org_id, owner_id=world.owner_id, name=name)
        for name in ("Reports", "Photos")
    )
    session.add_all([folder, other_folder])
    await session.flush()
    in_root = make_file(world.org_id, world.owner_id, "root.txt")
    in_folder = make_file(world.org_id, world.owner_id, "report.txt", folder_id=folder.id)
    elsewhere = make_file(world.org_id, world.owner_id, "photo.jpg", folder_id=other_folder.id)
    session.add_all([in_root, in_folder, elsewhere])
    await session.commit()

    async def listed(folder_id) -> set:
        return await listed_ids(
            session, world.owner_id, world.org_id, FileListQuery(folder_id=folder_id)
        )

    assert await listed(None) == {in_root.id}
    assert await listed(folder.id) == {in_folder.id}
    assert await listed(ParentSelection.ALL) == {in_root.id, in_folder.id, elsewhere.id}


async def test_a_group_filter_lists_live_grants_to_that_group(session, world) -> None:
    other_group = Group(
        organization_id=world.org_id,
        name=f"Others {generate_id().hex[:8]}",
        slug=f"others-{generate_id().hex[:8]}",
        kind=GroupKind.ACCESS,
        created_by_user_id=world.owner_id,
    )
    session.add(other_group)
    names = ("live", "expired", "blocked", "other_group", "user_grant", "ungranted")
    files = {
        name: make_file(world.org_id, world.owner_id, access_mode=AccessMode.EXPLICIT_MEMBERS)
        for name in names
    }
    session.add_all(files.values())
    await session.flush()

    def to_group(name, group_id, role, **fields):
        return grant(
            world.org_id,
            files[name].id,
            group_id,
            role,
            added_by=world.owner_id,
            subject_type=SubjectType.GROUP,
            **fields,
        )

    session.add_all([
        to_group("live", world.readers_id, ContentRole.VIEWER),
        to_group(
            "expired",
            world.readers_id,
            ContentRole.VIEWER,
            expires_at=datetime.now(UTC) - timedelta(minutes=1),
        ),
        to_group("blocked", world.readers_id, ContentRole.BLOCKED),
        to_group("other_group", other_group.id, ContentRole.VIEWER),
        grant(
            world.org_id,
            files["user_grant"].id,
            world.peer_id,
            ContentRole.VIEWER,
            added_by=world.owner_id,
        ),
    ])
    await session.commit()

    for viewer_id in (world.owner_id, world.peer_id):
        listed = await listed_ids(
            session,
            viewer_id,
            world.org_id,
            FileListQuery(folder_id=ParentSelection.ALL, group_id=world.readers_id),
        )
        assert listed == {files["live"].id}, viewer_id


async def test_a_filtered_walk_counts_exactly_the_rows_it_returns(session, world) -> None:
    red = Tag(organization_id=world.org_id, name="red", slug=f"red-{generate_id().hex[:8]}")
    files = [
        make_file(
            world.org_id,
            world.owner_id if index % 4 else world.peer_id,
            f"{'Doc' if index % 2 else 'doc'} {index:02d}.{'pdf' if index % 3 else 'txt'}",
            access_mode=AccessMode.OWNER_ONLY if index % 5 else AccessMode.OPEN_TO_ORG,
            baseline_role=None if index % 5 else ContentRole.VIEWER,
            size_bytes=index % 4,
        )
        for index in range(40)
    ]
    session.add_all([red, *files])
    await session.flush()
    tagged = files[::2]
    session.add_all(
        TagAssignment(tag_id=red.id, content_urn=file.urn, content_type=ContentType.FILE.value)
        for file in tagged
    )
    await session.commit()
    expected = {
        file.id
        for file in tagged
        if file.owner_id == world.owner_id
        and file.access_mode == AccessMode.OWNER_ONLY
        and file.filename.endswith(".pdf")
    }
    assert len(expected) > 4, "the walk must span several pages"

    for sort_field in FileSortField:
        pages = await list_all(
            session,
            world.owner_id,
            world.org_id,
            FileListQuery(
                folder_id=ParentSelection.ALL,
                view_scope=FileViewScope.PERSONAL,
                filters=FileFilters(extensions=("pdf",), tag_ids=(red.id,)),
                sort_field=sort_field,
                sort_order=SortOrder.ASCENDING,
            ),
            page_size=2,
        )
        walked = walked_ids(pages)

        assert len(walked) == len(set(walked)), sort_field
        assert set(walked) == expected, sort_field
        assert pages[0].total_count == len(walked), sort_field
