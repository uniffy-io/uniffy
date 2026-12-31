"""Withdrawing a provider grant survives failed attempts and the purge of its organization."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select, update

from uniffy.core.crypto.cache import invalidate_org_dek_caches
from uniffy.core.crypto.org_cipher import OrgCipher
from uniffy.core.jobs import JobEnqueueOutcome, JobEnqueueResult
from uniffy.core.models.calendar.connection import (
    CalendarConnection,
    CalendarProvider,
    ConnectionStatus,
)
from uniffy.core.models.crypto.org_encryption_key import OrgEncryptionKey
from uniffy.core.models.login.organization import Organization
from uniffy.core.types import generate_id
from uniffy.core.users.erasure import ErasureScope
from uniffy.domains.organizations.purge import purge_organization
from uniffy.domains.scheduling.calendar.connections import cleanup as cleanup_module
from uniffy.domains.scheduling.calendar.connections import operations as connection_ops
from uniffy.domains.scheduling.calendar.connections.cleanup import CleanupStatus
from uniffy.domains.scheduling.calendar.connections.credentials import client_fingerprint
from uniffy.domains.scheduling.calendar.connections.departure import ConnectionDeparture
from uniffy.domains.scheduling.calendar.connections.providers import base as provider_base
from uniffy.domains.scheduling.calendar.jobs import lifecycle as lifecycle_jobs
from uniffy.domains.scheduling.calendar.jobs.contracts import (
    CLEANUP_LIFETIME_SECONDS,
    CLEANUP_RETRY_DELAYS_SECONDS,
    CleanupSeal,
)
from uniffy.tests.fakes.calendar_providers import FakeProviders
from uniffy.tests.integration.access.recording_search import recording_indexer
from uniffy.tests.integration.access.recording_storage import RecordingStorage
from uniffy.vendor.arq import Retry

pytestmark = pytest.mark.asyncio(loop_scope="session")

_FINGERPRINT = client_fingerprint("google-client")


@pytest_asyncio.fixture(loop_scope="session")
async def provider(monkeypatch) -> NS:
    """No provider app is configured: withdrawing a grant must not depend on one."""
    fakes = FakeProviders()
    monkeypatch.setattr(provider_base, "TRANSPORT_FACTORY", fakes.transport)
    for name in ("UNIFFY_GOOGLE_CALENDAR_CLIENT_ID", "UNIFFY_GOOGLE_CALENDAR_CLIENT_SECRET"):
        monkeypatch.delenv(name, raising=False)
    queue = AsyncMock(return_value=JobEnqueueResult(job=None, outcome=JobEnqueueOutcome.ENQUEUED))
    monkeypatch.setattr(cleanup_module, "enqueue_job_reconnecting", queue)
    return NS(tokens=fakes.google.tokens, queue=queue)


async def _connect(
    session, organization_id: UUID, owner_id: UUID, *, account: str | None = None
) -> NS:
    token = f"refresh-{generate_id().hex}"
    connection = CalendarConnection(
        organization_id=organization_id,
        owner_id=owner_id,
        provider=CalendarProvider.GOOGLE,
        provider_account_id=account or generate_id().hex,
        account_email="someone@example.com",
        refresh_token_encrypted=await OrgCipher(session).encrypt(organization_id, token),
        client_fingerprint=_FINGERPRINT,
    )
    session.add(connection)
    await session.commit()
    return NS(id=connection.id, token=token, account=connection.provider_account_id)


def _queued(provider: NS, index: int = -1) -> tuple:
    return provider.queue.await_args_list[index].args[1:]


async def _run(queued: tuple, job_try: int = 1) -> str:
    result = await lifecycle_jobs.cleanup_calendar_connection({"job_try": job_try}, *queued)
    return result["status"]


async def _forget_organization_key(session, organization_id: UUID) -> None:
    """What the purge leaves a worker that never used this organization's key: nothing."""
    await session.execute(
        delete(OrgEncryptionKey).where(OrgEncryptionKey.organization_id == organization_id)
    )
    await session.commit()
    await invalidate_org_dek_caches(organization_id)


async def _status(session, connection_id: UUID) -> ConnectionStatus | None:
    return await session.scalar(
        select(CalendarConnection.status)
        .where(CalendarConnection.id == connection_id)
        .execution_options(populate_existing=True)
    )


def _departure(session, organization_id: UUID, user_id: UUID, *, continues: bool):
    scope = ErasureScope(
        user_id=user_id,
        organization_id=organization_id,
        organization_continues=continues,
        delete_authored_content=False,
    )
    return ConnectionDeparture(session, scope, AsyncMock())


class TestFailedAttempt:
    async def test_an_outage_is_tried_again_until_google_answers(
        self, session, access, provider
    ) -> None:
        connected = await _connect(session, access.org_id, access.member_id)
        await connection_ops.disconnect(session, access.member_id, access.org_id, connected.id)
        provider.tokens.revoke_failures = [(503, {}), (429, {"retry-after": "900"})]

        with pytest.raises(Retry) as first:
            await _run(_queued(provider), 1)
        with pytest.raises(Retry) as second:
            await _run(_queued(provider), 2)

        assert first.value.defer_score == CLEANUP_RETRY_DELAYS_SECONDS[0] * 1000
        # Google asked for a longer wait than ours.
        assert second.value.defer_score == 900 * 1000
        assert await _run(_queued(provider), 3) == CleanupStatus.DONE
        assert provider.tokens.revoked == [connected.token]

    async def test_attempts_end_before_the_sealed_tokens_leave_the_queue(
        self, session, access, provider
    ) -> None:
        connected = await _connect(session, access.org_id, access.member_id)
        await connection_ops.disconnect(session, access.member_id, access.org_id, connected.id)
        provider.tokens.revoke_failures = [(503, {})]

        last = len(CLEANUP_RETRY_DELAYS_SECONDS) + 1

        assert await _run(_queued(provider), last) == CleanupStatus.FAILED
        assert sum(CLEANUP_RETRY_DELAYS_SECONDS) < CLEANUP_LIFETIME_SECONDS
        assert provider.queue.await_args.kwargs["_expires"] == CLEANUP_LIFETIME_SECONDS

    async def test_a_refusal_is_not_repeated(self, session, access, provider) -> None:
        connected = await _connect(session, access.org_id, access.member_id)
        await connection_ops.disconnect(session, access.member_id, access.org_id, connected.id)
        provider.tokens.revoke_failures = [(403, {})]

        assert await _run(_queued(provider)) == CleanupStatus.FAILED

    async def test_a_reconnect_between_two_attempts_keeps_the_new_grant(
        self, session, access, provider
    ) -> None:
        connected = await _connect(session, access.org_id, access.member_id)
        await connection_ops.disconnect(session, access.member_id, access.org_id, connected.id)
        provider.tokens.revoke_failures = [(503, {})]
        with pytest.raises(Retry):
            await _run(_queued(provider), 1)
        await session.execute(
            update(CalendarConnection)
            .where(CalendarConnection.id == connected.id)
            .values(status=ConnectionStatus.ACTIVE, generation=CalendarConnection.generation + 1)
        )
        await session.commit()

        assert await _run(_queued(provider), 2) == CleanupStatus.SKIPPED

        assert provider.tokens.revoked == []


class TestOrganizationPurge:
    async def test_an_erased_members_grant_is_withdrawn_after_the_key_is_gone(
        self, session, access, provider
    ) -> None:
        connected = await _connect(session, access.other_org_id, access.outsider_id)
        await _departure(session, access.other_org_id, access.outsider_id, continues=False).run()
        await _forget_organization_key(session, access.other_org_id)

        queued = _queued(provider)
        assert connected.token not in repr(provider.queue.await_args)
        assert await _run(queued) == CleanupStatus.DONE
        assert provider.tokens.revoked == [connected.token]

    async def test_a_grant_still_waiting_when_the_organization_goes_later_is_withdrawn(
        self, session, access, provider
    ) -> None:
        connected = await _connect(session, access.org_id, access.member_id)
        await _departure(session, access.org_id, access.member_id, continues=True).run()
        provider.tokens.revoke_failures = [(503, {})]
        with pytest.raises(Retry):
            await _run(_queued(provider), 1)

        await _forget_organization_key(session, access.org_id)

        assert await _run(_queued(provider), 2) == CleanupStatus.DONE
        assert provider.tokens.revoked == [connected.token]

    async def test_an_ordinary_disconnect_is_sealed_with_the_organization_key(
        self, session, access, provider
    ) -> None:
        connected = await _connect(session, access.org_id, access.member_id)
        await connection_ops.disconnect(session, access.member_id, access.org_id, connected.id)

        assert _queued(provider)[-1] == CleanupSeal.ORGANIZATION
        await _forget_organization_key(session, access.org_id)
        assert await _run(_queued(provider)) == CleanupStatus.FAILED

    async def test_the_last_one_to_go_withdraws_what_former_members_left_connected(
        self, session, access, provider
    ) -> None:
        former = await _connect(session, access.other_org_id, access.member_id)
        waiting = await _connect(session, access.other_org_id, access.peer_id)
        own = await _connect(session, access.other_org_id, access.outsider_id)
        elsewhere = await _connect(session, access.org_id, access.admin_id)
        await session.execute(
            update(CalendarConnection)
            .where(CalendarConnection.id == waiting.id)
            .values(status=ConnectionStatus.REAUTH_REQUIRED)
        )
        await session.execute(
            update(Organization)
            .where(Organization.id == access.other_org_id)
            .values(deleted_at=datetime.now(UTC) - timedelta(days=31))
        )
        await session.commit()

        for _ in range(2):
            await _departure(session, access.other_org_id, access.outsider_id, continues=False).run()
        await purge_organization(
            session,
            access.other_org_id,
            storage=RecordingStorage(),
            search_indexer=recording_indexer(),
            actor_user_id=None,
        )
        await invalidate_org_dek_caches(access.other_org_id)

        queued = [call.args[1:] for call in provider.queue.await_args_list]
        assert [await _run(job) for job in queued] == [CleanupStatus.DONE] * 3
        assert sorted(provider.tokens.revoked) == sorted([former.token, waiting.token, own.token])
        assert await _status(session, elsewhere.id) == ConnectionStatus.ACTIVE

    async def test_a_former_member_stays_connected_while_anyone_is_left(
        self, session, access, provider
    ) -> None:
        former = await _connect(session, access.org_id, access.outsider_id)
        await _departure(session, access.org_id, access.member_id, continues=True).run()

        assert await _status(session, former.id) == ConnectionStatus.ACTIVE
        provider.queue.assert_not_awaited()

    async def test_an_unreadable_token_does_not_stop_the_erasure(
        self, session, access, provider
    ) -> None:
        connected = await _connect(session, access.other_org_id, access.member_id)
        await session.execute(
            update(CalendarConnection)
            .where(CalendarConnection.id == connected.id)
            .values(refresh_token_encrypted="v1:broken")
        )
        await session.commit()

        await _departure(session, access.other_org_id, access.outsider_id, continues=False).run()

        assert await _status(session, connected.id) == ConnectionStatus.DISCONNECTED
        provider.queue.assert_not_awaited()


class TestSharedGrant:
    """Google ends the whole grant of an account to an app, not one token of it."""

    async def test_a_grant_another_organization_runs_on_is_left_until_the_last_one_goes(
        self, session, access, provider
    ) -> None:
        account = generate_id().hex
        first = await _connect(session, access.org_id, access.member_id, account=account)
        second = await _connect(session, access.other_org_id, access.outsider_id, account=account)

        await connection_ops.disconnect(session, access.member_id, access.org_id, first.id)
        assert await _run(_queued(provider)) == CleanupStatus.SKIPPED
        assert provider.tokens.revoked == []

        await connection_ops.disconnect(session, access.outsider_id, access.other_org_id, second.id)
        assert await _run(_queued(provider)) == CleanupStatus.DONE
        assert provider.tokens.revoked == [second.token]

    async def test_someone_who_came_back_after_the_erasure_keeps_the_new_grant(
        self, session, access, provider
    ) -> None:
        erased = await _connect(session, access.org_id, access.member_id)
        await _departure(session, access.org_id, access.member_id, continues=True).run()
        assert (
            await session.scalar(
                select(func.count())
                .select_from(CalendarConnection)
                .where(CalendarConnection.id == erased.id)
            )
            == 0
        )
        await _connect(session, access.other_org_id, access.outsider_id, account=erased.account)

        assert await _run(_queued(provider)) == CleanupStatus.SKIPPED
        assert provider.tokens.revoked == []
