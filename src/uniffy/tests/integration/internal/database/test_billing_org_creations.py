"""The lifetime Free organization limit against PostgreSQL: counting, release, purge survival,
concurrent creation and the operator backfill.
"""

import asyncio
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.agents.agent import Agent
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.billing import BillingAccount, BillingOrgCreation, BillingPlan
from uniffy.core.models.crypto.org_encryption_key import OrgEncryptionKey
from uniffy.core.models.files.saved_filter import SavedFileFilter
from uniffy.core.models.files.storage_quota import StorageQuota
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.user import User
from uniffy.core.models.people.identity import IdentitySource
from uniffy.core.models.tags.saved_filter import SavedTagFilter
from uniffy.core.search import SearchIndexer
from uniffy.core.types import generate_id
from uniffy.domains.billing.accounts import stage_billing_account
from uniffy.domains.billing.backfill import backfill_org_creation, find_missing_org_creations
from uniffy.domains.billing.config import API_KEY_ENV, WEBHOOK_SECRET_ENV, reset_billing_config
from uniffy.domains.billing.entitlements import (
    EntitlementSource,
    entitlement_for,
    resolve_entitlement,
    stage_billing_caps,
)
from uniffy.domains.billing.errors import BillingFreeOrgLimitError
from uniffy.domains.billing.terms import load_terms_book
from uniffy.domains.organizations.creation import create_organization_for_user
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.conftest import teardown_organizations

pytestmark = [pytest.mark.asyncio(loop_scope="session"), pytest.mark.usefixtures("billing_on")]


@dataclass
class Tracked:
    org_ids: list[UUID] = field(default_factory=list)
    user_ids: list[UUID] = field(default_factory=list)


@pytest.fixture(autouse=True)
def creation_allowed() -> Iterator[None]:
    """The deployment creation policy is another gate; these cases test the Free limit."""
    with patch(
        "uniffy.domains.organizations.creation.user_can_create_organization",
        AsyncMock(return_value=True),
    ):
        yield


@pytest_asyncio.fixture(loop_scope="session")
async def tracked(session: AsyncSession) -> AsyncIterator[Tracked]:
    rows = Tracked()
    try:
        yield rows
    finally:
        await _purge(session, rows.org_ids)
        await session.rollback()
        await session.execute(
            delete(BillingOrgCreation).where(BillingOrgCreation.user_id.in_(rows.user_ids))
        )
        await session.commit()
        await teardown_organizations(session, [], rows.user_ids)


async def _purge(session: AsyncSession, org_ids: list[UUID]) -> None:
    """Removes organizations and every row creation gave them, as the 30 day purge does."""
    if not org_ids:
        return
    await session.rollback()
    for model in (
        Agent,
        SavedFileFilter,
        SavedTagFilter,
        IdentitySource,
        OrgEncryptionKey,
        StorageQuota,
        BillingAccount,
    ):
        await session.execute(delete(model).where(model.organization_id.in_(org_ids)))
    # The platform half of a billing audit pair has no organization to cascade from.
    await session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))
    await session.execute(
        delete(AuditEvent).where(
            AuditEvent.organization_id.is_(None), AuditEvent.resource_id.in_(org_ids)
        )
    )
    await session.commit()
    await teardown_organizations(session, org_ids, [])


async def _user(session: AsyncSession, tracked: Tracked, *, operator: bool = False) -> UUID:
    suffix = generate_id().hex[-12:]
    user = User(
        email=f"free-limit-{suffix}@test.local",
        username=f"free-limit-{suffix}",
        hashed_password="x",
        is_system_admin=operator,
    )
    session.add(user)
    await session.commit()
    tracked.user_ids.append(user.id)
    return user.id


async def _create(
    session: AsyncSession, tracked: Tracked, user_id: UUID, search_indexer: SearchIndexer
) -> UUID:
    org, _ = await create_organization_for_user(
        session,
        user_id=user_id,
        name=f"Free limit {generate_id().hex[-10:]}",
        slug=None,
        search_indexer=search_indexer,
    )
    tracked.org_ids.append(org.id)
    return org.id


async def _refused(
    session: AsyncSession, tracked: Tracked, user_id: UUID, search_indexer: SearchIndexer
) -> None:
    before = await _created_by(user_id)
    with pytest.raises(BillingFreeOrgLimitError):
        await _create(session, tracked, user_id, search_indexer)
    assert await _created_by(user_id) == before, "a refused creation leaves no organization"


async def _created_by(user_id: UUID) -> int:
    async with open_session() as isolated:
        return int(
            await isolated.scalar(
                select(func.count())
                .select_from(Organization)
                .where(Organization.created_by_user_id == user_id)
            )
            or 0
        )


async def _claims(user_id: UUID) -> list[BillingOrgCreation]:
    async with open_session() as isolated:
        return list(
            (
                await isolated.execute(
                    select(BillingOrgCreation).where(BillingOrgCreation.user_id == user_id)
                )
            ).scalars()
        )


async def test_the_third_free_organization_is_refused(
    session, tracked, search_indexer: MagicMock
) -> None:
    user_id = await _user(session, tracked)
    first = await _create(session, tracked, user_id, search_indexer)
    second = await _create(session, tracked, user_id, search_indexer)

    await _refused(session, tracked, user_id, search_indexer)

    claims = await _claims(user_id)
    assert {claim.organization_id for claim in claims} == {first, second}
    assert all(claim.upgraded_at is None for claim in claims)


async def test_a_deleted_organization_still_counts(
    session, tracked, search_indexer: MagicMock
) -> None:
    user_id = await _user(session, tracked)
    first = await _create(session, tracked, user_id, search_indexer)
    await _create(session, tracked, user_id, search_indexer)

    await session.execute(
        update(Organization)
        .where(Organization.id == first)
        .values(deleted_at=datetime.now(UTC), deleted_by_user_id=user_id)
    )
    await session.commit()

    await _refused(session, tracked, user_id, search_indexer)


async def test_the_claim_outlives_the_purged_organization(
    session, tracked, search_indexer: MagicMock
) -> None:
    user_id = await _user(session, tracked)
    first = await _create(session, tracked, user_id, search_indexer)
    await _create(session, tracked, user_id, search_indexer)

    await _purge(session, [first])

    async with open_session() as isolated:
        assert await isolated.get(Organization, first) is None
    assert first in {claim.organization_id for claim in await _claims(user_id)}
    await _refused(session, tracked, user_id, search_indexer)


@pytest.mark.parametrize(
    "source", [EntitlementSource.COMP, EntitlementSource.SUBSCRIPTION], ids=["comp", "paid"]
)
async def test_a_paid_or_comp_plan_frees_the_slot_for_good(
    session, tracked, search_indexer: MagicMock, source: EntitlementSource
) -> None:
    user_id = await _user(session, tracked)
    first = await _create(session, tracked, user_id, search_indexer)
    await _create(session, tracked, user_id, search_indexer)
    upgraded = entitlement_for(await load_terms_book(session), BillingPlan.TEAM, 5, source)

    account = await stage_billing_account(session, first)
    await stage_billing_caps(session, account, upgraded)
    await session.commit()
    third = await _create(session, tracked, user_id, search_indexer)
    # The plan ends; the slot stays free.
    account = await stage_billing_account(session, first)
    await stage_billing_caps(
        session, account, resolve_entitlement(await load_terms_book(session), None, datetime.now(UTC))
    )
    await session.commit()

    released = {claim.organization_id: claim.upgraded_at for claim in await _claims(user_id)}
    assert released[first] is not None
    assert released[third] is None
    await _refused(session, tracked, user_id, search_indexer)


async def test_concurrent_creations_at_the_last_slot_yield_one_organization(
    session, tracked, search_indexer: MagicMock
) -> None:
    user_id = await _user(session, tracked)
    # A purged organization holds the first slot.
    session.add(BillingOrgCreation(organization_id=generate_id(), user_id=user_id))
    await session.commit()

    async def attempt() -> UUID | BaseException:
        async with open_session() as racing:
            try:
                return await _create(racing, tracked, user_id, search_indexer)
            except BillingFreeOrgLimitError as refused:
                return refused

    outcomes = await asyncio.gather(attempt(), attempt())

    created = [o for o in outcomes if isinstance(o, UUID)]
    refused = [o for o in outcomes if isinstance(o, BillingFreeOrgLimitError)]
    assert (len(created), len(refused)) == (1, 1)
    assert await _created_by(user_id) == 1
    assert len(await _claims(user_id)) == 2


async def test_an_operator_is_never_limited_and_leaves_no_claim(
    session, tracked, search_indexer: MagicMock
) -> None:
    operator_id = await _user(session, tracked, operator=True)

    for _ in range(3):
        await _create(session, tracked, operator_id, search_indexer)

    assert await _claims(operator_id) == []


async def test_billing_off_creates_without_a_claim(
    session, tracked, search_indexer: MagicMock, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv(API_KEY_ENV)
    monkeypatch.delenv(WEBHOOK_SECRET_ENV)
    reset_billing_config()
    user_id = await _user(session, tracked)

    for _ in range(3):
        await _create(session, tracked, user_id, search_indexer)

    assert await _claims(user_id) == []


async def _seed_organization(
    session: AsyncSession, tracked: Tracked, creator_id: UUID, **fields: object
) -> UUID:
    suffix = generate_id().hex[-12:]
    org = Organization(
        name=f"predates billing {suffix}",
        slug=f"predates-{suffix}",
        created_by_user_id=creator_id,
        **fields,
    )
    session.add(org)
    await session.commit()
    tracked.org_ids.append(org.id)
    return org.id


async def test_the_backfill_seeds_missing_rows_once(session, tracked) -> None:
    user_id = await _user(session, tracked)
    operator_id = await _user(session, tracked, operator=True)
    free = await _seed_organization(session, tracked, user_id)
    comped = await _seed_organization(session, tracked, user_id)
    session.add(BillingAccount(organization_id=comped, comp_plan=BillingPlan.TEAM, comp_seats=5))
    await session.commit()
    deleted = await _seed_organization(session, tracked, user_id, deleted_at=datetime.now(UTC))
    by_operator = await _seed_organization(session, tracked, operator_id)

    listed = {m.organization_id: m for m in await find_missing_org_creations(session)}
    assert free in listed and comped in listed
    assert deleted not in listed and by_operator not in listed
    assert (listed[free].upgraded, listed[comped].upgraded) == (False, True)

    for organization_id in (free, comped):
        async with open_session() as applying:
            assert await backfill_org_creation(applying, organization_id) is not None
        async with open_session() as replaying:
            assert await backfill_org_creation(replaying, organization_id) is None

    claims = {claim.organization_id: claim for claim in await _claims(user_id)}
    assert set(claims) == {free, comped}
    assert claims[free].upgraded_at is None
    assert claims[comped].upgraded_at is not None
    relisted = {m.organization_id for m in await find_missing_org_creations(session)}
    assert free not in relisted and comped not in relisted
