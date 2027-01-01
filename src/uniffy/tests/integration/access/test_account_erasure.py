"""Erasing an account after its grace period, on real rows."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import Uuid, bindparam, delete, func, select, text, update

from uniffy.core.errors import NotFoundError
from uniffy.core.models.bookmarks.bookmark import Bookmark
from uniffy.core.models.login.account_deletion import AccountDeletionStatus
from uniffy.core.models.login.invitation import Invitation
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.models.login.user_session import UserSession
from uniffy.core.models.notes.note import Note
from uniffy.core.models.notifications.notification import Notification
from uniffy.core.types import AccessMode, ContentType, NotificationType, generate_id
from uniffy.core.users.erasure import ERASED_DISPLAY_NAME, Disposition, columns_with
from uniffy.domains.auth.errors import AuthenticationError
from uniffy.domains.auth.operations import AuthOperations
from uniffy.domains.calls.channels import CallsLifecycle
from uniffy.domains.organizations.purge import purge_organization
from uniffy.domains.users.deletion.operations import AccountDeletionOperations
from uniffy.domains.users.erasure.labels import MentionScrubIncompleteError
from uniffy.domains.users.erasure.tombstone import ERASED_EMAIL_DOMAIN
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.account_erasures import (
    GRACE_ENV,
    OUTAGE,
    PASSWORD,
    erasure,
    load_deletion,
    load_user,
    schedule,
)
from uniffy.tests.integration.access.account_erasures import accounts as accounts
from uniffy.tests.integration.access.account_erasures import domain_erasers as domain_erasers
from uniffy.tests.integration.access.conftest import _note
from uniffy.tests.integration.access.realtime_live import unreachable
from uniffy.tests.integration.access.recording_storage import RecordingStorage

pytestmark = pytest.mark.asyncio(loop_scope="session")

_INVALID_CREDENTIALS = "Invalid email or password"
_PERSONAL_ROWS_STEP = "rows:notifications.user_id"
_AUDIT_FAILURE = "audit: RuntimeError"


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
        before = await load_user(session, access.member_id)
        old_email, old_username = before.email, before.username
        deletion = await schedule(session, access.member_id)

        assert await erasure(session).run(deletion.id) is True

        after = await load_user(session, access.member_id)
        assert after.erased_at is not None
        assert after.email.endswith(f"@{ERASED_EMAIL_DOMAIN}")
        assert old_email not in (after.email, after.username)
        assert old_username not in (after.email, after.username)
        assert after.full_name == ERASED_DISPLAY_NAME
        assert after.hashed_password is None
        assert after.avatar_key is None
        assert after.is_active is False
        finished = await load_deletion(session, deletion.id)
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
        deletion = await schedule(session, access.member_id)

        await erasure(session).run(deletion.id)

        remaining = {
            f"{table}.{column}": count
            for table, column in columns_with(Disposition.ERASE)
            if (count := await _rows_keyed_by(session, table, column, access.member_id))
        }
        assert remaining == {}

    async def test_the_membership_ends_and_shared_content_keeps_its_rows(
        self, session, access, accounts
    ) -> None:
        deletion = await schedule(session, access.member_id)

        await erasure(session).run(deletion.id)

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
        old_email = (await load_user(session, access.member_id)).email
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
        deletion = await schedule(session, access.member_id)

        await erasure(session).run(deletion.id)

        with pytest.raises(AuthenticationError) as refused:
            await AuthOperations(session, CallsLifecycle(open_session)).authenticate(
                old_email, PASSWORD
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

    async def test_a_second_run_changes_nothing(self, session, access, accounts) -> None:
        deletion = await schedule(session, access.member_id)
        await erasure(session).run(deletion.id)
        erased_at = (await load_user(session, access.member_id)).erased_at

        assert await erasure(session).run(deletion.id) is False

        assert (await load_user(session, access.member_id)).erased_at == erased_at

    async def test_an_interrupted_run_resumes_from_its_recorded_steps(
        self, session, access, accounts, monkeypatch
    ) -> None:
        deletion = await schedule(session, access.member_id)
        calls = 0

        async def fail_once(*args, **kwargs):
            nonlocal calls
            calls += 1
            raise RuntimeError(OUTAGE)

        monkeypatch.setattr("uniffy.domains.users.erasure.pipeline.redact_audit_trail", fail_once)
        with pytest.raises(RuntimeError):
            await erasure(session).run(deletion.id)
        interrupted = await load_deletion(session, deletion.id)
        assert interrupted.status is AccountDeletionStatus.ERASING
        assert _PERSONAL_ROWS_STEP in interrupted.progress
        assert interrupted.last_error == _AUDIT_FAILURE
        assert (await load_user(session, access.member_id)).erased_at is None
        monkeypatch.undo()
        monkeypatch.setenv("UNIFFY_JWT_SECRET_KEY", "account-erasure-test-secret-at-least-32-bytes")

        assert await erasure(session).run(deletion.id) is True

        assert calls == 1
        assert (await load_user(session, access.member_id)).erased_at is not None

    async def test_the_avatar_leaves_storage(self, session, access, accounts) -> None:
        await session.execute(
            update(User)
            .where(User.id == access.member_id)
            .values(avatar_key=f"avatars/{access.member_id}/abc")
        )
        await session.commit()
        deletion = await schedule(session, access.member_id)
        storage = RecordingStorage()

        await erasure(session, storage).run(deletion.id)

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
        deletion = await schedule(session, access.member_id)

        await erasure(session).run(deletion.id)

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
        deletion = await schedule(session, access.member_id)

        await erasure(session).run(deletion.id)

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
        deletion = await schedule(session, access.member_id)
        labels_step = f"organization:{access.org_id}:mention_labels"

        async with unreachable(f"erasure-{generate_id().hex}") as outage:
            with pytest.raises(MentionScrubIncompleteError):
                await erasure(session, buffer=outage).run(deletion.id)

        stalled = await load_deletion(session, deletion.id)
        assert stalled.status is AccountDeletionStatus.ERASING
        assert labels_step not in stalled.progress
        assert (await load_user(session, access.member_id)).erased_at is None

        assert await erasure(session).run(deletion.id) is True

        assert (await load_user(session, access.member_id)).erased_at is not None


class TestTiming:
    async def test_a_request_inside_its_grace_period_is_left_alone(
        self, session, access, accounts, monkeypatch
    ) -> None:
        monkeypatch.setenv(GRACE_ENV, "7")
        deletion_id = (await schedule(session, access.member_id)).id

        assert await erasure(session).run(deletion_id) is False

        assert (await load_user(session, access.member_id)).erased_at is None
        assert (await load_deletion(session, deletion_id)).status is AccountDeletionStatus.PENDING

    async def test_a_restored_account_is_never_erased(
        self, session, access, accounts, monkeypatch
    ) -> None:
        monkeypatch.setenv(GRACE_ENV, "1")
        deletion = await schedule(session, access.member_id)
        await AccountDeletionOperations(session, CallsLifecycle(open_session)).cancel(
            access.member_id, actor_user_id=access.member_id, by_operator=False
        )

        assert await erasure(session).run(deletion.id) is False

        restored = await load_user(session, access.member_id)
        assert restored.is_active is True
        assert restored.erased_at is None

    async def test_an_erased_account_cannot_be_restored(self, session, access, accounts) -> None:
        deletion = await schedule(session, access.member_id)
        await erasure(session).run(deletion.id)

        with pytest.raises(NotFoundError):
            await AccountDeletionOperations(session, CallsLifecycle(open_session)).cancel(
                access.member_id, actor_user_id=access.member_id, by_operator=True
            )
        await session.rollback()

        assert (await load_user(session, access.member_id)).erased_at is not None


class TestSoleMemberOrganization:
    async def test_the_organization_is_purged_with_its_only_member(
        self, session, access, accounts
    ) -> None:
        deletion = await schedule(session, access.outsider_id)
        storage = RecordingStorage()

        await erasure(session, storage).run(deletion.id)

        organization = (
            await session.execute(
                select(Organization.id).where(Organization.id == access.other_org_id)
            )
        ).scalar_one_or_none()
        assert organization is None
        assert storage.prefixes == [f"{access.other_org_id}/"]
        assert (await load_user(session, access.outsider_id)).erased_at is not None

    async def test_a_locked_member_who_may_return_inherits_the_organization(
        self, session, access, accounts
    ) -> None:
        session.add(OrganizationMember(user_id=access.ghost_id, organization_id=access.other_org_id))
        await session.execute(update(User).where(User.id == access.ghost_id).values(is_active=False))
        await session.commit()
        deletion = await schedule(session, access.outsider_id)
        storage = RecordingStorage()

        await erasure(session, storage).run(deletion.id)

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
        assert (await load_user(session, access.outsider_id)).erased_at is not None

    async def test_an_interrupted_purge_is_finished_by_the_next_run(
        self, session, access, accounts, monkeypatch
    ) -> None:
        deletion = await schedule(session, access.outsider_id)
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
                raise RuntimeError(OUTAGE)
            return await purge_organization(*args, **kwargs)

        monkeypatch.setattr(
            "uniffy.domains.users.erasure.organizations.purge_organization", interrupted
        )
        with pytest.raises(RuntimeError):
            await erasure(session).run(deletion.id)

        assert await erasure(session).run(deletion.id) is True

        remaining = (
            await session.execute(
                select(func.count())
                .select_from(Organization)
                .where(Organization.id == access.other_org_id)
            )
        ).scalar_one()
        assert remaining == 0
        assert (await load_user(session, access.outsider_id)).erased_at is not None

    async def test_an_organization_other_people_work_in_is_never_purged(
        self, session, access, accounts
    ) -> None:
        deletion = await schedule(session, access.member_id)
        storage = RecordingStorage()

        await erasure(session, storage).run(deletion.id)

        organization = (
            await session.execute(select(Organization.id).where(Organization.id == access.org_id))
        ).scalar_one_or_none()
        assert organization == access.org_id
        assert storage.prefixes == []
