"""A directory sync at the member cap, against PostgreSQL: a refused record leaves no rows."""

from collections.abc import AsyncIterator
from typing import ClassVar
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import delete, func, select, update

from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.user import User
from uniffy.core.models.people.identity import IdentityLink, IdentitySource, IdentitySourceKind
from uniffy.core.models.people.profile import PeopleProfile
from uniffy.core.search import SearchIndexer
from uniffy.core.types import generate_id
from uniffy.domains.directory.sync.base import DirectorySyncProvider, LdapSourceConfig
from uniffy.domains.directory.sync.reconcile import run_full_sync
from uniffy.domains.directory.sync.types import DirectoryGroup, DirectoryUser, SourceCapabilities

pytestmark = pytest.mark.asyncio(loop_scope="session")


class _Feed(DirectorySyncProvider):
    kind: ClassVar[IdentitySourceKind] = IdentitySourceKind.LDAP
    capabilities: ClassVar[SourceCapabilities] = SourceCapabilities()

    def __init__(self, users: list[DirectoryUser]) -> None:
        super().__init__(LdapSourceConfig(), None)
        self._users = users

    async def fetch_users(self) -> AsyncIterator[DirectoryUser]:
        for user in self._users:
            yield user

    async def fetch_groups(self) -> AsyncIterator[DirectoryGroup]:
        return
        yield

    async def validate(self) -> None:
        return None


async def test_a_record_the_member_cap_refuses_leaves_no_account(
    session, env, search_indexer: SearchIndexer
) -> None:
    org_id = env.org_id
    refused_email = f"itdb-capped-{generate_id().hex[-12:]}@test.local"
    member_email = await session.scalar(select(User.email).where(User.id == env.member_id))
    await session.execute(
        update(Organization).where(Organization.id == org_id).values(max_members=2)
    )
    source = IdentitySource(organization_id=org_id, kind=IdentitySourceKind.LDAP, name="itdb feed")
    session.add(source)
    await session.commit()
    source_id = source.id
    feed = _Feed([
        DirectoryUser(external_id="ext-capped", user_name="capped", email=refused_email),
        DirectoryUser(
            external_id="ext-member", user_name="member", email=member_email, job_title="Engineer"
        ),
    ])
    try:
        report = await run_full_sync(session, source, feed, search_indexer, AsyncMock())

        assert (report.users_at_member_limit, report.users_created, report.users_updated) == (
            1,
            0,
            1,
        )
        assert source.last_sync_status == "succeeded"
        assert await session.scalar(select(User.id).where(User.email == refused_email)) is None
        linked = await session.scalar(
            select(func.count()).select_from(IdentityLink).where(IdentityLink.source_id == source_id)
        )
        assert linked == 1
    finally:
        await session.rollback()
        await session.execute(delete(IdentityLink).where(IdentityLink.source_id == source_id))
        await session.execute(delete(PeopleProfile).where(PeopleProfile.organization_id == org_id))
        await session.execute(delete(IdentitySource).where(IdentitySource.id == source_id))
        await session.commit()
