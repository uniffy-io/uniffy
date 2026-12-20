"""A directory sync leaves an account that is being deleted alone, against PostgreSQL."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import ClassVar
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import delete, select, update

from uniffy.core.models.login.account_deletion import AccountDeletion, AccountDeletionStatus
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.login.user import User
from uniffy.core.models.people.identity import IdentityLink, IdentitySource, IdentitySourceKind
from uniffy.core.models.people.profile import PeopleProfile
from uniffy.core.search import SearchIndexer
from uniffy.core.types import SubjectType
from uniffy.domains.directory.sync.base import DirectorySyncProvider, LdapSourceConfig
from uniffy.domains.directory.sync.reconcile import run_full_sync
from uniffy.domains.directory.sync.types import DirectoryGroup, DirectoryUser, SourceCapabilities

pytestmark = pytest.mark.asyncio(loop_scope="session")

_EXTERNAL_ID = "ext-leaving"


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


async def _seed(session, org_id, member_id, *, membership_active: bool):
    email = await session.scalar(select(User.email).where(User.id == member_id))
    source = IdentitySource(organization_id=org_id, kind=IdentitySourceKind.LDAP, name="itdb feed")
    session.add(source)
    await session.flush()
    session.add(
        IdentityLink(
            organization_id=org_id,
            source_id=source.id,
            subject_type=SubjectType.USER,
            subject_id=member_id,
            external_id=_EXTERNAL_ID,
        )
    )
    now = datetime.now(UTC)
    session.add(
        AccountDeletion(
            user_id=member_id,
            status=AccountDeletionStatus.PENDING,
            requested_by_user_id=member_id,
            requested_at=now,
            scheduled_for=now + timedelta(days=14),
        )
    )
    await session.execute(update(User).where(User.id == member_id).values(is_active=False))
    await session.execute(
        update(OrganizationMember)
        .where(OrganizationMember.user_id == member_id, OrganizationMember.organization_id == org_id)
        .values(is_active=membership_active)
    )
    await session.commit()
    return source, email


async def _membership_active(session, org_id, member_id) -> bool | None:
    return await session.scalar(
        select(OrganizationMember.is_active)
        .where(
            OrganizationMember.user_id == member_id,
            OrganizationMember.organization_id == org_id,
        )
        .execution_options(populate_existing=True)
    )


async def _cleanup(session, org_id, member_id, source_id) -> None:
    await session.rollback()
    await session.execute(delete(AccountDeletion).where(AccountDeletion.user_id == member_id))
    await session.execute(update(User).where(User.id == member_id).values(is_active=True))
    await session.execute(
        update(OrganizationMember)
        .where(OrganizationMember.user_id == member_id, OrganizationMember.organization_id == org_id)
        .values(is_active=True)
    )
    await session.execute(delete(IdentityLink).where(IdentityLink.source_id == source_id))
    await session.execute(delete(PeopleProfile).where(PeopleProfile.organization_id == org_id))
    await session.execute(delete(IdentitySource).where(IdentitySource.id == source_id))
    await session.commit()


async def test_a_listed_account_awaiting_erasure_keeps_its_membership(
    session, env, search_indexer: SearchIndexer
) -> None:
    """Skipping the record must not read as the directory dropping the person."""
    org_id, member_id = env.org_id, env.member_id
    source, email = await _seed(session, org_id, member_id, membership_active=True)
    source_id = source.id
    feed = _Feed([DirectoryUser(external_id=_EXTERNAL_ID, user_name="member", email=email)])
    try:
        report = await run_full_sync(session, source, feed, search_indexer, AsyncMock())

        # Unseen, the member would be a deprovision candidate, and one of two trips the abort.
        assert (report.users_skipped, report.users_deprovisioned, report.aborted) == (1, 0, False)
        assert await _membership_active(session, org_id, member_id) is True
    finally:
        await _cleanup(session, org_id, member_id, source_id)


async def test_a_linked_account_awaiting_erasure_keeps_its_ended_membership(
    session, env, search_indexer: SearchIndexer
) -> None:
    """The person left during their grace period; the directory must not put them back."""
    org_id, member_id = env.org_id, env.member_id
    source, email = await _seed(session, org_id, member_id, membership_active=False)
    source_id = source.id
    feed = _Feed([DirectoryUser(external_id=_EXTERNAL_ID, user_name="member", email=email)])
    try:
        report = await run_full_sync(session, source, feed, search_indexer, AsyncMock())

        assert (report.users_skipped, report.users_updated, report.users_created) == (1, 0, 0)
        assert await _membership_active(session, org_id, member_id) is False
    finally:
        await _cleanup(session, org_id, member_id, source_id)
