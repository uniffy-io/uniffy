"""Billing writes the generic caps inside the caller's transaction, against PostgreSQL."""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.exc import DBAPIError

from uniffy.core.errors import MemberLimitReachedError
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.models.files.storage_quota import StorageQuota
from uniffy.core.models.login.invitation import Invitation
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.types import generate_id
from uniffy.domains.billing.accounts import stage_billing_account
from uniffy.domains.billing.catalog import GIB
from uniffy.domains.billing.entitlements import (
    EntitlementSource,
    account_entitlement,
    entitlement_for,
    resolve_entitlement,
    stage_billing_caps,
)
from uniffy.domains.billing.jobs import subscription
from uniffy.domains.billing.sync import SyncSource, stage_subscription
from uniffy.domains.billing.terms import load_terms_book
from uniffy.domains.organizations.caps import count_pending_invitations
from uniffy.domains.organizations.operations import OrganizationOperations
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.internal.database.conftest import seed_env, teardown_env

pytestmark = [pytest.mark.asyncio(loop_scope="session"), pytest.mark.usefixtures("billing_on")]


@pytest_asyncio.fixture(loop_scope="session")
async def billing_env(session):
    seeded = await seed_env(session)
    try:
        yield seeded
    finally:
        await session.rollback()
        for model in (BillingAccount, StorageQuota, Invitation):
            await session.execute(delete(model).where(model.organization_id == seeded.org_id))
        # The platform half of a billing audit pair has no organization to cascade from.
        await session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))
        await session.execute(
            delete(AuditEvent).where(
                AuditEvent.organization_id.is_(None), AuditEvent.resource_id == seeded.org_id
            )
        )
        await session.commit()
        await teardown_env(session, seeded)


def _invitation(org_id, inviter_id, *, expires_in: timedelta) -> Invitation:
    return Invitation(
        organization_id=org_id,
        email=f"invitee-{generate_id().hex[-12:]}@test.local",
        role=OrganizationRole.MEMBER,
        invited_by_user_id=inviter_id,
        token_hash=generate_id().hex + generate_id().hex,
        expires_at=datetime.now(UTC) + expires_in,
    )


async def test_the_account_row_is_created_once_and_locked(session, billing_env) -> None:
    first = await stage_billing_account(session, billing_env.org_id)
    second = await stage_billing_account(session, billing_env.org_id)
    await session.commit()

    assert first.id == second.id
    assert first.plan is BillingPlan.FREE
    assert first.status is BillingStatus.NONE
    count = await session.scalar(
        select(func.count())
        .select_from(BillingAccount)
        .where(BillingAccount.organization_id == billing_env.org_id)
    )
    assert count == 1


async def test_caps_follow_the_entitlement_and_commit_with_the_caller(session, billing_env) -> None:
    book = await load_terms_book(session)
    team = entitlement_for(book, BillingPlan.TEAM, 6, EntitlementSource.SUBSCRIPTION)
    account = await stage_billing_account(session, billing_env.org_id)
    await stage_billing_caps(session, account, team)
    await session.commit()

    org = await session.get(Organization, billing_env.org_id, populate_existing=True)
    quota = await session.scalar(
        select(StorageQuota)
        .where(StorageQuota.organization_id == billing_env.org_id)
        .execution_options(populate_existing=True)
    )
    assert (org.plan, org.max_members) == ("team", 6)
    assert (quota.org_quota_bytes, quota.enforce) == (6 * 250 * GIB, True)

    quota.default_user_quota_bytes = 3 * GIB
    quota.enforce = False
    await session.commit()

    free = resolve_entitlement(book, None, datetime.now(UTC))
    account = await stage_billing_account(session, billing_env.org_id)
    await stage_billing_caps(session, account, free)
    await session.rollback()
    quota = await session.scalar(
        select(StorageQuota)
        .where(StorageQuota.organization_id == billing_env.org_id)
        .execution_options(populate_existing=True)
    )
    assert quota.org_quota_bytes == 6 * 250 * GIB, "a rolled back caller leaves the caps alone"
    account = await stage_billing_account(session, billing_env.org_id)
    assert account.applied_storage_quota_bytes == 6 * 250 * GIB

    await stage_billing_caps(session, account, free)
    await session.commit()
    org = await session.get(Organization, billing_env.org_id, populate_existing=True)
    quota = await session.scalar(
        select(StorageQuota)
        .where(StorageQuota.organization_id == billing_env.org_id)
        .execution_options(populate_existing=True)
    )
    assert (org.plan, org.max_members) == ("free", 5)
    assert (quota.org_quota_bytes, quota.enforce) == (10 * GIB, True)
    assert quota.default_user_quota_bytes == 3 * GIB


async def test_pending_invitations_take_places_until_they_lapse(session, billing_env) -> None:
    org = await session.get(Organization, billing_env.org_id)
    org.max_members = 3
    pending = _invitation(billing_env.org_id, billing_env.admin_id, expires_in=timedelta(days=1))
    lapsed = _invitation(billing_env.org_id, billing_env.admin_id, expires_in=-timedelta(days=1))
    pending_id = pending.id
    session.add_all([pending, lapsed])
    await session.commit()

    with pytest.raises(MemberLimitReachedError):
        await OrganizationOperations(session).require_invite_capacity(billing_env.org_id)
    await session.rollback()

    pending = await session.get(Invitation, pending_id)
    pending.revoked_at = datetime.now(UTC)
    await session.commit()

    await OrganizationOperations(session).require_invite_capacity(billing_env.org_id)
    await session.rollback()


def _subscription(subscription_id: str, customer_id: str | None, seats: int) -> dict[str, Any]:
    period_end = int((datetime.now(UTC) + timedelta(days=30)).timestamp())
    return {
        "id": subscription_id,
        "customer": customer_id,
        "status": "active",
        "cancel_at_period_end": False,
        "cancel_at": None,
        "items": {
            "data": [
                {
                    "id": f"si_{subscription_id}",
                    "quantity": seats,
                    "price": {"id": "price_team", "lookup_key": "uniffy_team_monthly"},
                    "current_period_end": period_end,
                }
            ]
        },
    }


async def _subscribed_account(session, org_id) -> str:
    """A customer on the account, and the id its subscription will carry."""
    suffix = generate_id().hex[-12:]
    account = await stage_billing_account(session, org_id)
    account.stripe_customer_id = f"cus_itcaps{suffix}"
    await session.commit()
    return f"sub_itcaps{suffix}"


async def _apply_seats(session, org_id, subscription_id: str, seats: int) -> None:
    account = await stage_billing_account(session, org_id)
    await stage_subscription(
        session,
        account,
        _subscription(subscription_id, account.stripe_customer_id, seats),
        datetime.now(UTC),
        source=SyncSource.WEBHOOK,
    )
    await session.commit()


async def _caps(session, org_id) -> tuple[str, int | None, int | None]:
    org = await session.get(Organization, org_id, populate_existing=True)
    quota = await session.scalar(
        select(StorageQuota)
        .where(StorageQuota.organization_id == org_id)
        .execution_options(populate_existing=True)
    )
    return org.plan, org.max_members, quota.org_quota_bytes


async def test_a_quota_the_admin_lowered_survives_seat_changes(session, billing_env) -> None:
    org_id = billing_env.org_id
    subscription_id = await _subscribed_account(session, org_id)
    await _apply_seats(session, org_id, subscription_id, 10)
    assert await _caps(session, org_id) == ("team", 10, 10 * 250 * GIB)

    await session.execute(
        update(StorageQuota)
        .where(StorageQuota.organization_id == org_id)
        .values(org_quota_bytes=2000 * GIB)
    )
    await session.commit()

    await _apply_seats(session, org_id, subscription_id, 11)
    assert await _caps(session, org_id) == ("team", 11, 2000 * GIB), "below the old cap, it stays"

    await _apply_seats(session, org_id, subscription_id, 6)
    assert await _caps(session, org_id) == ("team", 6, 6 * 250 * GIB), "clamped to a lower cap"

    await _apply_seats(session, org_id, subscription_id, 8)
    assert await _caps(session, org_id) == ("team", 8, 8 * 250 * GIB), "at the old cap, it follows"


async def test_seats_paid_beyond_a_comp_raise_the_caps(session, billing_env) -> None:
    org_id = billing_env.org_id
    subscription_id = await _subscribed_account(session, org_id)
    account = await stage_billing_account(session, org_id)
    account.comp_plan = BillingPlan.TEAM
    account.comp_seats = 10
    await stage_billing_caps(
        session, account, await account_entitlement(session, account, datetime.now(UTC))
    )
    await session.commit()
    assert await _caps(session, org_id) == ("team", 10, 10 * 250 * GIB)

    await _apply_seats(session, org_id, subscription_id, 25)
    assert await _caps(session, org_id) == ("team", 25, 25 * 250 * GIB)

    # A five seat Business comp lends its label; the paid seats keep the larger caps.
    account = await stage_billing_account(session, org_id)
    account.comp_plan = BillingPlan.BUSINESS
    account.comp_seats = 5
    await stage_billing_caps(
        session, account, await account_entitlement(session, account, datetime.now(UTC))
    )
    await session.commit()
    assert await _caps(session, org_id) == ("business", 25, 25 * 250 * GIB)


async def test_a_sync_replaces_caps_older_terms_wrote(session, billing_env) -> None:
    """New terms move the entitlement with no Stripe change, so the next sync must write the
    caps even though the entitlement before and after it is the same.
    """
    org_id = billing_env.org_id
    subscription_id = await _subscribed_account(session, org_id)
    await _apply_seats(session, org_id, subscription_id, 2)
    # What older terms whose Team floor sat below two seats wrote for a two seat subscription.
    await session.execute(
        update(Organization).where(Organization.id == org_id).values(max_members=2)
    )
    await session.execute(
        update(StorageQuota)
        .where(StorageQuota.organization_id == org_id)
        .values(org_quota_bytes=2 * 250 * GIB)
    )
    await session.commit()

    await _apply_seats(session, org_id, subscription_id, 5)

    # The quota sits below the previous cap, so it reads as the admin's own and stays.
    assert await _caps(session, org_id) == ("team", 5, 2 * 250 * GIB)
    await _apply_seats(session, org_id, subscription_id, 5)
    assert await _caps(session, org_id) == ("team", 5, 2 * 250 * GIB)


async def test_open_invitations_hold_seats_only_for_people_not_in_yet(session, billing_env) -> None:
    org_id = billing_env.org_id
    suffix = generate_id().hex[-12:]
    joiner = User(
        email=f"itdb-joiner-{suffix}@test.local",
        username=f"itdb-joiner-{suffix}",
        hashed_password="x",
    )
    stranger = User(
        email=f"itdb-stranger-{suffix}@test.local",
        username=f"itdb-stranger-{suffix}",
        hashed_password="x",
    )
    session.add_all([joiner, stranger])
    await session.flush()
    member_email = await session.scalar(select(User.email).where(User.id == billing_env.member_id))
    for email in (member_email, joiner.email):
        invitation = _invitation(org_id, billing_env.admin_id, expires_in=timedelta(days=1))
        invitation.email = email
        session.add(invitation)
    org = await session.get(Organization, org_id)
    org.max_members = 4
    await session.flush()
    operations = OrganizationOperations(session)

    # The member already holds a seat, so only the joiner's invitation takes one.
    assert await count_pending_invitations(session, org_id) == 1
    await operations.require_invite_capacity(org_id)

    org.max_members = 3
    with pytest.raises(MemberLimitReachedError):
        await operations.stage_member(stranger.id, org_id)
    staged = await operations.stage_member(joiner.id, org_id)
    assert staged.membership.is_active
    await session.rollback()


async def test_a_seat_decrease_holds_invites_back_but_not_rows_that_reference_the_org(
    session, billing_env
) -> None:
    await subscription._hold_organization(session, billing_env.org_id)
    try:
        async with open_session() as other:
            await other.execute(text("SET LOCAL lock_timeout = '300ms'"))
            with pytest.raises(DBAPIError) as waited:
                await OrganizationOperations(other).require_invite_capacity(billing_env.org_id)
            assert "lock timeout" in str(waited.value.orig)
            await other.rollback()

            # Every foreign key insert into the organization takes this lock.
            await other.execute(text("SET LOCAL lock_timeout = '300ms'"))
            held = await other.scalar(
                select(Organization.id)
                .where(Organization.id == billing_env.org_id)
                .with_for_update(read=True, key_share=True)
            )
            assert held == billing_env.org_id
            await other.rollback()
    finally:
        await session.rollback()

    # Once the seat change commits or rolls back, the invite goes through.
    async with open_session() as other:
        await OrganizationOperations(other).require_invite_capacity(billing_env.org_id)
        await other.rollback()
