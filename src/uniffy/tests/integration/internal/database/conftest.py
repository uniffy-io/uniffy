"""Fixtures backed by the application's own database layer.

These tests exist to catch what a mock cannot: a unique constraint, an
envelope-encrypted column, a gate that must fire before a row load. That only
holds if the machinery underneath is the machinery the request path uses, so
the engine and the sessions here come from ``init_db`` and ``open_session``
rather than from an engine built for tests.

``init_db`` binds a pooled engine to the event loop that created it, which is
why every fixture and test in this suite shares one session-scoped loop.

The schema is expected to be at head already; the dev stack migrates on boot.
"""

import os
from types import SimpleNamespace as NS
from unittest.mock import MagicMock

import pytest
import pytest_asyncio
from sqlalchemy import delete, or_, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.crypto import OrgCipher
from uniffy.core.models.agents.agent import Agent
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.crypto.org_encryption_key import OrgEncryptionKey
from uniffy.core.models.files.folder import Folder
from uniffy.core.models.files.storage_quota import StorageQuota
from uniffy.core.models.files.storage_usage import StorageUsage
from uniffy.core.models.integrations.connection import IntegrationConnection
from uniffy.core.models.login.group import Group
from uniffy.core.models.login.group_member import GroupMember
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.models.notifications.notification import Notification
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.rooms.booking import RoomBooking
from uniffy.core.models.rooms.room import Room
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.search import SearchIndexer
from uniffy.core.types import generate_id
from uniffy.domains.agents.registration import register_agent_content
from uniffy.domains.files.registration import register_file_content
from uniffy.domains.notes.registration import register_note_content
from uniffy.domains.projects.registration import register_project_content
from uniffy.domains.scheduling.rooms.registration import register_room_content
from uniffy.domains.scheduling.calendar.realtime import register_event_realtime_adapter
from uniffy.infrastructure.database import close_db, init_db, open_session
from uniffy.infrastructure.database.session import get_database_url

# The dev stack's workers act on the shared database while a suite runs: a deadlock with one of
# them, or a row one added after its table was cleared, aborts only that teardown attempt.
_RACED_BY_WORKERS = {"40P01", "23503"}
_TEARDOWN_ATTEMPTS = 3


@pytest_asyncio.fixture(scope="session", loop_scope="session")
async def database():
    """Bring up the real engine once, or skip the suite when nothing answers."""
    register_file_content()
    register_note_content()
    register_project_content()
    register_agent_content()
    register_room_content()
    register_event_realtime_adapter(MagicMock())
    try:
        await init_db(skip_migrations=True)
    except Exception as exc:
        if os.getenv("REQUIRE_DATABASE_TESTS"):
            raise
        pytest.skip(f"no database at {get_database_url()}: {exc}")
    try:
        yield
    finally:
        await close_db()


@pytest_asyncio.fixture(loop_scope="session")
async def session(database):
    async with open_session() as db_session:
        yield db_session


@pytest.fixture
def search_indexer() -> SearchIndexer:
    return MagicMock(spec=SearchIndexer)


@pytest.fixture
def buffer() -> UpdateBuffer:
    """No document in this suite gains a buffer epoch, so live state stays the stored row."""
    return UpdateBuffer(namespace=f"test:{generate_id().hex}:")


async def seed_env(db_session: AsyncSession) -> NS:
    """One org with an admin, a member, and a provisioned DEK."""
    suffix = generate_id().hex[-12:]
    admin = User(
        email=f"itdb-admin-{suffix}@test.local",
        username=f"itdb-admin-{suffix}",
        hashed_password="x",
    )
    member = User(
        email=f"itdb-member-{suffix}@test.local",
        username=f"itdb-member-{suffix}",
        hashed_password="x",
    )
    org = Organization(name=f"itdb {suffix}", slug=f"itdb-{suffix}")
    db_session.add_all([admin, member, org])
    await db_session.flush()
    db_session.add_all([
        OrganizationMember(user_id=admin.id, organization_id=org.id, role=OrganizationRole.ADMIN),
        OrganizationMember(user_id=member.id, organization_id=org.id, role=OrganizationRole.MEMBER),
    ])
    await OrgCipher(db_session).provision(org.id, admin.id)
    await db_session.commit()
    return NS(org_id=org.id, admin_id=admin.id, member_id=member.id)


async def teardown_env(db_session: AsyncSession, env: NS) -> None:
    for attempt in range(_TEARDOWN_ATTEMPTS):
        await db_session.rollback()
        try:
            await _delete_env(db_session, env)
            await db_session.commit()
            return
        except DBAPIError as exc:
            raced = getattr(exc.orig, "sqlstate", None) in _RACED_BY_WORKERS
            if not raced or attempt == _TEARDOWN_ATTEMPTS - 1:
                raise


async def _delete_env(db_session: AsyncSession, env: NS) -> None:
    users = [env.admin_id, env.member_id]
    # Dev workers deliver notifications and due-date alerts for rows the tests create.
    await db_session.execute(
        delete(Notification).where(
            or_(
                Notification.organization_id == env.org_id,
                Notification.user_id.in_(users),
                Notification.actor_id.in_(users),
            )
        )
    )
    await db_session.execute(delete(Agent).where(Agent.organization_id == env.org_id))
    await db_session.execute(
        delete(IntegrationConnection).where(IntegrationConnection.organization_id == env.org_id)
    )
    await db_session.execute(
        delete(ContentMember).where(ContentMember.organization_id == env.org_id)
    )
    await db_session.execute(delete(RoomBooking).where(RoomBooking.organization_id == env.org_id))
    await db_session.execute(delete(Room).where(Room.organization_id == env.org_id))
    # Storage counters follow every stored byte, so a test that stores any leaves a usage row.
    await db_session.execute(delete(StorageUsage).where(StorageUsage.organization_id == env.org_id))
    await db_session.execute(delete(StorageQuota).where(StorageQuota.organization_id == env.org_id))
    await db_session.execute(delete(Folder).where(Folder.organization_id == env.org_id))
    group_ids = list(
        (
            await db_session.execute(select(Group.id).where(Group.organization_id == env.org_id))
        ).scalars()
    )
    if group_ids:
        await db_session.execute(delete(GroupMember).where(GroupMember.group_id.in_(group_ids)))
        await db_session.execute(delete(Group).where(Group.id.in_(group_ids)))
    # audit_events is append-only; teardown is maintenance, so it opts out.
    await db_session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))
    await db_session.execute(delete(AuditEvent).where(AuditEvent.organization_id == env.org_id))
    await db_session.execute(
        delete(OrgEncryptionKey).where(OrgEncryptionKey.organization_id == env.org_id)
    )
    await db_session.execute(
        delete(OrganizationMember).where(OrganizationMember.organization_id == env.org_id)
    )
    await db_session.execute(delete(Organization).where(Organization.id == env.org_id))
    await db_session.execute(delete(User).where(User.id.in_(users)))


@pytest_asyncio.fixture(loop_scope="session")
async def env(session):
    seeded = await seed_env(session)
    try:
        yield seeded
    finally:
        await teardown_env(session, seeded)


@pytest_asyncio.fixture(loop_scope="session")
async def second_env(session):
    """A second, unrelated org, for the cases that assert tenant isolation."""
    seeded = await seed_env(session)
    try:
        yield seeded
    finally:
        await teardown_env(session, seeded)
