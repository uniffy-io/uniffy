"""A files listing returns only rows the viewer may open, on every scope, for everyone alike."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import update

from uniffy.core.models.login.group import Group, GroupKind
from uniffy.core.models.login.group_member import GroupMember
from uniffy.core.models.permissions.org_permission_defaults import OrganizationPermissionDefaults
from uniffy.core.types import (
    AccessMode,
    ContentRole,
    ContentType,
    ParentSelection,
    SubjectType,
    generate_id,
)
from uniffy.domains.files.listing import FileListQuery, FileViewScope
from uniffy.tests.integration.internal.database.files.conftest import grant, listed_ids, make_file

pytestmark = pytest.mark.asyncio(loop_scope="session")

EVERY_SCOPE = list(FileViewScope)


async def _seed(session, world):
    def owned(owner_id, mode, baseline=None):
        return make_file(world.org_id, owner_id, access_mode=mode, baseline_role=baseline)

    files = {
        "private": owned(world.owner_id, AccessMode.OWNER_ONLY),
        "granted": owned(world.owner_id, AccessMode.EXPLICIT_MEMBERS),
        "group_granted": owned(world.owner_id, AccessMode.EXPLICIT_MEMBERS),
        "expired_grant": owned(world.owner_id, AccessMode.EXPLICIT_MEMBERS),
        "ungranted": owned(world.owner_id, AccessMode.EXPLICIT_MEMBERS),
        "org_wide": owned(world.owner_id, AccessMode.OPEN_TO_ORG, ContentRole.VIEWER),
        "org_wide_blocked": owned(world.owner_id, AccessMode.OPEN_TO_ORG, ContentRole.VIEWER),
        "peer_own": owned(world.peer_id, AccessMode.OWNER_ONLY),
        "peer_own_blocked": owned(world.peer_id, AccessMode.OWNER_ONLY),
        "ghost_own": owned(world.ghost_id, AccessMode.OWNER_ONLY),
        "other_org": make_file(
            world.other_org_id,
            world.outsider_id,
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.VIEWER,
        ),
    }
    session.add_all(files.values())
    await session.flush()

    def to_peer(name, role, **fields):
        return grant(
            world.org_id, files[name].id, world.peer_id, role, added_by=world.owner_id, **fields
        )

    session.add_all([
        to_peer("granted", ContentRole.VIEWER),
        grant(
            world.org_id,
            files["group_granted"].id,
            world.readers_id,
            ContentRole.VIEWER,
            added_by=world.owner_id,
            subject_type=SubjectType.GROUP,
        ),
        to_peer(
            "expired_grant",
            ContentRole.EDITOR,
            expires_at=datetime.now(UTC) - timedelta(minutes=1),
        ),
        to_peer("org_wide_blocked", ContentRole.BLOCKED),
        # BLOCKED beats ownership too.
        to_peer("peer_own_blocked", ContentRole.BLOCKED),
        # A grant to a deactivated member confers nothing.
        grant(
            world.org_id,
            files["org_wide"].id,
            world.ghost_id,
            ContentRole.EDITOR,
            added_by=world.owner_id,
        ),
    ])
    await session.commit()
    return {name: file.id for name, file in files.items()}


async def _visible(session, world, viewer_id, scope=FileViewScope.ALL):
    return await listed_ids(
        session,
        viewer_id,
        world.org_id,
        FileListQuery(folder_id=ParentSelection.ALL, view_scope=scope),
    )


async def test_a_member_sees_owned_granted_and_org_wide_files_only(session, world) -> None:
    ids = await _seed(session, world)

    visible = await _visible(session, world, world.peer_id)

    assert visible == {ids["granted"], ids["group_granted"], ids["org_wide"], ids["peer_own"]}


async def test_an_org_admin_gets_no_bypass_on_any_scope(session, world) -> None:
    ids = await _seed(session, world)

    for scope in EVERY_SCOPE:
        visible = await _visible(session, world, world.admin_id, scope)
        expected = {ids["org_wide"], ids["org_wide_blocked"]}
        if scope in (FileViewScope.PERSONAL, FileViewScope.SHARED):
            expected = set()
        assert visible == expected, scope


async def test_a_deactivated_member_sees_nothing_not_even_their_own(session, world) -> None:
    await _seed(session, world)

    for scope in EVERY_SCOPE:
        assert await _visible(session, world, world.ghost_id, scope) == set(), scope


async def test_another_organizations_member_sees_nothing_here(session, world) -> None:
    await _seed(session, world)

    for scope in EVERY_SCOPE:
        assert await _visible(session, world, world.outsider_id, scope) == set(), scope


async def test_every_scope_stays_inside_what_the_viewer_may_open(session, world) -> None:
    ids = await _seed(session, world)
    allowed = await _visible(session, world, world.peer_id)

    by_scope = {
        scope: await _visible(session, world, world.peer_id, scope)
        for scope in (FileViewScope.PERSONAL, FileViewScope.SHARED, FileViewScope.ORGANIZATION)
    }

    assert by_scope[FileViewScope.PERSONAL] == {ids["peer_own"]}
    assert by_scope[FileViewScope.SHARED] == {ids["granted"], ids["group_granted"]}
    assert by_scope[FileViewScope.ORGANIZATION] == {ids["org_wide"]}
    assert set().union(*by_scope.values()) == allowed


async def test_the_owner_sees_every_file_they_own_and_no_one_elses_private_ones(
    session, world
) -> None:
    ids = await _seed(session, world)

    visible = await _visible(session, world, world.owner_id)

    assert visible == {
        ids[name]
        for name in (
            "private",
            "granted",
            "group_granted",
            "expired_grant",
            "ungranted",
            "org_wide",
            "org_wide_blocked",
        )
    }


async def test_group_grants_need_a_live_grant_and_an_active_group_membership(session, world) -> None:
    lapsed = Group(
        organization_id=world.org_id,
        name=f"Lapsed {generate_id().hex[:8]}",
        slug=f"lapsed-{generate_id().hex[:8]}",
        kind=GroupKind.ACCESS,
        created_by_user_id=world.owner_id,
    )
    session.add(lapsed)
    await session.flush()
    session.add(GroupMember(group_id=lapsed.id, user_id=world.peer_id, is_active=False))

    def owned(mode, baseline=None):
        return make_file(world.org_id, world.owner_id, access_mode=mode, baseline_role=baseline)

    files = {
        "group_blocked": owned(AccessMode.OPEN_TO_ORG, ContentRole.VIEWER),
        "group_expired": owned(AccessMode.EXPLICIT_MEMBERS),
        "group_until_later": owned(AccessMode.EXPLICIT_MEMBERS),
        "lapsed_group": owned(AccessMode.EXPLICIT_MEMBERS),
        "grant_filed_elsewhere": owned(AccessMode.EXPLICIT_MEMBERS),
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

    now = datetime.now(UTC)
    session.add_all([
        to_group("group_blocked", world.readers_id, ContentRole.BLOCKED),
        to_group(
            "group_expired",
            world.readers_id,
            ContentRole.EDITOR,
            expires_at=now - timedelta(minutes=1),
        ),
        to_group(
            "group_until_later",
            world.readers_id,
            ContentRole.VIEWER,
            expires_at=now + timedelta(days=1),
        ),
        to_group("lapsed_group", lapsed.id, ContentRole.VIEWER),
        # A grant row filed under another organization opens nothing here.
        grant(
            world.other_org_id,
            files["grant_filed_elsewhere"].id,
            world.peer_id,
            ContentRole.VIEWER,
            added_by=world.outsider_id,
        ),
    ])
    await session.commit()

    assert await _visible(session, world, world.peer_id) == {files["group_until_later"].id}
    # The admin is not in the readers group, so its BLOCKED row does not touch them.
    assert await _visible(session, world, world.admin_id) == {files["group_blocked"].id}


async def test_a_grant_to_someone_outside_the_organization_confers_nothing(session, world) -> None:
    shared_out = make_file(world.org_id, world.owner_id, access_mode=AccessMode.EXPLICIT_MEMBERS)
    org_wide = make_file(
        world.org_id,
        world.owner_id,
        access_mode=AccessMode.OPEN_TO_ORG,
        baseline_role=ContentRole.VIEWER,
    )
    session.add_all([shared_out, org_wide])
    await session.flush()
    session.add_all(
        grant(world.org_id, file.id, world.outsider_id, ContentRole.EDITOR, added_by=world.owner_id)
        for file in (shared_out, org_wide)
    )
    await session.commit()

    for scope in EVERY_SCOPE:
        assert await _visible(session, world, world.outsider_id, scope) == set(), scope


async def test_an_inheriting_file_follows_the_org_default_live(session, world) -> None:
    defaults = OrganizationPermissionDefaults(
        organization_id=world.org_id,
        content_type=ContentType.FILE,
        default_access_mode=AccessMode.OPEN_TO_ORG,
        default_baseline_role=ContentRole.VIEWER,
        updated_by_user_id=world.owner_id,
    )
    inherits = make_file(world.org_id, world.owner_id, access_mode=None)
    session.add_all([defaults, inherits])
    await session.commit()

    assert inherits.id in await _visible(session, world, world.peer_id)
    assert inherits.id in await _visible(session, world, world.peer_id, FileViewScope.ORGANIZATION)
    assert inherits.id in await _visible(session, world, world.owner_id, FileViewScope.ORGANIZATION)

    await session.execute(
        update(OrganizationPermissionDefaults)
        .where(OrganizationPermissionDefaults.id == defaults.id)
        .values(default_access_mode=AccessMode.OWNER_ONLY, default_baseline_role=None)
    )
    await session.commit()

    assert inherits.id not in await _visible(session, world, world.peer_id)
    assert inherits.id in await _visible(session, world, world.owner_id, FileViewScope.PERSONAL)
    assert inherits.id not in await _visible(
        session, world, world.owner_id, FileViewScope.ORGANIZATION
    )
