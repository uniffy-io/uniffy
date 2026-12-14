"""View scopes bucket files exactly as the client does on the access mode ListFiles reports."""

from datetime import UTC, datetime, timedelta

import pytest

from uniffy.core.models.permissions.org_permission_defaults import OrganizationPermissionDefaults
from uniffy.core.types import AccessMode, ContentRole, ContentType, ParentSelection, SubjectType
from uniffy.domains.files.listing import FileFilters, FileListQuery, FileViewScope
from uniffy.tests.integration.internal.database.files.conftest import (
    grant,
    listed_ids,
    make_file,
    reported_modes,
)

pytestmark = pytest.mark.asyncio(loop_scope="session")


def _client_bucket(owner_id, mode: AccessMode, viewer_id) -> FileViewScope:
    """``bucketForContent`` from the web client, on the mode the server reports."""
    if mode == AccessMode.OPEN_TO_ORG:
        return FileViewScope.ORGANIZATION
    return FileViewScope.PERSONAL if owner_id == viewer_id else FileViewScope.SHARED


async def _seed(session, world, org_default: tuple[AccessMode, ContentRole | None] | None):
    if org_default is not None:
        session.add(
            OrganizationPermissionDefaults(
                organization_id=world.org_id,
                content_type=ContentType.FILE,
                default_access_mode=org_default[0],
                default_baseline_role=org_default[1],
                updated_by_user_id=world.owner_id,
            )
        )
    files = []
    for owner_id in (world.owner_id, world.peer_id):
        for mode, baseline in (
            (AccessMode.OWNER_ONLY, None),
            (AccessMode.EXPLICIT_MEMBERS, None),
            (AccessMode.OPEN_TO_ORG, ContentRole.VIEWER),
            (AccessMode.OPEN_TO_ORG, None),
            # NULL inherits the organization default at read time.
            (None, None),
        ):
            files.append(make_file(world.org_id, owner_id, access_mode=mode, baseline_role=baseline))
    session.add_all(files)
    await session.flush()
    other_owner = {world.owner_id: world.peer_id, world.peer_id: world.owner_id}
    session.add_all(
        grant(
            world.org_id,
            file.id,
            other_owner[file.owner_id],
            ContentRole.VIEWER,
            added_by=file.owner_id,
        )
        for file in files
        if file.access_mode == AccessMode.EXPLICIT_MEMBERS
    )
    await session.commit()
    return files


@pytest.mark.parametrize(
    "org_default",
    [
        None,
        (AccessMode.OPEN_TO_ORG, ContentRole.EDITOR),
        (AccessMode.OPEN_TO_ORG, None),
        (AccessMode.OWNER_ONLY, None),
        (AccessMode.EXPLICIT_MEMBERS, None),
    ],
    ids=["coded-default", "open-editor", "open-inherit", "owner-only", "explicit"],
)
async def test_scopes_partition_what_the_viewer_sees_like_the_client(
    session, world, org_default
) -> None:
    files = await _seed(session, world, org_default)
    modes = await reported_modes(session, world.org_id, [file.id for file in files])
    owners = {file.id: file.owner_id for file in files}

    for viewer_id in (world.owner_id, world.peer_id):
        visible = await listed_ids(
            session, viewer_id, world.org_id, FileListQuery(folder_id=ParentSelection.ALL)
        )
        assert visible, "every viewer owns at least one file"
        by_scope = {
            scope: await listed_ids(
                session,
                viewer_id,
                world.org_id,
                FileListQuery(folder_id=ParentSelection.ALL, view_scope=scope),
            )
            for scope in (
                FileViewScope.PERSONAL,
                FileViewScope.SHARED,
                FileViewScope.ORGANIZATION,
            )
        }

        for scope, ids in by_scope.items():
            expected = {
                file_id
                for file_id in visible
                if _client_bucket(owners[file_id], modes[file_id], viewer_id) == scope
            }
            assert ids == expected, (scope, viewer_id)
        assert set().union(*by_scope.values()) == visible


async def test_shared_scope_is_what_others_shared_with_the_viewer(session, world) -> None:
    granted = make_file(world.org_id, world.owner_id, access_mode=AccessMode.EXPLICIT_MEMBERS)
    via_group = make_file(world.org_id, world.owner_id, access_mode=AccessMode.EXPLICIT_MEMBERS)
    org_wide = make_file(
        world.org_id,
        world.owner_id,
        access_mode=AccessMode.OPEN_TO_ORG,
        baseline_role=ContentRole.VIEWER,
    )
    own = make_file(world.org_id, world.peer_id, access_mode=AccessMode.EXPLICIT_MEMBERS)
    lapsed = make_file(world.org_id, world.owner_id, access_mode=AccessMode.EXPLICIT_MEMBERS)
    session.add_all([granted, via_group, org_wide, own, lapsed])
    await session.flush()
    session.add_all([
        grant(world.org_id, granted.id, world.peer_id, ContentRole.VIEWER, added_by=world.owner_id),
        grant(
            world.org_id,
            via_group.id,
            world.readers_id,
            ContentRole.EDITOR,
            added_by=world.owner_id,
            subject_type=SubjectType.GROUP,
        ),
        grant(world.org_id, own.id, world.owner_id, ContentRole.VIEWER, added_by=world.peer_id),
        grant(
            world.org_id,
            lapsed.id,
            world.peer_id,
            ContentRole.VIEWER,
            added_by=world.owner_id,
            expires_at=datetime.now(UTC) - timedelta(minutes=1),
        ),
    ])
    await session.commit()

    shared = await listed_ids(
        session,
        world.peer_id,
        world.org_id,
        FileListQuery(folder_id=ParentSelection.ALL, view_scope=FileViewScope.SHARED),
    )
    personal = await listed_ids(
        session,
        world.peer_id,
        world.org_id,
        FileListQuery(folder_id=ParentSelection.ALL, view_scope=FileViewScope.PERSONAL),
    )

    assert shared == {granted.id, via_group.id}
    assert personal == {own.id}


async def test_access_mode_criterion_reads_the_reported_mode(session, world) -> None:
    inherits = make_file(world.org_id, world.owner_id, access_mode=None)
    explicit_open = make_file(
        world.org_id,
        world.owner_id,
        access_mode=AccessMode.OPEN_TO_ORG,
        baseline_role=ContentRole.VIEWER,
    )
    private = make_file(world.org_id, world.owner_id, access_mode=AccessMode.OWNER_ONLY)
    session.add_all([inherits, explicit_open, private])
    await session.commit()

    # No defaults row: the coded file default is OPEN_TO_ORG, as the converter reports it.
    open_ids = await listed_ids(
        session,
        world.owner_id,
        world.org_id,
        FileListQuery(filters=FileFilters(access_mode=AccessMode.OPEN_TO_ORG)),
    )

    assert open_ids == {inherits.id, explicit_open.id}


@pytest.mark.parametrize(
    "org_default",
    [
        None,
        (AccessMode.OPEN_TO_ORG, ContentRole.EDITOR),
        (AccessMode.OWNER_ONLY, None),
        (AccessMode.EXPLICIT_MEMBERS, None),
    ],
    ids=["coded-default", "open-editor", "owner-only", "explicit"],
)
async def test_the_access_mode_criterion_follows_every_org_default(
    session, world, org_default
) -> None:
    files = await _seed(session, world, org_default)
    modes = await reported_modes(session, world.org_id, [file.id for file in files])

    for viewer_id in (world.owner_id, world.peer_id):
        visible = await listed_ids(
            session, viewer_id, world.org_id, FileListQuery(folder_id=ParentSelection.ALL)
        )
        for mode in AccessMode:
            filtered = await listed_ids(
                session,
                viewer_id,
                world.org_id,
                FileListQuery(folder_id=ParentSelection.ALL, filters=FileFilters(access_mode=mode)),
            )
            assert filtered == {file_id for file_id in visible if modes[file_id] == mode}, (
                mode,
                viewer_id,
            )


async def test_defaults_of_another_organization_or_content_type_do_not_apply(session, world) -> None:
    session.add_all([
        OrganizationPermissionDefaults(
            organization_id=world.org_id,
            content_type=ContentType.NOTE,
            default_access_mode=AccessMode.OWNER_ONLY,
            updated_by_user_id=world.owner_id,
        ),
        OrganizationPermissionDefaults(
            organization_id=world.other_org_id,
            content_type=ContentType.FILE,
            default_access_mode=AccessMode.OWNER_ONLY,
            updated_by_user_id=world.outsider_id,
        ),
    ])
    inherits = make_file(world.org_id, world.owner_id, access_mode=None)
    session.add(inherits)
    await session.commit()

    # This organization has no file defaults row, so the coded file default applies.
    assert (await reported_modes(session, world.org_id, [inherits.id]))[
        inherits.id
    ] == AccessMode.OPEN_TO_ORG
    for scope, listed in (
        (FileViewScope.ORGANIZATION, True),
        (FileViewScope.PERSONAL, False),
    ):
        ids = await listed_ids(
            session,
            world.owner_id,
            world.org_id,
            FileListQuery(folder_id=ParentSelection.ALL, view_scope=scope),
        )
        assert (inherits.id in ids) is listed, scope
