"""Erasing an account after its grace period, on real rows."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import Uuid, bindparam, delete, func, select, text, update

from uniffy.core.audit import audit_ip_var, email_hash, write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.auth.passwords.crypto import hash_password
from uniffy.core.errors import NotFoundError
from uniffy.core.mail.sender import MailSender
from uniffy.core.models.audit.event import AuditEvent, AuditResourceType
from uniffy.core.models.bookmarks.bookmark import Bookmark
from uniffy.core.models.login.account_deletion import AccountDeletion, AccountDeletionStatus
from uniffy.core.models.login.invitation import Invitation
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.models.login.user_session import UserSession
from uniffy.core.models.notes.note import Note
from uniffy.core.models.notifications.notification import Notification
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.types import AccessMode, ContentType, NotificationType, generate_id
from uniffy.core.users.erasure import ERASED_DISPLAY_NAME, Disposition, columns_with
from uniffy.domains.auth.errors import AuthenticationError
from uniffy.domains.auth.operations import AuthOperations
from uniffy.domains.calls.channels import CallsLifecycle
from uniffy.domains.organizations.purge import purge_organization
from uniffy.domains.users.deletion.operations import AccountDeletionOperations
from uniffy.domains.users.erasure.ledger import (
    erased_account_ids,
    reschedule_resurrected_accounts,
)
from uniffy.domains.users.erasure.labels import MentionScrubIncompleteError
from uniffy.domains.users.erasure.pipeline import AccountErasure
from uniffy.domains.users.erasure.tombstone import ERASED_EMAIL_DOMAIN
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.conftest import _note
from uniffy.tests.integration.access.realtime_live import unreachable
from uniffy.tests.integration.access.recording_search import recording_indexer
from uniffy.tests.integration.access.recording_storage import RecordingStorage
from uniffy.workers.erasers import register_account_erasers

pytestmark = pytest.mark.asyncio(loop_scope="session")


@pytest.fixture(scope="module", autouse=True)
def domain_erasers() -> None:
    """The pipeline runs here the way the worker runs it, with every domain eraser installed."""
    register_account_erasers()


_PASSWORD = "integration-test-password-1"
_GRACE_ENV = "ACCOUNT_DELETION_GRACE_DAYS"
_INVALID_CREDENTIALS = "Invalid email or password"
_PERSONAL_ROWS_STEP = "rows:notifications.user_id"
_OUTAGE = "storage is down"
_MAIL_MARKER_PREFIX = "erasure-mail-"
_MEMBER_ADDRESS = "203.0.113.7"
_ADMIN_ADDRESS = "198.51.100.9"


@pytest_asyncio.fixture(loop_scope="session")
async def accounts(session, access, monkeypatch, default_deletion_grace) -> AsyncIterator[None]:
    monkeypatch.setenv("JWT_SECRET_KEY", "account-erasure-test-secret-at-least-32-bytes")
    monkeypatch.setenv(_GRACE_ENV, "0")
    # A request without grace queues the erasure; these tests run it themselves.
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
                AuditEvent.details["template"].astext.startswith(_MAIL_MARKER_PREFIX),
            )
        )
        await session.commit()


async def _not_queued(*args: object, **kwargs: object) -> None:
    return None


async def _mail_events(session, marker: str) -> list[AuditEvent]:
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


def _erasure(
    session, storage: RecordingStorage | None = None, buffer: UpdateBuffer | None = None
) -> AccountErasure:
    return AccountErasure(
        session,
        storage=storage or RecordingStorage(),
        search_indexer=recording_indexer(),
        call_lifecycle=CallsLifecycle(open_session),
        buffer=buffer or UpdateBuffer(),
    )


async def _schedule(session, user_id: UUID) -> AccountDeletion:
    return await AccountDeletionOperations(
        session, CallsLifecycle(open_session)
    ).request_own_deletion(
        user_id,
        password=_PASSWORD,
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


async def _deletion(session, deletion_id: UUID) -> AccountDeletion:
    return (
        await session.execute(
            select(AccountDeletion)
            .where(AccountDeletion.id == deletion_id)
            .execution_options(populate_existing=True)
        )
    ).scalar_one()


async def _rows_keyed_by(session, table: str, column: str, user_id: UUID) -> int:
    return (
        await session.execute(
            text(f'SELECT count(*) FROM "{table}" WHERE "{column}" = :user_id').bindparams(
                bindparam("user_id", type_=Uuid())
            ),
            {"user_id": user_id},
        )
    ).scalar_one()


class TestErasure:
    async def test_the_account_becomes_an_anonymous_placeholder(
        self, session, access, accounts
    ) -> None:
        before = await _user(session, access.member_id)
        old_email, old_username = before.email, before.username
        deletion = await _schedule(session, access.member_id)

        assert await _erasure(session).run(deletion.id) is True

        after = await _user(session, access.member_id)
        assert after.erased_at is not None
        assert after.email.endswith(f"@{ERASED_EMAIL_DOMAIN}")
        assert old_email not in (after.email, after.username)
        assert old_username not in (after.email, after.username)
        assert after.full_name == ERASED_DISPLAY_NAME
        assert after.hashed_password is None
        assert after.avatar_key is None
        assert after.is_active is False
        finished = await _deletion(session, deletion.id)
        assert finished.status is AccountDeletionStatus.COMPLETED
        assert finished.completed_at is not None
        assert finished.progress == {}

    async def test_no_personal_row_survives(self, session, access, accounts) -> None:
        session.add_all([
            UserSession(user_id=access.member_id, organization_id=access.org_id),
            Bookmark(
                user_id=access.member_id,
                organization_id=access.org_id,
                urn=f"urn:uniffy:content:NOTE:{access.org_note_id}",
                content_type=ContentType.NOTE,
            ),
            Notification(
                user_id=access.peer_id,
                organization_id=access.org_id,
                actor_id=access.member_id,
                notification_type=NotificationType.CONTENT_MENTIONED,
                title="Member Tester mentioned you",
            ),
        ])
        await session.commit()
        deletion = await _schedule(session, access.member_id)

        await _erasure(session).run(deletion.id)

        remaining = {
            f"{table}.{column}": count
            for table, column in columns_with(Disposition.ERASE)
            if (count := await _rows_keyed_by(session, table, column, access.member_id))
        }
        assert remaining == {}

    async def test_the_membership_ends_and_shared_content_keeps_its_rows(
        self, session, access, accounts
    ) -> None:
        deletion = await _schedule(session, access.member_id)

        await _erasure(session).run(deletion.id)

        membership = (
            await session.execute(
                select(OrganizationMember)
                .where(
                    OrganizationMember.user_id == access.member_id,
                    OrganizationMember.organization_id == access.org_id,
                )
                .execution_options(populate_existing=True)
            )
        ).scalar_one()
        assert membership.is_active is False
        assert membership.removed_at is not None
        shared_owner = (
            await session.execute(
                select(Note.owner_id)
                .where(Note.id == access.org_note_id)
                .execution_options(populate_existing=True)
            )
        ).scalar_one()
        private = (
            await session.execute(select(Note.id).where(Note.id == access.private_note_id))
        ).scalar_one_or_none()
        # Open to the organization with no explicit grant, so its owner takes it.
        assert shared_owner == access.owner_id
        assert private is None

    async def test_the_address_is_free_again_and_the_old_sign_in_is_gone(
        self, session, access, accounts
    ) -> None:
        old_email = (await _user(session, access.member_id)).email
        session.add(
            Invitation(
                organization_id=access.other_org_id,
                email=old_email,
                token_hash=f"erasure-test-{access.member_id.hex}",
                invited_by_user_id=access.outsider_id,
                expires_at=datetime.now(UTC) + timedelta(days=1),
            )
        )
        await session.commit()
        deletion = await _schedule(session, access.member_id)

        await _erasure(session).run(deletion.id)

        with pytest.raises(AuthenticationError) as refused:
            await AuthOperations(session, CallsLifecycle(open_session)).authenticate(
                old_email, _PASSWORD
            )
        assert str(refused.value) == _INVALID_CREDENTIALS
        await session.rollback()
        holders = (
            await session.execute(
                select(func.count()).select_from(User).where(User.email == old_email)
            )
        ).scalar_one()
        invitations = (
            await session.execute(
                select(func.count()).select_from(Invitation).where(Invitation.email == old_email)
            )
        ).scalar_one()
        assert (holders, invitations) == (0, 0)

    async def test_the_audit_trail_keeps_the_events_without_the_identity(
        self, session, access, accounts
    ) -> None:
        old_email = (await _user(session, access.member_id)).email
        await write_audit_event(
            session,
            organization_id=None,
            actor_user_id=access.member_id,
            action=Action.AUTH_LOGIN_SUCCESS,
            resource_type=AuditResourceType.USER,
            resource_id=access.member_id,
            details={"email": old_email, "session_id": "kept"},
        )
        await session.commit()
        deletion = await _schedule(session, access.member_id)

        await _erasure(session).run(deletion.id)

        events = (
            (
                await session.execute(
                    select(AuditEvent)
                    .where(AuditEvent.resource_id == access.member_id)
                    .execution_options(populate_existing=True)
                )
            )
            .scalars()
            .all()
        )
        actions = {event.action for event in events}
        assert {Action.AUTH_LOGIN_SUCCESS, Action.USER_DELETED} <= actions
        assert all(old_email not in str(event.details) for event in events)
        assert all(event.ip_address is None for event in events)
        login = next(event for event in events if event.action == Action.AUTH_LOGIN_SUCCESS)
        assert login.details == {"session_id": "kept"}

    async def test_redaction_leaves_what_belongs_to_other_people(
        self, session, access, accounts
    ) -> None:
        old_email = (await _user(session, access.member_id)).email
        invited = "someone.else@example.com"
        # The member invited an outsider: the outsider's address is not the member's to erase.
        address = audit_ip_var.set(_MEMBER_ADDRESS)
        await write_audit_event(
            session,
            organization_id=None,
            actor_user_id=access.member_id,
            action=Action.MAIL_SENT,
            resource_type=AuditResourceType.EMAIL,
            details={"target_email": invited, "template": _MAIL_MARKER_PREFIX + "invite"},
        )
        # An admin changed the member's account from the admin's own address.
        audit_ip_var.set(_ADMIN_ADDRESS)
        await write_audit_event(
            session,
            organization_id=None,
            actor_user_id=access.admin_id,
            action=Action.USER_UPDATED,
            resource_type=AuditResourceType.USER,
            resource_id=access.member_id,
            details={
                "previous_email_hash": email_hash("older@example.com"),
                "new_email_hash": email_hash(old_email),
                "username": "the-member",
                "reason": f"asked from {old_email}",
            },
        )
        audit_ip_var.reset(address)
        await session.commit()
        deletion = await _schedule(session, access.member_id)

        await _erasure(session).run(deletion.id)

        (invite,) = await _mail_events(session, _MAIL_MARKER_PREFIX + "invite")
        assert invite.details["target_email"] == invited
        assert invite.ip_address is None
        update_event = (
            await session.execute(
                select(AuditEvent)
                .where(
                    AuditEvent.resource_id == access.member_id,
                    AuditEvent.action == Action.USER_UPDATED,
                )
                .execution_options(populate_existing=True)
            )
        ).scalar_one()
        assert update_event.details == {}
        assert str(update_event.ip_address) == _ADMIN_ADDRESS

    async def test_mail_records_lose_the_address_and_other_peoples_mail_is_untouched(
        self, session, access, accounts
    ) -> None:
        old_email = (await _user(session, access.member_id)).email
        other_email = (await _user(session, access.peer_id)).email
        marker = f"{_MAIL_MARKER_PREFIX}{generate_id()}"
        for actor_id, recipient in (
            (access.member_id, old_email),
            # An invitation mailed before the account existed names the address and nobody else.
            (None, old_email.upper()),
            (access.peer_id, other_email),
        ):
            await write_audit_event(
                session,
                organization_id=None,
                actor_user_id=actor_id,
                action=Action.MAIL_SENT,
                resource_type=AuditResourceType.EMAIL,
                details={"recipient": recipient, "template": marker},
            )
        await session.commit()
        deletion = await _schedule(session, access.member_id)

        await _erasure(session).run(deletion.id)

        rows = await _mail_events(session, marker)
        assert sorted(event.details.get("recipient", "") for event in rows) == [
            "",
            "",
            other_email,
        ]

    async def test_an_address_the_account_used_before_is_found_by_its_hash(
        self, session, access, accounts
    ) -> None:
        current_email = (await _user(session, access.member_id)).email
        earlier_email = f"earlier-{generate_id()}@example.com"
        other_email = (await _user(session, access.peer_id)).email
        marker = f"{_MAIL_MARKER_PREFIX}{generate_id()}"
        # An operator changed the address; the log keeps both sides only as hashes.
        await write_audit_event(
            session,
            organization_id=None,
            actor_user_id=access.admin_id,
            action=Action.USER_UPDATED,
            resource_type=AuditResourceType.USER,
            resource_id=access.member_id,
            details={
                "previous_email_hash": email_hash(earlier_email),
                "new_email_hash": email_hash(current_email),
            },
        )
        # Mail to the earlier address, and a failed sign-in with it, name no account at all.
        for details in (
            {"recipient": f" {earlier_email.upper()} ", "template": marker},
            {"email_hash": email_hash(earlier_email), "template": marker},
            {"recipient": other_email, "template": marker},
            {"email_hash": email_hash(other_email), "template": marker},
        ):
            await write_audit_event(
                session,
                organization_id=None,
                actor_user_id=None,
                action=Action.MAIL_SENT,
                resource_type=AuditResourceType.EMAIL,
                details=details,
            )
        await session.commit()
        deletion = await _schedule(session, access.member_id)

        await _erasure(session).run(deletion.id)

        rows = await _mail_events(session, marker)
        assert sorted(
            (event.details.get("recipient", ""), event.details.get("email_hash", ""))
            for event in rows
        ) == sorted([("", ""), ("", ""), (other_email, ""), ("", email_hash(other_email))])

    async def test_mail_sent_after_the_erasure_is_logged_without_the_address(
        self, session, access, accounts
    ) -> None:
        old_email = (await _user(session, access.member_id)).email
        deletion = await _schedule(session, access.member_id)
        await _erasure(session).run(deletion.id)
        marker = f"{_MAIL_MARKER_PREFIX}{generate_id()}"

        for user_id, recipient in ((access.member_id, old_email), (access.peer_id, "kept@x.io")):
            await MailSender._audit(
                session=session,
                action=Action.MAIL_SENT,
                organization_id=None,
                user_id=user_id,
                template=marker,
                recipient=recipient,
                config_source="env",
            )
        await session.commit()

        rows = await _mail_events(session, marker)
        assert sorted(event.details.get("recipient", "") for event in rows) == ["", "kept@x.io"]

    async def test_a_second_run_changes_nothing(self, session, access, accounts) -> None:
        deletion = await _schedule(session, access.member_id)
        await _erasure(session).run(deletion.id)
        erased_at = (await _user(session, access.member_id)).erased_at

        assert await _erasure(session).run(deletion.id) is False

        assert (await _user(session, access.member_id)).erased_at == erased_at

    async def test_an_interrupted_run_resumes_from_its_recorded_steps(
        self, session, access, accounts, monkeypatch
    ) -> None:
        deletion = await _schedule(session, access.member_id)
        calls = 0

        async def fail_once(*args, **kwargs):
            nonlocal calls
            calls += 1
            raise RuntimeError(_OUTAGE)

        monkeypatch.setattr("uniffy.domains.users.erasure.pipeline.redact_audit_trail", fail_once)
        with pytest.raises(RuntimeError):
            await _erasure(session).run(deletion.id)
        interrupted = await _deletion(session, deletion.id)
        assert interrupted.status is AccountDeletionStatus.ERASING
        assert _PERSONAL_ROWS_STEP in interrupted.progress
        assert _OUTAGE in (interrupted.last_error or "")
        assert (await _user(session, access.member_id)).erased_at is None
        monkeypatch.undo()
        monkeypatch.setenv("JWT_SECRET_KEY", "account-erasure-test-secret-at-least-32-bytes")

        assert await _erasure(session).run(deletion.id) is True

        assert calls == 1
        assert (await _user(session, access.member_id)).erased_at is not None

    async def test_the_avatar_leaves_storage(self, session, access, accounts) -> None:
        await session.execute(
            update(User)
            .where(User.id == access.member_id)
            .values(avatar_key=f"avatars/{access.member_id}/abc")
        )
        await session.commit()
        deletion = await _schedule(session, access.member_id)
        storage = RecordingStorage()

        await _erasure(session, storage).run(deletion.id)

        assert storage.deleted
        assert all(key.startswith(f"avatars/{access.member_id}/abc/") for key in storage.deleted)


class TestFrozenNames:
    async def test_a_mention_in_someone_elses_note_loses_the_name(
        self, session, access, accounts
    ) -> None:
        urn = f"urn:uniffy:content:USER:{access.member_id}"
        mentioning = _note(
            access.org_id, access.peer_id, "Peer note", access_mode=AccessMode.OWNER_ONLY
        )
        mentioning.content = f"Ask [[[Member Tester|{urn}]]] about it."
        mentioning.outgoing_references = [urn]
        session.add(mentioning)
        await session.commit()
        note_id = mentioning.id
        deletion = await _schedule(session, access.member_id)

        await _erasure(session).run(deletion.id)

        content = (
            await session.execute(
                select(Note.content)
                .where(Note.id == note_id)
                .execution_options(populate_existing=True)
            )
        ).scalar_one()
        assert content == f"Ask [[[{ERASED_DISPLAY_NAME}|{urn}]]] about it."

    async def test_a_mention_in_a_trashed_note_does_not_come_back_with_the_note(
        self, session, access, accounts
    ) -> None:
        urn = f"urn:uniffy:content:USER:{access.member_id}"
        trashed = _note(
            access.org_id, access.peer_id, "Peer note", access_mode=AccessMode.OWNER_ONLY
        )
        trashed.content = f"Ask [[[Member Tester|{urn}]]] about it."
        trashed.outgoing_references = [urn]
        trashed.is_deleted = True
        session.add(trashed)
        await session.commit()
        note_id = trashed.id
        deletion = await _schedule(session, access.member_id)

        await _erasure(session).run(deletion.id)

        content, still_trashed = (
            await session.execute(
                select(Note.content, Note.is_deleted)
                .where(Note.id == note_id)
                .execution_options(populate_existing=True)
            )
        ).one()
        assert content == f"Ask [[[{ERASED_DISPLAY_NAME}|{urn}]]] about it."
        assert still_trashed is True


    async def test_names_left_behind_by_an_unreadable_buffer_keep_the_erasure_open(
        self, session, access, accounts
    ) -> None:
        urn = f"urn:uniffy:content:USER:{access.member_id}"
        mentioning = _note(
            access.org_id, access.peer_id, "Peer note", access_mode=AccessMode.OWNER_ONLY
        )
        mentioning.content = f"Ask [[[Member Tester|{urn}]]] about it."
        mentioning.outgoing_references = [urn]
        session.add(mentioning)
        await session.commit()
        deletion = await _schedule(session, access.member_id)
        labels_step = f"organization:{access.org_id}:mention_labels"

        async with unreachable(f"erasure-{generate_id().hex}") as outage:
            with pytest.raises(MentionScrubIncompleteError):
                await _erasure(session, buffer=outage).run(deletion.id)

        stalled = await _deletion(session, deletion.id)
        assert stalled.status is AccountDeletionStatus.ERASING
        assert labels_step not in stalled.progress
        assert (await _user(session, access.member_id)).erased_at is None

        assert await _erasure(session).run(deletion.id) is True

        assert (await _user(session, access.member_id)).erased_at is not None


class TestTiming:
    async def test_a_request_inside_its_grace_period_is_left_alone(
        self, session, access, accounts, monkeypatch
    ) -> None:
        monkeypatch.setenv(_GRACE_ENV, "7")
        deletion_id = (await _schedule(session, access.member_id)).id

        assert await _erasure(session).run(deletion_id) is False

        assert (await _user(session, access.member_id)).erased_at is None
        assert (await _deletion(session, deletion_id)).status is AccountDeletionStatus.PENDING

    async def test_a_restored_account_is_never_erased(
        self, session, access, accounts, monkeypatch
    ) -> None:
        monkeypatch.setenv(_GRACE_ENV, "1")
        deletion = await _schedule(session, access.member_id)
        await AccountDeletionOperations(session, CallsLifecycle(open_session)).cancel(
            access.member_id, actor_user_id=access.member_id, by_operator=False
        )

        assert await _erasure(session).run(deletion.id) is False

        restored = await _user(session, access.member_id)
        assert restored.is_active is True
        assert restored.erased_at is None

    async def test_an_erased_account_cannot_be_restored(self, session, access, accounts) -> None:
        deletion = await _schedule(session, access.member_id)
        await _erasure(session).run(deletion.id)

        with pytest.raises(NotFoundError):
            await AccountDeletionOperations(session, CallsLifecycle(open_session)).cancel(
                access.member_id, actor_user_id=access.member_id, by_operator=True
            )
        await session.rollback()

        assert (await _user(session, access.member_id)).erased_at is not None


class TestRestoredBackup:
    async def test_an_erased_account_that_comes_back_intact_is_erased_again(
        self, session, access, accounts
    ) -> None:
        storage = RecordingStorage()
        before = await _user(session, access.member_id)
        email, username, password_hash = before.email, before.username, before.hashed_password
        deletion = await _schedule(session, access.member_id)
        await _erasure(session, storage).run(deletion.id)
        assert await erased_account_ids(storage) == [access.member_id]
        # What restoring a backup taken before the erasure does to the rows.
        await session.execute(
            update(User)
            .where(User.id == access.member_id)
            .values(
                email=email,
                username=username,
                hashed_password=password_hash,
                is_active=True,
                erased_at=None,
            )
        )
        await session.execute(
            delete(AccountDeletion).where(AccountDeletion.user_id == access.member_id)
        )
        await session.commit()

        assert await reschedule_resurrected_accounts(session, storage) == 1

        (rescheduled,) = (
            (
                await session.execute(
                    select(AccountDeletion)
                    .where(AccountDeletion.user_id == access.member_id)
                    .execution_options(populate_existing=True)
                )
            )
            .scalars()
            .all()
        )
        assert rescheduled.was_active is False
        assert (await _user(session, access.member_id)).is_active is False
        assert await _erasure(session, storage).run(rescheduled.id) is True
        assert (await _user(session, access.member_id)).erased_at is not None
        assert await reschedule_resurrected_accounts(session, storage) == 0

    async def test_an_empty_ledger_reschedules_nothing(self, session, access, accounts) -> None:
        assert await reschedule_resurrected_accounts(session, RecordingStorage()) == 0


class TestSoleMemberOrganization:
    async def test_the_organization_is_purged_with_its_only_member(
        self, session, access, accounts
    ) -> None:
        deletion = await _schedule(session, access.outsider_id)
        storage = RecordingStorage()

        await _erasure(session, storage).run(deletion.id)

        organization = (
            await session.execute(
                select(Organization.id).where(Organization.id == access.other_org_id)
            )
        ).scalar_one_or_none()
        assert organization is None
        assert storage.prefixes == [f"{access.other_org_id}/"]
        assert (await _user(session, access.outsider_id)).erased_at is not None

    async def test_a_locked_member_who_may_return_inherits_the_organization(
        self, session, access, accounts
    ) -> None:
        session.add(OrganizationMember(user_id=access.ghost_id, organization_id=access.other_org_id))
        await session.execute(update(User).where(User.id == access.ghost_id).values(is_active=False))
        await session.commit()
        deletion = await _schedule(session, access.outsider_id)
        storage = RecordingStorage()

        await _erasure(session, storage).run(deletion.id)

        organization = (
            await session.execute(
                select(Organization)
                .where(Organization.id == access.other_org_id)
                .execution_options(populate_existing=True)
            )
        ).scalar_one()
        # Nobody could accept it when the owner left, so it was neither deleted nor purged.
        assert organization.deleted_at is None
        assert storage.prefixes == []
        roles = dict(
            (
                await session.execute(
                    select(OrganizationMember.user_id, OrganizationMember.role).where(
                        OrganizationMember.organization_id == access.other_org_id,
                        OrganizationMember.is_active.is_(True),
                    )
                )
            ).all()
        )
        assert roles == {access.ghost_id: OrganizationRole.OWNER}
        assert (await _user(session, access.outsider_id)).erased_at is not None

    async def test_an_interrupted_purge_is_finished_by_the_next_run(
        self, session, access, accounts, monkeypatch
    ) -> None:
        deletion = await _schedule(session, access.outsider_id)
        calls = 0

        async def interrupted(*args, **kwargs):
            nonlocal calls
            calls += 1
            if calls == 1:
                # What the purge removes first: the rows this run found the organization by.
                await session.execute(
                    delete(OrganizationMember).where(
                        OrganizationMember.organization_id == access.other_org_id
                    )
                )
                await session.commit()
                raise RuntimeError(_OUTAGE)
            return await purge_organization(*args, **kwargs)

        monkeypatch.setattr("uniffy.domains.users.erasure.organizations.purge_organization", interrupted)
        with pytest.raises(RuntimeError):
            await _erasure(session).run(deletion.id)

        assert await _erasure(session).run(deletion.id) is True

        remaining = (
            await session.execute(
                select(func.count())
                .select_from(Organization)
                .where(Organization.id == access.other_org_id)
            )
        ).scalar_one()
        assert remaining == 0
        assert (await _user(session, access.outsider_id)).erased_at is not None

    async def test_an_organization_other_people_work_in_is_never_purged(
        self, session, access, accounts
    ) -> None:
        deletion = await _schedule(session, access.member_id)
        storage = RecordingStorage()

        await _erasure(session, storage).run(deletion.id)

        organization = (
            await session.execute(select(Organization.id).where(Organization.id == access.org_id))
        ).scalar_one_or_none()
        assert organization == access.org_id
        assert storage.prefixes == []
