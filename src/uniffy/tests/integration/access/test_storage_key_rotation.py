"""Rotating the seed that locks a person's device data: who may, who learns it, who hears of it."""

from unittest.mock import AsyncMock, patch

import pytest
import pytest_asyncio
from connectrpc.code import Code
from connectrpc.errors import ConnectError
from sqlalchemy import delete, select, text, update
from uniffy_proto.auth.v1.auth_pb import (
    GetCacheKeySeedRequest,
    RevokeOtherSessionsRequest,
    RotateCacheKeySeedRequest,
)

from uniffy.core.audit.actions import Action
from uniffy.core.auth.sessions import stage_revoke_user_sessions
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.models.login.user_session import UserSession
from uniffy.core.types import generate_id
from uniffy.domains.auth.handlers import AuthHandlers
from uniffy.domains.auth.operations import AuthOperations
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.calls import _auth_session, _make_system_admin
from uniffy.tests.integration.access.recording_search import recording_indexer
from uniffy.tests.integration.access.rpc_calls import call_rpc

pytestmark = pytest.mark.asyncio(loop_scope="session")

_PUBLISH = "uniffy.domains.auth.storage_key.publish_storage_key_changed"


async def _seed(user_id) -> bytes:
    async with open_session() as fresh:
        return await fresh.scalar(select(User.cache_key_seed).where(User.id == user_id))


async def _organization_seeds(user_id) -> dict[object, tuple[bytes, int]]:
    async with open_session() as fresh:
        rows = await fresh.execute(
            select(
                OrganizationMember.organization_id,
                OrganizationMember.cache_key_seed,
                OrganizationMember.cache_key_version,
            ).where(OrganizationMember.user_id == user_id)
        )
        return {organization_id: (seed, version) for organization_id, seed, version in rows.all()}


@pytest_asyncio.fixture(loop_scope="session")
async def rotations(session, access):
    """The audit rows this test's people wrote; a self rotation belongs to no organization."""

    async def read() -> list[AuditEvent]:
        session.expire_all()
        rows = await session.scalars(
            select(AuditEvent)
            .where(
                AuditEvent.action == Action.AUTH_STORAGE_KEY_ROTATED,
                AuditEvent.resource_id.in_(access.user_ids),
            )
            .order_by(AuditEvent.created_at)
        )
        return list(rows)

    yield read
    await session.rollback()
    await session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))
    await session.execute(delete(AuditEvent).where(AuditEvent.resource_id.in_(access.user_ids)))
    await session.commit()


@pytest.fixture
def published():
    """What each open client could read at the moment it heard about the change."""
    heard: list[tuple[object, bytes]] = []

    async def publish(user_id) -> None:
        heard.append((user_id, await _seed(user_id)))

    with patch(_PUBLISH, publish):
        yield heard


async def _rotate(actor_id, target_id=None, *, only=None, signed_in_to=None):
    """Clears the whole account, or the organization `only`."""
    request = RotateCacheKeySeedRequest()
    if target_id is not None:
        request.target_user_id = str(target_id)
    if only is not None:
        request.organization_id = str(only)
    handlers = AuthHandlers(recording_indexer(), AsyncMock())
    return await call_rpc(
        handlers.rotate_cache_key_seed, request, user_id=actor_id, organization_id=signed_in_to
    )


async def _refusal(actor_id, target_id, **reach) -> Code:
    before = await _seed(target_id), await _organization_seeds(target_id)
    with pytest.raises(ConnectError) as refused:
        await _rotate(actor_id, target_id, **reach)
    assert (await _seed(target_id), await _organization_seeds(target_id)) == before
    return refused.value.code


@pytest.mark.parametrize("names_itself", [False, True])
async def test_anyone_rotates_their_own_seed_and_gets_the_new_one(
    access, rotations, published, names_itself
) -> None:
    before = await _seed(access.member_id)

    response = await _rotate(access.member_id, access.member_id if names_itself else None)

    stored = await _seed(access.member_id)
    assert response.new_cache_key_seed == stored != before
    assert len(stored) == 32
    assert published == [(access.member_id, stored)]
    [row] = await rotations()
    assert (row.actor_user_id, row.resource_id) == (access.member_id, access.member_id)
    assert row.organization_id is None
    assert row.details["initiator"] == "self"


@pytest.mark.parametrize("role", ["owner_id", "admin_id"])
@pytest.mark.parametrize("target", ["member_id", "ghost_id"])
async def test_an_organization_admin_reaches_only_the_data_of_that_organization(
    session, access, rotations, published, role, target
) -> None:
    actor_id, target_id = getattr(access, role), getattr(access, target)
    session.add(OrganizationMember(user_id=target_id, organization_id=access.other_org_id))
    await session.commit()
    account_seed = await _seed(target_id)
    before = await _organization_seeds(target_id)

    response = await _rotate(actor_id, target_id, only=access.org_id, signed_in_to=access.org_id)

    after = await _organization_seeds(target_id)
    assert after[access.org_id][0] != before[access.org_id][0]
    assert after[access.org_id][1] == before[access.org_id][1] + 1
    assert after[access.other_org_id] == before[access.other_org_id]
    assert await _seed(target_id) == account_seed
    assert response.new_cache_key_seed == b""
    assert published == [(target_id, account_seed)]
    [row] = await rotations()
    assert (row.actor_user_id, row.resource_id) == (actor_id, target_id)
    assert row.organization_id == access.org_id
    assert row.details["initiator"] == "organization_admin"


async def test_refusals_change_nothing_and_leave_no_trace(
    session, access, rotations, published
) -> None:
    denied = Code.PERMISSION_DENIED
    org, other = access.org_id, access.other_org_id
    assert await _refusal(access.member_id, access.peer_id, only=org) is denied
    assert await _refusal(access.member_id, access.member_id, only=org) is denied
    assert await _refusal(access.admin_id, access.outsider_id, only=org) is Code.NOT_FOUND
    assert await _refusal(access.admin_id, access.outsider_id, only=other) is denied
    owner, member = access.owner_id, access.member_id
    assert await _refusal(owner, member, only=org, signed_in_to=other) is denied
    # The whole account belongs to the person, whatever role the asker has in one organization.
    assert await _refusal(owner, member) is denied

    await session.execute(
        update(OrganizationMember)
        .where(OrganizationMember.user_id == access.admin_id)
        .values(is_active=False)
    )
    await session.commit()
    assert await _refusal(access.admin_id, access.member_id, only=org) is denied

    assert published == []
    assert await rotations() == []


async def test_a_platform_admin_clears_the_reach_they_ask_for(
    session, access, rotations, published
) -> None:
    # A plain member of the organization, so only the platform role admits them.
    await _make_system_admin(session, access.peer_id)
    account_seed = await _seed(access.member_id)
    before = await _organization_seeds(access.member_id)

    await _rotate(access.peer_id, access.member_id, only=access.org_id)

    assert await _seed(access.member_id) == account_seed
    after = await _organization_seeds(access.member_id)
    assert after[access.org_id] != before[access.org_id]

    response = await _rotate(access.peer_id, access.member_id)

    assert response.new_cache_key_seed == b""
    assert await _seed(access.member_id) != account_seed
    assert await _organization_seeds(access.member_id) == after
    limited, whole = await rotations()
    assert (limited.organization_id, whole.organization_id) == (access.org_id, None)
    assert {row.details["initiator"] for row in (limited, whole)} == {"platform_admin"}
    assert len(published) == 2

    for only, reason in ((None, "account"), (access.org_id, "membership")):
        with pytest.raises(ConnectError) as missing:
            await _rotate(access.peer_id, generate_id(), only=only)
        assert missing.value.code is Code.NOT_FOUND, reason


async def test_an_owner_who_also_runs_the_platform_acts_as_the_owner(
    session, access, rotations, published
) -> None:
    await _make_system_admin(session, access.owner_id)

    await _rotate(access.owner_id, access.member_id, only=access.org_id)

    [row] = await rotations()
    assert row.organization_id == access.org_id
    assert row.details["initiator"] == "organization_admin"
    assert row.actor_org_role == OrganizationRole.OWNER.value


async def test_a_failed_publish_still_rotates(access, rotations) -> None:
    before = await _seed(access.member_id)

    with patch(_PUBLISH, AsyncMock(side_effect=ConnectionError("valkey"))):
        response = await _rotate(access.member_id)

    assert response.new_cache_key_seed == await _seed(access.member_id) != before
    assert len(await rotations()) == 1


async def _seeds_read_by(session_id, access) -> tuple[bytes, bytes]:
    handlers = AuthHandlers(recording_indexer(), AsyncMock())
    response = await call_rpc(
        handlers.get_cache_key_seed,
        GetCacheKeySeedRequest(),
        user_id=access.member_id,
        organization_id=access.org_id,
        session_id=session_id,
    )
    return response.cache_key_seed, response.replaced_cache_key_seed


async def test_only_the_kept_device_learns_which_seed_it_replaced_and_a_clear_ends_that(
    session, access, rotations, published
) -> None:
    kept = (await _auth_session(session, access.member_id, access.org_id)).id
    before = await _seed(access.member_id)
    handlers = AuthHandlers(recording_indexer(), AsyncMock())

    async def revoke_others() -> bytes:
        response = await call_rpc(
            handlers.revoke_other_sessions,
            RevokeOtherSessionsRequest(),
            user_id=access.member_id,
            organization_id=access.org_id,
            session_id=kept,
        )
        return response.new_cache_key_seed

    assert await _seeds_read_by(kept, access) == (before, b"")

    first = await revoke_others()
    later = (await _auth_session(session, access.member_id, access.org_id)).id
    assert await _seeds_read_by(kept, access) == (first, before)
    assert await _seeds_read_by(later, access) == (first, b"")
    assert await _seeds_read_by(None, access) == (first, b"")

    second = await revoke_others()
    assert await _seeds_read_by(kept, access) == (second, first)

    await _rotate(access.admin_id, access.member_id, only=access.org_id)
    assert await _seeds_read_by(kept, access) == (second, first)

    await _rotate(access.member_id)
    assert await _seeds_read_by(kept, access) == (await _seed(access.member_id), b"")


async def test_a_device_gets_the_seed_of_every_membership_of_its_own_user(session, access) -> None:
    handlers = AuthHandlers(recording_indexer(), AsyncMock())
    for user_id in (access.member_id, access.ghost_id, access.outsider_id):
        response = await call_rpc(
            handlers.get_cache_key_seed,
            GetCacheKeySeedRequest(),
            user_id=user_id,
            organization_id=access.org_id,
        )
        assert {
            key.organization_id: (key.seed, key.version) for key in response.organizations.keys
        } == {str(key): value for key, value in (await _organization_seeds(user_id)).items()}
        assert response.organizations.keys

    await session.execute(
        delete(OrganizationMember).where(OrganizationMember.user_id == access.outsider_id)
    )
    await session.commit()
    response = await call_rpc(
        handlers.get_cache_key_seed,
        GetCacheKeySeedRequest(),
        user_id=access.outsider_id,
        organization_id=None,
    )
    # A device takes an unset field for an older server and keeps everything.
    assert response.has_field("organizations")
    assert not response.organizations.keys


@pytest.mark.parametrize("ending", ["logout", "revoke", "all"])
async def test_a_replaced_seed_does_not_outlive_its_session(session, access, ending) -> None:
    kept = (await _auth_session(session, access.member_id, access.org_id)).id
    operations = AuthOperations(session, AsyncMock())
    await operations.revoke_other_sessions(access.member_id, kept)

    async def remembered() -> bytes | None:
        async with open_session() as fresh:
            return await fresh.scalar(
                select(UserSession.replaced_cache_key_seed).where(UserSession.id == kept)
            )

    assert await remembered() is not None
    if ending == "logout":
        await operations.logout_session(access.member_id, kept)
    elif ending == "revoke":
        await operations.revoke_session(access.member_id, kept)
    else:
        await stage_revoke_user_sessions(session, access.member_id)
        await session.commit()
    assert await remembered() is None


async def test_revoking_other_sessions_hands_the_kept_device_the_stored_seed(
    session, access, rotations, published
) -> None:
    kept = (await _auth_session(session, access.member_id, access.org_id)).id
    other = (await _auth_session(session, access.member_id, access.org_id)).id
    before = await _seed(access.member_id)
    handlers = AuthHandlers(recording_indexer(), AsyncMock())

    response = await call_rpc(
        handlers.revoke_other_sessions,
        RevokeOtherSessionsRequest(),
        user_id=access.member_id,
        organization_id=access.org_id,
        session_id=kept,
    )

    assert response.revoked_count == 1
    assert response.new_cache_key_seed == await _seed(access.member_id) != before
    assert published == []
    session.expire_all()
    assert await session.scalar(select(UserSession.is_revoked).where(UserSession.id == other))
