"""An operator hands over an organization whose owner cannot do it, on real rows."""

import asyncio
from datetime import UTC, datetime
from unittest.mock import MagicMock
from uuid import UUID

import pytest
from sqlalchemy import select, update
from uniffy_proto.superadmin.v1.system_directory_pb import TransferOrganizationOwnershipRequest

from uniffy.core.audit.actions import Action
from uniffy.core.errors import NotFoundError, PermissionDeniedError, ValidationError
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.login.account_deletion import AccountDeletionStatus
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.domains.auth.errors import ReauthenticationFailedError
from uniffy.domains.calls.channels import CallsLifecycle
from uniffy.domains.organizations import lifecycle
from uniffy.domains.organizations.lifecycle import (
    enqueue_ownership_received_email,
    transfer_ownership,
)
from uniffy.domains.platform.directory import handlers as directory_handlers
from uniffy.domains.platform.directory.deletions import PlatformAccountDeletionOperations
from uniffy.domains.platform.directory.ownership import PlatformOwnershipOperations
from uniffy.domains.platform.directory.service import SystemOrganizationsServiceImpl
from uniffy.domains.users.deletion.errors import OrganizationOwnershipBlocksDeletionError
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.account_deletions import (
    _OPERATOR_REASON,
    _PASSWORD,
    _deletions,
    _email,
)
from uniffy.tests.integration.access.account_deletions import accounts as accounts
from uniffy.tests.integration.access.calls import _make_system_admin

pytestmark = pytest.mark.asyncio(loop_scope="session")

_LOCK_WAIT_SECONDS = 1
_TIMEOUT_SECONDS = 10
_MAIL_TEMPLATE = "platform/org_ownership_received"


async def _transfer(
    session, access, *, to: UUID, password: str = _PASSWORD, reason: str = _OPERATOR_REASON
):
    """The outsider is the operator here: someone who never belonged to the organization."""
    return await PlatformOwnershipOperations(
        session, CallsLifecycle(open_session)
    ).transfer_organization_ownership(
        user_id=access.outsider_id,
        organization_id=access.org_id,
        new_owner_user_id=to,
        reason=reason,
        password=password,
    )


async def _roles(session, org_id: UUID) -> dict[UUID, OrganizationRole]:
    rows = await session.execute(
        select(OrganizationMember.user_id, OrganizationMember.role).where(
            OrganizationMember.organization_id == org_id
        )
    )
    return {user_id: role for user_id, role in rows}


async def _set_organization(session, org_id: UUID, **values: object) -> None:
    await session.execute(update(Organization).where(Organization.id == org_id).values(**values))
    await session.commit()


async def _transfers(session, org_id: UUID) -> list[AuditEvent]:
    return list(
        await session.scalars(
            select(AuditEvent).where(
                AuditEvent.organization_id == org_id,
                AuditEvent.action == Action.ORGANIZATION_OWNERSHIP_TRANSFERRED,
            )
        )
    )


@pytest.fixture
def after_commit(accounts, monkeypatch) -> list[tuple[str, object]]:
    calls: list[tuple[str, object]] = []

    async def record_mail(ref, email, template, context, **kwargs: object) -> None:
        calls.append((template, email))

    async def record_contact(session, organization_id: UUID) -> None:
        calls.append(("billing_contact", organization_id))

    monkeypatch.setattr(lifecycle, "enqueue_job", record_mail)
    monkeypatch.setattr(lifecycle, "queue_billing_contact_sync", record_contact)
    return calls


class TestTransfer:
    async def test_a_suspended_organization_gets_a_new_owner_and_a_record_of_who_did_it(
        self, session, access, after_commit
    ) -> None:
        await _make_system_admin(session, access.outsider_id)
        await _set_organization(session, access.org_id, is_suspended=True)
        before = await _roles(session, access.org_id)

        detail = await _transfer(session, access, to=access.member_id)

        assert await _roles(session, access.org_id) == before | {
            access.owner_id: OrganizationRole.ADMIN,
            access.member_id: OrganizationRole.OWNER,
        }
        assert access.outsider_id not in before
        assert [owner.user_id for owner in detail.owners] == [access.member_id]
        assert detail.summary.is_suspended is True
        (event,) = await _transfers(session, access.org_id)
        assert event.actor_user_id == access.outsider_id
        assert event.details == {
            "previous_owner_user_id": str(access.owner_id),
            "new_owner_user_id": str(access.member_id),
            "by_operator": True,
            "reason": _OPERATOR_REASON,
        }
        assert after_commit == [
            (_MAIL_TEMPLATE, await _email(session, access.member_id)),
            ("billing_contact", access.org_id),
        ]

    async def test_every_owner_steps_back_with_an_event_of_their_own(
        self, session, access, after_commit
    ) -> None:
        await _make_system_admin(session, access.outsider_id)
        await session.execute(
            update(OrganizationMember)
            .where(
                OrganizationMember.organization_id == access.org_id,
                OrganizationMember.user_id == access.admin_id,
            )
            .values(role=OrganizationRole.OWNER)
        )
        await session.commit()

        detail = await _transfer(session, access, to=access.member_id)

        assert [owner.user_id for owner in detail.owners] == [access.member_id]
        assert {
            event.details["previous_owner_user_id"]
            for event in await _transfers(session, access.org_id)
        } == {str(access.owner_id), str(access.admin_id)}

    async def test_an_owner_who_cannot_sign_in_is_deleted_after_the_transfer(
        self, session, access, after_commit
    ) -> None:
        await _make_system_admin(session, access.outsider_id)
        await _set_organization(session, access.org_id, is_suspended=True)
        deletions = PlatformAccountDeletionOperations(session, CallsLifecycle(open_session))
        request = {
            "user_id": access.outsider_id,
            "target_user_id": access.owner_id,
            "reason": _OPERATOR_REASON,
            "skip_grace": False,
            "delete_authored_content": False,
        }
        with pytest.raises(OrganizationOwnershipBlocksDeletionError):
            await deletions.schedule_user_deletion(**request)
        await session.rollback()

        await _transfer(session, access, to=access.admin_id)
        await deletions.schedule_user_deletion(**request)

        (deletion,) = await _deletions(session, access.owner_id)
        assert deletion.status is AccountDeletionStatus.PENDING
        assert deletion.deleted_organization_ids == []

    async def test_the_operator_service_transfers(
        self, session, access, after_commit, monkeypatch
    ) -> None:
        await _make_system_admin(session, access.outsider_id)
        monkeypatch.setattr(directory_handlers, "current_user_id", lambda: access.outsider_id)

        response = await SystemOrganizationsServiceImpl(
            MagicMock(), CallsLifecycle(open_session)
        ).transfer_organization_ownership(
            TransferOrganizationOwnershipRequest(
                organization_id=str(access.org_id),
                new_owner_user_id=str(access.peer_id),
                reason=_OPERATOR_REASON,
                password=_PASSWORD,
            ),
            MagicMock(),
        )

        assert [owner.user_id for owner in response.organization.owners] == [str(access.peer_id)]

    async def test_a_queue_that_refuses_the_mail_does_not_undo_the_transfer(
        self, session, access, after_commit, monkeypatch
    ) -> None:
        async def refuse(*args: object, **kwargs: object) -> None:
            raise ConnectionError("queue unavailable")

        monkeypatch.setattr(lifecycle, "enqueue_job", refuse)
        await _make_system_admin(session, access.outsider_id)

        await _transfer(session, access, to=access.member_id)
        queued = await enqueue_ownership_received_email(
            session, org_id=access.org_id, new_owner_user_id=access.member_id
        )

        assert (await _roles(session, access.org_id))[access.member_id] is OrganizationRole.OWNER
        assert queued is False

    async def test_a_transfer_in_progress_does_not_leave_two_owners(
        self, session, access, after_commit
    ) -> None:
        await _make_system_admin(session, access.outsider_id)
        async with open_session() as handing_over, open_session() as operating:
            commit, resume = handing_over.commit, asyncio.Event()

            async def commit_later() -> None:
                await resume.wait()
                await commit()

            handing_over.commit = commit_later
            by_owner = asyncio.create_task(
                transfer_ownership(
                    handing_over,
                    owner_user_id=access.owner_id,
                    org_id=access.org_id,
                    new_owner_user_id=access.admin_id,
                )
            )
            await asyncio.sleep(_LOCK_WAIT_SECONDS)
            by_operator = asyncio.create_task(_transfer(operating, access, to=access.member_id))
            await asyncio.sleep(_LOCK_WAIT_SECONDS)
            resume.set()
            await asyncio.wait_for(asyncio.gather(by_owner, by_operator), _TIMEOUT_SECONDS)

        owners = [
            user_id
            for user_id, role in (await _roles(session, access.org_id)).items()
            if role is OrganizationRole.OWNER
        ]
        assert owners == [access.member_id]


class TestRefusals:
    async def _refused(self, session, access, error: type[Exception], **request) -> None:
        before = await _roles(session, access.org_id)
        with pytest.raises(error):
            await _transfer(session, access, **request)
        await session.rollback()
        assert await _roles(session, access.org_id) == before
        assert await _transfers(session, access.org_id) == []

    async def test_only_a_system_admin_who_proves_the_password_with_a_reason(
        self, session, access, after_commit
    ) -> None:
        await self._refused(session, access, PermissionDeniedError, to=access.member_id)
        await _make_system_admin(session, access.outsider_id)
        await self._refused(
            session, access, ReauthenticationFailedError, to=access.member_id, password="wrong"
        )
        await self._refused(session, access, ValidationError, to=access.member_id, reason=" ")
        assert after_commit == []

    async def test_the_operator_cannot_become_the_owner(self, session, access, after_commit) -> None:
        await _make_system_admin(session, access.outsider_id)
        session.add(OrganizationMember(user_id=access.outsider_id, organization_id=access.org_id))
        await session.commit()

        await self._refused(session, access, PermissionDeniedError, to=access.outsider_id)

    async def test_the_target_must_be_an_active_member_with_an_active_account(
        self, session, access, after_commit
    ) -> None:
        await _make_system_admin(session, access.outsider_id)
        await self._refused(session, access, NotFoundError, to=access.ghost_id)
        await self._refused(session, access, ValidationError, to=access.owner_id)
        await session.execute(update(User).where(User.id == access.peer_id).values(is_active=False))
        await session.commit()
        await self._refused(session, access, PermissionDeniedError, to=access.peer_id)

    async def test_a_deleted_organization_is_not_handed_over(
        self, session, access, after_commit
    ) -> None:
        await _make_system_admin(session, access.outsider_id)
        await _set_organization(session, access.org_id, deleted_at=datetime.now(UTC))

        await self._refused(session, access, ValidationError, to=access.member_id)


async def test_the_owners_own_transfer_updates_the_billing_contact(
    session, access, after_commit
) -> None:
    await transfer_ownership(
        session,
        owner_user_id=access.owner_id,
        org_id=access.org_id,
        new_owner_user_id=access.admin_id,
    )

    assert after_commit == [("billing_contact", access.org_id)]
