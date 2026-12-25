"""What an organization keeps, loses and learns when a member deletes their account."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import delete, select, update

from uniffy.core.audit.actions import Action
from uniffy.core.json_codec import dumps_str
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.models.integrations import IntegrationConnection
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.types import generate_id
from uniffy.domains.auth.handlers import _login_outcome_to_proto
from uniffy.domains.auth.types import AccountDeletionPending
from uniffy.domains.billing import lifecycle as billing_lifecycle
from uniffy.domains.calls.channels import CallsLifecycle
from uniffy.domains.organizations.security import SecurityOperations
from uniffy.domains.platform.directory.deletions import PlatformAccountDeletionOperations
from uniffy.domains.users.converters import deletion_preview_to_proto
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.account_deletions import (
    _OPERATOR_REASON,
    _PASSWORD,
    _deletions,
    _email,
    _login,
    _ops,
    _organization,
)
from uniffy.tests.integration.access.account_deletions import accounts as accounts
from uniffy.tests.integration.access.calls import _make_system_admin

pytestmark = pytest.mark.asyncio(loop_scope="session")

_CONNECTION = "Release bot"


@pytest_asyncio.fixture(loop_scope="session")
async def two_organizations(session, access, accounts) -> AsyncIterator[None]:
    """The member also belongs to the other organization, which its owner shares with them."""
    session.add(
        OrganizationMember(
            user_id=access.member_id,
            organization_id=access.other_org_id,
            role=OrganizationRole.MEMBER,
        )
    )
    await session.commit()
    yield


@pytest_asyncio.fixture(loop_scope="session")
async def connection(session, access, accounts) -> AsyncIterator[None]:
    session.add_all(
        IntegrationConnection(
            organization_id=access.org_id,
            provider="github",
            name=name,
            encrypted_credential="sealed",
            credential_hint="...abcd",
            created_by=created_by,
        )
        for name, created_by in ((_CONNECTION, access.member_id), ("Colleague", access.peer_id))
    )
    await session.commit()
    try:
        yield
    finally:
        await session.rollback()
        await session.execute(
            delete(IntegrationConnection).where(
                IntegrationConnection.organization_id.in_(access.org_ids)
            )
        )
        await session.commit()


async def _keep_authored_content(session, org_id: UUID, actor_user_id: UUID) -> None:
    await SecurityOperations(session).set_authored_content_erasure_allowed(
        org_id, False, actor_user_id
    )


async def _request_with_content(session, user_id: UUID):
    return await _ops(session).request_own_deletion(
        user_id,
        password=_PASSWORD,
        second_factor_code=None,
        second_factor_method=None,
        delete_authored_content=True,
    )


async def _trail(session, org_id: UUID, action: str) -> list[AuditEvent]:
    return list(
        await session.scalars(
            select(AuditEvent).where(
                AuditEvent.organization_id == org_id, AuditEvent.action == action
            )
        )
    )


class TestPreview:
    async def test_it_names_what_stays_behind_in_each_organization(
        self, session, access, two_organizations, connection
    ) -> None:
        await _keep_authored_content(session, access.org_id, access.owner_id)

        preview = deletion_preview_to_proto(await _ops(session).preview(access.member_id))

        by_id = {item.organization_id: item for item in preview.organizations}
        keeping, other = by_id[str(access.org_id)], by_id[str(access.other_org_id)]
        assert keeping.authored_content_kept is True
        assert list(keeping.integration_connections) == [_CONNECTION]
        assert other.authored_content_kept is False
        assert list(other.integration_connections) == []

    async def test_an_organization_that_goes_with_the_account_keeps_nothing(
        self, session, access, accounts
    ) -> None:
        await _keep_authored_content(session, access.other_org_id, access.outsider_id)

        (item,) = (await _ops(session).preview(access.outsider_id)).organizations

        assert item.authored_content_kept is False

    async def test_organizations_the_person_left_are_named_while_they_exist(
        self, session, access, accounts
    ) -> None:
        name = (await _organization(session, access.org_id)).name
        left = await _ops(session).preview(access.ghost_id)
        current = await _ops(session).preview(access.member_id)
        await session.execute(
            update(Organization)
            .where(Organization.id == access.org_id)
            .values(deleted_at=datetime.now(UTC))
        )
        await session.commit()
        deleted = await _ops(session).preview(access.ghost_id)

        assert list(deletion_preview_to_proto(left).former_organization_names) == [name]
        assert current.former_organization_names == []
        assert deleted.former_organization_names == []


class TestOrganizationTrail:
    async def test_every_organization_learns_only_what_concerns_it(
        self, session, access, two_organizations, connection
    ) -> None:
        await _keep_authored_content(session, access.org_id, access.owner_id)

        deletion = await _request_with_content(session, access.member_id)

        (kept,) = await _trail(session, access.org_id, Action.USER_DELETION_REQUESTED)
        (other,) = await _trail(session, access.other_org_id, Action.USER_DELETION_REQUESTED)
        assert kept.details == {
            "scheduled_for": deletion.scheduled_for.isoformat(),
            "delete_authored_content": False,
            "integration_connections": [_CONNECTION],
        }
        assert other.details == {
            "scheduled_for": deletion.scheduled_for.isoformat(),
            "delete_authored_content": True,
            "integration_connections": [],
        }
        assert {kept.resource_id, other.resource_id} == {access.member_id}
        assert kept.actor_user_id == access.member_id

    async def test_the_operators_reason_stays_out_of_the_organizations_log(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        platform = PlatformAccountDeletionOperations(session, CallsLifecycle(open_session))

        await platform.schedule_user_deletion(
            user_id=access.admin_id,
            target_user_id=access.member_id,
            reason=_OPERATOR_REASON,
            skip_grace=False,
            delete_authored_content=False,
        )
        await platform.cancel_user_deletion(
            user_id=access.admin_id, target_user_id=access.member_id, reason=_OPERATOR_REASON
        )

        for action in (Action.USER_DELETION_REQUESTED, Action.USER_DELETION_CANCELLED):
            (event,) = await _trail(session, access.org_id, action)
            assert event.actor_user_id == access.admin_id
            assert _OPERATOR_REASON not in dumps_str(event.details)

    async def test_a_cancellation_reaches_restored_organizations_and_not_ended_memberships(
        self, session, access, two_organizations
    ) -> None:
        await _request_with_content(session, access.member_id)
        await session.execute(
            update(OrganizationMember)
            .where(
                OrganizationMember.user_id == access.member_id,
                OrganizationMember.organization_id == access.other_org_id,
            )
            .values(is_active=False)
        )
        await session.commit()

        await _ops(session).cancel(
            access.member_id, actor_user_id=access.member_id, by_operator=False
        )

        (event,) = await _trail(session, access.org_id, Action.USER_DELETION_CANCELLED)
        assert event.details["delete_authored_content"] is True
        assert await _trail(session, access.other_org_id, Action.USER_DELETION_CANCELLED) == []

    async def test_an_organization_deleted_and_restored_with_the_account_has_both_events(
        self, session, access, accounts
    ) -> None:
        await _request_with_content(session, access.outsider_id)
        await _ops(session).cancel(
            access.outsider_id, actor_user_id=access.outsider_id, by_operator=False
        )

        assert len(await _trail(session, access.other_org_id, Action.USER_DELETION_REQUESTED)) == 1
        assert len(await _trail(session, access.other_org_id, Action.USER_DELETION_CANCELLED)) == 1


class TestPaidPlan:
    @pytest_asyncio.fixture(loop_scope="session", autouse=True)
    async def subscriptions(self, session, access, accounts, monkeypatch) -> AsyncIterator[None]:
        """Both organizations pay. Jobs queue where no worker reads, so none reaches Stripe."""
        monkeypatch.setattr(billing_lifecycle, "billing_enabled", lambda: True)
        await session.execute(
            delete(BillingAccount).where(BillingAccount.organization_id.in_(access.org_ids))
        )
        session.add_all(
            BillingAccount(
                organization_id=org_id,
                plan=BillingPlan.TEAM,
                status=BillingStatus.ACTIVE,
                stripe_subscription_id=f"sub_test_{generate_id().hex}",
            )
            for org_id in access.org_ids
        )
        await session.commit()
        yield

    async def test_only_an_organization_deleted_with_the_account_loses_its_plan(
        self, session, access
    ) -> None:
        sole_owner = deletion_preview_to_proto(await _ops(session).preview(access.outsider_id))
        member = deletion_preview_to_proto(await _ops(session).preview(access.member_id))

        assert [item.paid_plan_ends for item in sole_owner.organizations] == [True]
        assert [item.paid_plan_ends for item in member.organizations] == [False]

    async def test_signing_in_during_the_grace_period_says_that_a_plan_ended(
        self, session, access
    ) -> None:
        await _request_with_content(session, access.outsider_id)
        await _request_with_content(session, access.member_id)

        ended = await _login(session).authenticate(
            await _email(session, access.outsider_id), _PASSWORD
        )
        kept = await _login(session).authenticate(await _email(session, access.member_id), _PASSWORD)

        (deletion,) = await _deletions(session, access.outsider_id)
        assert deletion.ended_paid_plan is True
        assert isinstance(ended, AccountDeletionPending) and ended.paid_plan_ended is True
        assert isinstance(kept, AccountDeletionPending) and kept.paid_plan_ended is False
        offered = _login_outcome_to_proto(ended).result
        assert offered is not None and offered.value.paid_plan_ended is True

    async def test_without_billing_no_plan_ends(self, session, access, monkeypatch) -> None:
        monkeypatch.setattr(billing_lifecycle, "billing_enabled", lambda: False)

        (item,) = (await _ops(session).preview(access.outsider_id)).organizations
        deletion = await _request_with_content(session, access.outsider_id)

        assert item.paid_plan_ends is False
        assert deletion.ended_paid_plan is False
