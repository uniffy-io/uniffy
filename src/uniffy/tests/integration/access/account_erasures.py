"""An account due for erasure on real rows, shared by the account erasure suites."""

from collections.abc import AsyncIterator, Iterator
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import delete, select, text, update

from uniffy.core.auth.passwords.crypto import hash_password
from uniffy.core.models.audit.event import AuditEvent, AuditResourceType
from uniffy.core.models.login.account_deletion import AccountDeletion
from uniffy.core.models.login.invitation import Invitation
from uniffy.core.models.login.user import User
from uniffy.core.models.login.user_session import UserSession
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.types import generate_id
from uniffy.core.users import erasure as registry
from uniffy.domains.calls.channels import CallsLifecycle
from uniffy.domains.users.deletion.operations import AccountDeletionOperations
from uniffy.domains.users.erasure.pipeline import AccountErasure
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.recording_search import recording_indexer
from uniffy.tests.integration.access.recording_storage import RecordingStorage
from uniffy.workers.erasers import register_account_erasers

PASSWORD = "integration-test-password-1"
GRACE_ENV = "UNIFFY_ACCOUNT_DELETION_GRACE_DAYS"
OUTAGE = "storage is down"
# Unique per process: these rows belong to no organization, so teardown finds them by this alone.
MAIL_MARKER_PREFIX = f"erasure-mail-{generate_id()}-"


@pytest.fixture(autouse=True)
def domain_erasers() -> Iterator[None]:
    """The pipeline runs here the way the worker runs it, with every domain eraser installed."""
    installed = dict(registry._ORGANIZATION_ERASERS)
    register_account_erasers()
    try:
        yield
    finally:
        registry._ORGANIZATION_ERASERS.clear()
        registry._ORGANIZATION_ERASERS.update(installed)


@pytest_asyncio.fixture(loop_scope="session")
async def accounts(session, access, monkeypatch, default_deletion_grace) -> AsyncIterator[None]:
    monkeypatch.setenv("UNIFFY_JWT_SECRET_KEY", "account-erasure-test-secret-at-least-32-bytes")
    monkeypatch.setenv(GRACE_ENV, "0")
    # A request without grace queues the erasure; these tests run it themselves.
    monkeypatch.setattr(
        "uniffy.domains.users.deletion.operations.enqueue_job_reconnecting", _not_queued
    )
    await session.execute(
        update(User)
        .where(User.id.in_(access.user_ids))
        .values(hashed_password=await hash_password(PASSWORD), email_verified=True)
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
        await session.execute(
            delete(Invitation).where(Invitation.organization_id.in_(access.org_ids))
        )
        await session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))
        await session.execute(
            delete(AuditEvent).where(
                AuditEvent.organization_id.is_(None),
                AuditEvent.resource_id.in_(access.user_ids),
            )
        )
        await session.execute(
            delete(AuditEvent).where(
                AuditEvent.organization_id.is_(None),
                AuditEvent.resource_type == AuditResourceType.EMAIL,
                AuditEvent.details["template"].astext.startswith(MAIL_MARKER_PREFIX),
            )
        )
        await session.commit()


async def _not_queued(*args: object, **kwargs: object) -> None:
    return None


def erasure(
    session, storage: RecordingStorage | None = None, buffer: UpdateBuffer | None = None
) -> AccountErasure:
    return AccountErasure(
        session,
        storage=storage or RecordingStorage(),
        search_indexer=recording_indexer(),
        call_lifecycle=CallsLifecycle(open_session),
        buffer=buffer or UpdateBuffer(),
    )


async def schedule(
    session, user_id: UUID, *, delete_authored_content: bool = False
) -> AccountDeletion:
    return await AccountDeletionOperations(
        session, CallsLifecycle(open_session)
    ).request_own_deletion(
        user_id,
        password=PASSWORD,
        second_factor_code=None,
        second_factor_method=None,
        delete_authored_content=delete_authored_content,
    )


async def load_user(session, user_id: UUID) -> User:
    return (
        await session.execute(
            select(User).where(User.id == user_id).execution_options(populate_existing=True)
        )
    ).scalar_one()


async def load_deletion(session, deletion_id: UUID) -> AccountDeletion:
    return (
        await session.execute(
            select(AccountDeletion)
            .where(AccountDeletion.id == deletion_id)
            .execution_options(populate_existing=True)
        )
    ).scalar_one()


async def mail_events(session, marker: str) -> list[AuditEvent]:
    return list(
        (
            await session.execute(
                select(AuditEvent)
                .where(
                    AuditEvent.resource_type == AuditResourceType.EMAIL,
                    AuditEvent.details["template"].astext == marker,
                )
                .execution_options(populate_existing=True)
            )
        )
        .scalars()
        .all()
    )


class SentMail:
    """Stands in for the mail queue; ``refusing`` makes it reject everything."""

    def __init__(self) -> None:
        self.refusing = False
        self.messages: list[tuple[str, str]] = []

    async def enqueue(self, ref: object, recipient: str, template: str, *_: object, **__: object):
        del ref
        if self.refusing:
            raise ConnectionError("queue is down")
        self.messages.append((template, recipient))

    def to(self, template: str) -> list[str]:
        return [recipient for name, recipient in self.messages if name == template]


@pytest.fixture
def account_mail(monkeypatch: pytest.MonkeyPatch) -> SentMail:
    sent = SentMail()
    monkeypatch.setattr("uniffy.domains.users.deletion.mail.enqueue_job", sent.enqueue)
    monkeypatch.setattr("uniffy.domains.organizations.lifecycle.enqueue_job", sent.enqueue)
    return sent
