"""What an erasure still gets done when part of it fails, and what the next run picks up."""

from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select, update

from uniffy.core.jobs import QueueName
from uniffy.core.models.agents.agent import Agent
from uniffy.core.models.agents.message import AgentMessage, AgentMessageRole
from uniffy.core.models.agents.session import AgentSession, AgentSessionKind
from uniffy.core.models.login.account_deletion import AccountDeletion, AccountDeletionStatus
from uniffy.core.models.login.group_member import GroupMember
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.models.login.user_mfa import UserMfa
from uniffy.core.models.login.user_session import UserSession
from uniffy.core.models.notifications.notification import Notification
from uniffy.core.types import NotificationType, generate_id
from uniffy.core.users import erasure as registry
from uniffy.core.users.erasure import (
    ERASED_DISPLAY_NAME,
    ErasureScope,
    register_organization_eraser,
)
from uniffy.domains.organizations.purge import PurgeNotReadyError
from uniffy.domains.organizations.security import SecurityOperations, SecuritySettings
from uniffy.domains.users.deletion.mail import enqueue_account_mail
from uniffy.domains.users.erasure.completion import settle_completion_addresses
from uniffy.domains.users.erasure.labels import MentionScrubIncompleteError
from uniffy.domains.users.erasure.organizations import OrganizationDeparture
from uniffy.domains.users.erasure.tombstone import ERASED_EMAIL_DOMAIN
from uniffy.infrastructure.valkey.queue import get_queue
from uniffy.tests.integration.access.account_erasures import (
    OUTAGE,
    SentMail,
    erasure,
    load_deletion,
    load_user,
    schedule,
)
from uniffy.tests.integration.access.account_erasures import account_mail as account_mail
from uniffy.tests.integration.access.account_erasures import accounts as accounts
from uniffy.tests.integration.access.account_erasures import domain_erasers as domain_erasers
from uniffy.tests.integration.access.realtime_live import unreachable
from uniffy.vendor.arq.constants import job_key_prefix

pytestmark = pytest.mark.asyncio(loop_scope="session")

_PROBE = "probe"
_MEMBER_NAME = "Member Tester"
_DELETED_MAIL = "auth/account_deleted"
_NEW_OWNER_MAIL = "platform/org_ownership_received"


class _Probe:
    """An extra organization eraser that notes what it was asked to do, and can fail."""

    def __init__(self, act: Callable[[ErasureScope], Awaitable[None]] | None = None) -> None:
        self.scopes: list[ErasureScope] = []
        self.act = act
        register_organization_eraser(_PROBE, self)

    async def __call__(self, session, scope: ErasureScope, services) -> None:
        del session, services
        self.scopes.append(scope)
        if self.act is not None:
            await self.act(scope)


async def _is_member(session, user_id: UUID, organization_id: UUID) -> bool:
    return (
        await session.execute(
            select(OrganizationMember.is_active)
            .where(
                OrganizationMember.user_id == user_id,
                OrganizationMember.organization_id == organization_id,
            )
            .execution_options(populate_existing=True)
        )
    ).scalar_one()


async def _count(session, model, user_id: UUID) -> int:
    return (
        await session.execute(
            select(func.count()).select_from(model).where(model.user_id == user_id)
        )
    ).scalar_one()


def _mention_by(access, actor_id: UUID) -> Notification:
    return Notification(
        user_id=access.peer_id,
        organization_id=access.org_id,
        actor_id=actor_id,
        notification_type=NotificationType.CONTENT_MENTIONED,
        title=f"{_MEMBER_NAME} mentioned you",
    )


async def _mentions_by(session, actor_id: UUID) -> int:
    return (
        await session.execute(
            select(func.count()).select_from(Notification).where(Notification.actor_id == actor_id)
        )
    ).scalar_one()


class TestFailedOrganizationStep:
    async def test_everything_that_does_not_depend_on_it_is_still_done(
        self, session, access, accounts
    ) -> None:
        session.add_all([
            OrganizationMember(user_id=access.member_id, organization_id=access.other_org_id),
            UserSession(user_id=access.member_id, organization_id=access.org_id),
            UserMfa(user_id=access.member_id, totp_secret_encrypted="v1:x"),
            _mention_by(access, access.member_id),
        ])
        await session.commit()
        email = (await load_user(session, access.member_id)).email

        async def fail(scope: ErasureScope) -> None:
            if scope.organization_id == access.org_id:
                raise RuntimeError(f"{OUTAGE} for {email}")

        probe = _Probe(fail)
        deletion = await schedule(session, access.member_id)

        with pytest.raises(RuntimeError):
            await erasure(session).run(deletion.id)

        stopped = await load_deletion(session, deletion.id)
        assert stopped.status is AccountDeletionStatus.ERASING
        assert stopped.last_error == f"organization:{access.org_id}:{_PROBE}: RuntimeError"
        account = await load_user(session, access.member_id)
        assert account.erased_at is None
        assert account.hashed_password is None
        assert account.email.endswith(f"@{ERASED_EMAIL_DOMAIN}")
        # Erasers recognize what names the person by it, so it stays while one is unfinished.
        assert account.full_name == _MEMBER_NAME
        assert await _count(session, UserMfa, access.member_id) == 0
        assert await _count(session, UserSession, access.member_id) == 0
        assert await _mentions_by(session, access.member_id) == 0
        assert await _is_member(session, access.member_id, access.other_org_id) is False
        assert await _is_member(session, access.member_id, access.org_id) is True

        # Settling the organization can add rows about the person after the first pass over them.
        session.add(_mention_by(access, access.member_id))
        await session.commit()
        probe.act = None

        assert await erasure(session).run(deletion.id) is True

        assert (await load_user(session, access.member_id)).erased_at is not None
        assert await _is_member(session, access.member_id, access.org_id) is False
        assert await _mentions_by(session, access.member_id) == 0

    async def test_an_eraser_behind_a_failed_one_runs_now_and_again_later(
        self, session, access, accounts, monkeypatch
    ) -> None:
        """Files follow what chat settles, so a pass before chat is done cannot be the last."""
        broken = True
        calls: list[str] = []

        async def first(session, scope, services) -> None:
            calls.append("first")
            if broken:
                raise RuntimeError(OUTAGE)

        async def second(session, scope, services) -> None:
            calls.append("second")

        monkeypatch.setattr(registry, "_ORGANIZATION_ERASERS", {"first": first, "second": second})
        deletion = await schedule(session, access.member_id)
        with pytest.raises(RuntimeError):
            await erasure(session).run(deletion.id)
        broken = False

        assert await erasure(session).run(deletion.id) is True

        assert calls == ["first", "second", "first", "second"]

    async def test_what_an_eraser_may_still_look_at_waits_for_it(
        self, session, access, accounts
    ) -> None:
        memberships: list[int] = []
        broken = True

        async def look(scope: ErasureScope) -> None:
            memberships.append(await _count(session, GroupMember, scope.user_id))
            if broken:
                raise RuntimeError(OUTAGE)

        _Probe(look)
        deletion = await schedule(session, access.member_id)
        with pytest.raises(RuntimeError):
            await erasure(session).run(deletion.id)
        broken = False

        assert await erasure(session).run(deletion.id) is True

        assert memberships[0] > 0
        assert memberships[1] == memberships[0]
        assert await _count(session, GroupMember, access.member_id) == 0

    async def test_an_unreadable_document_does_not_keep_the_name_or_the_address(
        self, session, access, accounts
    ) -> None:
        deletion = await schedule(session, access.member_id)

        async with unreachable(f"erasure-{generate_id().hex}") as outage:
            with pytest.raises(MentionScrubIncompleteError):
                await erasure(session, buffer=outage).run(deletion.id)

        account = await load_user(session, access.member_id)
        assert account.erased_at is None
        assert account.full_name == ERASED_DISPLAY_NAME
        assert account.email.endswith(f"@{ERASED_EMAIL_DOMAIN}")
        assert await _is_member(session, access.member_id, access.org_id) is False

    async def test_an_organization_that_used_up_the_last_run_waits_for_the_account(
        self, session, access, accounts
    ) -> None:
        deletion = await schedule(session, access.member_id)
        await session.execute(
            update(AccountDeletion)
            .where(AccountDeletion.id == deletion.id)
            .values(
                status=AccountDeletionStatus.ERASING,
                last_error=f"organization:{access.org_id}:{_PROBE}: TimeoutError",
            )
        )
        await session.commit()
        addresses: list[str] = []

        async def look(scope: ErasureScope) -> None:
            addresses.append((await load_user(session, scope.user_id)).email)

        _Probe(look)

        assert await erasure(session).run(deletion.id) is True

        assert [address.rpartition("@")[2] for address in addresses] == [ERASED_EMAIL_DOMAIN]

    async def test_waiting_for_billing_is_not_a_failure(
        self, session, access, accounts, monkeypatch
    ) -> None:
        async def not_ready(*args: object, **kwargs: object) -> bool:
            raise PurgeNotReadyError("subscription still ends")

        deletion = await schedule(session, access.outsider_id)
        with monkeypatch.context() as patch:
            patch.setattr("uniffy.domains.users.erasure.organizations.purge_organization", not_ready)
            assert await erasure(session).run(deletion.id) is False

        waiting = await load_deletion(session, deletion.id)
        assert waiting.status is AccountDeletionStatus.ERASING
        assert waiting.last_error == f"organization:{access.other_org_id}:purge: PurgeNotReadyError"

        assert await erasure(session).run(deletion.id) is True


class TestScope:
    async def test_a_former_member_leaves_the_work_to_the_organization(
        self, session, access, accounts
    ) -> None:
        probe = _Probe()
        deletion = await schedule(session, access.ghost_id, delete_authored_content=True)

        await erasure(session).run(deletion.id)

        (scope,) = probe.scopes
        assert scope.membership_ended is True
        assert scope.organization_continues is True
        assert scope.delete_authored_content is False

    async def test_a_resumed_run_still_knows_the_person_was_a_member(
        self, session, access, accounts
    ) -> None:
        """The erasure ends the membership itself before the step that failed."""
        deletion = await schedule(session, access.member_id, delete_authored_content=True)
        async with unreachable(f"erasure-{generate_id().hex}") as outage:
            with pytest.raises(MentionScrubIncompleteError):
                await erasure(session, buffer=outage).run(deletion.id)
        assert await _is_member(session, access.member_id, access.org_id) is False
        probe = _Probe()

        assert await erasure(session).run(deletion.id) is True

        (scope,) = probe.scopes
        assert scope.membership_ended is False
        assert scope.delete_authored_content is True

    async def test_someone_removed_while_the_erasure_was_stuck_counts_as_former(
        self, session, access, accounts
    ) -> None:
        async def fail(scope: ErasureScope) -> None:
            raise RuntimeError(OUTAGE)

        probe = _Probe(fail)
        deletion = await schedule(session, access.member_id, delete_authored_content=True)
        with pytest.raises(RuntimeError):
            await erasure(session).run(deletion.id)
        await session.execute(
            update(OrganizationMember)
            .where(
                OrganizationMember.user_id == access.member_id,
                OrganizationMember.organization_id == access.org_id,
            )
            .values(is_active=False)
        )
        await session.commit()
        probe.act = None

        await erasure(session).run(deletion.id)

        assert [scope.membership_ended for scope in probe.scopes] == [False, True]
        assert [scope.delete_authored_content for scope in probe.scopes] == [True, False]

    async def test_the_organization_may_refuse_the_removal_of_messages(
        self, session, access, accounts, monkeypatch
    ) -> None:
        async def kept(self, organization_id: UUID) -> SecuritySettings:
            return SecuritySettings(
                password_reset_enabled=True,
                mfa_required_for_members=False,
                mfa_required_for_admins=False,
                authored_content_erasure_allowed=organization_id != access.org_id,
            )

        session.add(
            OrganizationMember(user_id=access.member_id, organization_id=access.other_org_id)
        )
        await session.commit()
        probe = _Probe()
        deletion = await schedule(session, access.member_id, delete_authored_content=True)
        monkeypatch.setattr(SecurityOperations, "get", kept)

        await erasure(session).run(deletion.id)

        asked = {scope.organization_id: scope.delete_authored_content for scope in probe.scopes}
        assert asked == {access.org_id: False, access.other_org_id: True}


class TestSurvivingACrash:
    async def _orphan(self, session, access) -> None:
        """The outsider owns the other organization with a locked member who may still return."""
        session.add(OrganizationMember(user_id=access.ghost_id, organization_id=access.other_org_id))
        await session.execute(update(User).where(User.id == access.ghost_id).values(is_active=False))
        await session.commit()

    async def test_the_effects_of_leaving_follow_in_the_next_run(
        self, session, access, accounts, account_mail: SentMail, monkeypatch
    ) -> None:
        await self._orphan(session, access)
        ghost_email = (await load_user(session, access.ghost_id)).email
        receipts: list[UUID] = []

        async def sync(session, organization_id: UUID) -> None:
            receipts.append(organization_id)

        async def crash(self, *args: object) -> None:
            raise RuntimeError(OUTAGE)

        monkeypatch.setattr(
            "uniffy.domains.users.erasure.organizations.queue_billing_contact_sync", sync
        )
        finished: list[UUID] = []
        finish_leaving = OrganizationDeparture.finish_leaving

        async def finish(self, user_id: UUID, organization_id: UUID, facts) -> None:
            finished.append(organization_id)
            await finish_leaving(self, user_id, organization_id, facts)

        deletion = await schedule(session, access.outsider_id)
        with monkeypatch.context() as patch:
            patch.setattr(OrganizationDeparture, "finish_leaving", crash)
            patch.setattr(OrganizationDeparture, "welcome_owner", crash)
            with pytest.raises(RuntimeError):
                await erasure(session).run(deletion.id)
        assert await _is_member(session, access.outsider_id, access.other_org_id) is False
        assert (receipts, account_mail.to(_NEW_OWNER_MAIL)) == ([], [])

        monkeypatch.setattr(OrganizationDeparture, "finish_leaving", finish)
        assert await erasure(session).run(deletion.id) is True

        assert finished == [access.other_org_id]
        assert receipts == [access.other_org_id]
        assert account_mail.to(_NEW_OWNER_MAIL) == [ghost_email]
        role = await session.scalar(
            select(OrganizationMember.role).where(
                OrganizationMember.user_id == access.ghost_id,
                OrganizationMember.organization_id == access.other_org_id,
            )
        )
        assert role is OrganizationRole.OWNER

    async def test_the_new_owner_hears_of_it_once_the_queue_is_back(
        self, session, access, accounts, account_mail: SentMail
    ) -> None:
        await self._orphan(session, access)
        ghost_email = (await load_user(session, access.ghost_id)).email
        deletion = await schedule(session, access.outsider_id)
        account_mail.refusing = True
        with pytest.raises(Exception, match="new owner"):
            await erasure(session).run(deletion.id)
        account_mail.refusing = False

        assert await erasure(session).run(deletion.id) is True

        assert account_mail.to(_NEW_OWNER_MAIL) == [ghost_email]

    async def test_the_person_is_told_once_and_the_address_is_forgotten(
        self, session, access, accounts, account_mail: SentMail
    ) -> None:
        email = (await load_user(session, access.member_id)).email
        deletion = await schedule(session, access.member_id)

        await erasure(session).run(deletion.id)
        await settle_completion_addresses(session)

        assert account_mail.to(_DELETED_MAIL) == [email]
        assert (await load_deletion(session, deletion.id)).completion_address_encrypted is None

    async def test_a_refused_confirmation_is_sent_by_a_later_run(
        self, session, access, accounts, account_mail: SentMail
    ) -> None:
        email = (await load_user(session, access.member_id)).email
        deletion = await schedule(session, access.member_id)
        account_mail.refusing = True

        assert await erasure(session).run(deletion.id) is True

        waiting = await load_deletion(session, deletion.id)
        assert waiting.status is AccountDeletionStatus.COMPLETED
        assert waiting.completion_address_encrypted is not None
        assert email not in waiting.completion_address_encrypted
        account_mail.refusing = False

        await settle_completion_addresses(session)

        assert account_mail.to(_DELETED_MAIL) == [email]
        assert (await load_deletion(session, deletion.id)).completion_address_encrypted is None

    async def test_a_mail_queued_twice_is_one_job(self) -> None:
        """A run stopped between queueing the mail and forgetting the address asks again."""
        deletion_id = generate_id()
        for _ in range(2):
            assert await enqueue_account_mail(
                email="someone@example.com",
                template=_DELETED_MAIL,
                context={},
                deletion_id=deletion_id,
                user_id=generate_id(),
            )

        assert await get_queue(QueueName.CORE).exists(
            f"{job_key_prefix}{_DELETED_MAIL}/{deletion_id}"
        )

    async def test_a_confirmation_nobody_can_send_does_not_keep_the_address(
        self, session, access, accounts, account_mail: SentMail
    ) -> None:
        deletion = await schedule(session, access.member_id)
        account_mail.refusing = True
        await erasure(session).run(deletion.id)
        await session.execute(
            update(AccountDeletion)
            .where(AccountDeletion.id == deletion.id)
            .values(completed_at=datetime.now(UTC) - timedelta(days=8))
        )
        await session.commit()
        account_mail.refusing = False

        await settle_completion_addresses(session)

        assert account_mail.to(_DELETED_MAIL) == []
        assert (await load_deletion(session, deletion.id)).completion_address_encrypted is None

    async def test_an_erasure_stuck_for_long_forgets_the_address_too(
        self, session, access, accounts, account_mail: SentMail
    ) -> None:
        deletion = await schedule(session, access.member_id)
        async with unreachable(f"erasure-{generate_id().hex}") as outage:
            with pytest.raises(MentionScrubIncompleteError):
                await erasure(session, buffer=outage).run(deletion.id)
        stuck = await load_deletion(session, deletion.id)
        assert stuck.completion_address_encrypted is not None
        sealed_at = datetime.now(UTC) - timedelta(days=8)
        await session.execute(
            update(AccountDeletion)
            .where(AccountDeletion.id == deletion.id)
            .values(progress={**stuck.progress, "identity": sealed_at.isoformat()})
        )
        await session.commit()

        await settle_completion_addresses(session)

        assert (await load_deletion(session, deletion.id)).completion_address_encrypted is None
        assert await erasure(session).run(deletion.id) is True
        assert account_mail.to(_DELETED_MAIL) == []


@pytest_asyncio.fixture(loop_scope="session")
async def quoted(session, access) -> AsyncIterator[UUID]:
    """A message in a colleague's agent session with the address and nothing else of the person."""
    message_id = await _quote_address(session, access)
    yield message_id
    await session.rollback()
    mine = select(AgentSession.id).where(AgentSession.organization_id == access.org_id)
    await session.execute(delete(AgentMessage).where(AgentMessage.session_id.in_(mine)))
    await session.execute(delete(AgentSession).where(AgentSession.organization_id == access.org_id))
    await session.execute(delete(Agent).where(Agent.organization_id == access.org_id))
    await session.commit()


async def _quote_address(session, access) -> UUID:
    email = (await load_user(session, access.member_id)).email
    agent = Agent(
        organization_id=access.org_id,
        owner_id=access.peer_id,
        name="Helper",
        slug=f"helper-{generate_id().hex[-8:]}",
    )
    session.add(agent)
    await session.flush()
    conversation = AgentSession(
        organization_id=access.org_id,
        agent_id=agent.id,
        user_id=access.peer_id,
        kind=AgentSessionKind.DIRECT,
    )
    session.add(conversation)
    await session.flush()
    message = AgentMessage(
        session_id=conversation.id,
        role=AgentMessageRole.USER,
        content=f"Please write to {email} about the leave",
    )
    session.add(message)
    await session.commit()
    return message.id


class TestAddressInTranscripts:
    async def _content(self, session, message_id: UUID) -> str:
        return (
            await session.scalars(
                select(AgentMessage.content)
                .where(AgentMessage.id == message_id)
                .execution_options(populate_existing=True)
            )
        ).one()

    async def test_it_goes_although_the_agents_step_failed_first(
        self, session, access, accounts, quoted, monkeypatch
    ) -> None:
        deletion = await schedule(session, access.member_id)
        with monkeypatch.context() as patched:

            async def fail(*_: object) -> None:
                raise ConnectionError(OUTAGE)

            patched.setitem(registry._ORGANIZATION_ERASERS, "agents", fail)
            with pytest.raises(ConnectionError):
                await erasure(session).run(deletion.id)

        assert await erasure(session).run(deletion.id) is True

        assert await self._content(session, quoted) == (
            f"Please write to {ERASED_DISPLAY_NAME} about the leave"
        )

    async def test_it_goes_although_the_last_run_ran_out_of_time_there(
        self, session, access, accounts, quoted
    ) -> None:
        deletion = await schedule(session, access.member_id)
        await session.execute(
            update(AccountDeletion)
            .where(AccountDeletion.id == deletion.id)
            .values(last_error=f"organization:{access.org_id}:agents: TimeoutError")
        )
        await session.commit()

        assert await erasure(session).run(deletion.id) is True

        assert await self._content(session, quoted) == (
            f"Please write to {ERASED_DISPLAY_NAME} about the leave"
        )


class TestSomeoneJoinsMeanwhile:
    async def test_an_organization_is_judged_when_its_turn_comes(
        self, session, access, accounts
    ) -> None:
        """Its last colleague left during the grace period, and another joins while the run is
        still busy with the organization before it.
        """
        session.add_all([
            OrganizationMember(
                user_id=access.outsider_id,
                organization_id=access.org_id,
                joined_at=datetime.now(UTC) - timedelta(days=900),
            ),
            OrganizationMember(user_id=access.ghost_id, organization_id=access.other_org_id),
        ])
        await session.execute(
            update(User).where(User.id == access.ghost_id).values(is_active=False)
        )
        await session.commit()
        deletion = await schedule(session, access.outsider_id)
        await session.execute(
            update(OrganizationMember)
            .where(
                OrganizationMember.user_id == access.ghost_id,
                OrganizationMember.organization_id == access.other_org_id,
            )
            .values(is_active=False)
        )
        await session.commit()

        async def join(scope: ErasureScope) -> None:
            if scope.organization_id == access.org_id:
                session.add(
                    OrganizationMember(user_id=access.peer_id, organization_id=access.other_org_id)
                )
                await session.commit()

        probe = _Probe(join)

        assert await erasure(session).run(deletion.id) is True

        assert [scope.organization_id for scope in probe.scopes] == [
            access.org_id,
            access.other_org_id,
        ]
        assert probe.scopes[1].organization_continues is True
        deleted_at, role = (
            await session.execute(
                select(Organization.deleted_at, OrganizationMember.role)
                .join(OrganizationMember, OrganizationMember.organization_id == Organization.id)
                .where(
                    Organization.id == access.other_org_id,
                    OrganizationMember.user_id == access.peer_id,
                )
            )
        ).one()
        assert deleted_at is None
        assert role is OrganizationRole.OWNER
