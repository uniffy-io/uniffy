"""An account ready to be deleted on real rows, shared by the account deletion suites."""

from collections.abc import AsyncIterator
from uuid import UUID

import pytest_asyncio
from sqlalchemy import delete, func, select, text, update

from uniffy.core.auth.passwords.crypto import hash_password
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.login.account_deletion import AccountDeletion
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.user import User
from uniffy.core.models.login.user_session import UserSession
from uniffy.domains.auth.operations import AuthOperations
from uniffy.domains.calls.channels import CallsLifecycle
from uniffy.domains.users.deletion.operations import AccountDeletionOperations
from uniffy.infrastructure.database import open_session

_PASSWORD = "integration-test-password-1"
_GRACE_ENV = "UNIFFY_ACCOUNT_DELETION_GRACE_DAYS"
_DEACTIVATED = "User account is deactivated"
_OPERATOR_REASON = "Requested by mail"


@pytest_asyncio.fixture(loop_scope="session")
async def accounts(session, access, monkeypatch, default_deletion_grace) -> AsyncIterator[None]:
    """Give the seeded users a real password and remove what a deletion adds beside them."""
    monkeypatch.setenv("UNIFFY_JWT_SECRET_KEY", "account-deletion-test-secret-at-least-32-bytes")
    monkeypatch.delenv(_GRACE_ENV, raising=False)
    # A request without grace queues the erasure; no worker may run it under these tests.
    monkeypatch.setattr(
        "uniffy.domains.users.deletion.operations.enqueue_job_reconnecting", _not_queued
    )
    await session.execute(
        update(User)
        .where(User.id.in_(access.user_ids))
        .values(hashed_password=await hash_password(_PASSWORD))
    )
    await session.commit()
    try:
        yield
    finally:
        await session.rollback()
        await session.execute(
            delete(AccountDeletion).where(AccountDeletion.user_id.in_(access.user_ids))
        )
        await session.execute(delete(UserSession).where(UserSession.user_id.in_(access.user_ids)))
        await session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))
        await session.execute(
            delete(AuditEvent).where(
                AuditEvent.organization_id.is_(None),
                AuditEvent.resource_id.in_(access.user_ids),
            )
        )
        await session.commit()


async def _not_queued(*args: object, **kwargs: object) -> None:
    return None


def _ops(session) -> AccountDeletionOperations:
    return AccountDeletionOperations(session, CallsLifecycle(open_session))


async def _request(session, user_id: UUID, *, password: str = _PASSWORD) -> AccountDeletion:
    return await _ops(session).request_own_deletion(
        user_id,
        password=password,
        second_factor_code=None,
        second_factor_method=None,
        delete_authored_content=False,
    )


async def _user(session, user_id: UUID) -> User:
    return (
        await session.execute(
            select(User).where(User.id == user_id).execution_options(populate_existing=True)
        )
    ).scalar_one()


async def _organization(session, org_id: UUID) -> Organization:
    return (
        await session.execute(
            select(Organization)
            .where(Organization.id == org_id)
            .execution_options(populate_existing=True)
        )
    ).scalar_one()


async def _deletions(session, user_id: UUID) -> list[AccountDeletion]:
    return list(
        (
            await session.execute(
                select(AccountDeletion)
                .where(AccountDeletion.user_id == user_id)
                .execution_options(populate_existing=True)
            )
        )
        .scalars()
        .all()
    )


async def _audit_count(session, user_id: UUID, action: str) -> int:
    """Deployment wide events only; organizations keep their own."""
    return (
        await session.execute(
            select(func.count())
            .select_from(AuditEvent)
            .where(
                AuditEvent.organization_id.is_(None),
                AuditEvent.resource_id == user_id,
                AuditEvent.action == action,
            )
        )
    ).scalar_one()


async def _email(session, user_id: UUID) -> str:
    return (await _user(session, user_id)).email


def _login(session) -> AuthOperations:
    return AuthOperations(session, CallsLifecycle(open_session))
