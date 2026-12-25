"""Provider cleanup after a committed disconnect, fenced against a later reconnect."""

from dataclasses import dataclass, field
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any
from uuid import UUID

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.crypto import CryptoError, DeploymentCipher
from uniffy.core.crypto.org_cipher import OrgCipher
from uniffy.core.jobs import JobEnqueueOutcome, enqueue_job_reconnecting
from uniffy.core.json_codec import dumps_str, loads
from uniffy.core.models.calendar.connection import (
    CalendarConnection,
    CalendarProvider,
    ConnectedCalendar,
    ConnectionStatus,
    SyncFailure,
)
from uniffy.domains.scheduling.calendar.connections.channels import ChannelRef, stop_channels
from uniffy.domains.scheduling.calendar.connections.clients import ProviderClient, client_for
from uniffy.domains.scheduling.calendar.connections.credentials import (
    CredentialSource,
    ProviderCredentials,
)
from uniffy.domains.scheduling.calendar.connections.providers.base import ProviderError
from uniffy.domains.scheduling.calendar.jobs.contracts import (
    CLEANUP_CALENDAR_CONNECTION,
    CLEANUP_LIFETIME_SECONDS,
    CleanupSeal,
)

logger = logger.bind(component="scheduling.calendar.connections.cleanup")

_TRANSIENT_FAILURES = frozenset({SyncFailure.UNREACHABLE, SyncFailure.RATE_LIMITED})
_SERVER_ERROR = 500
# The states in which a connection still uses the grant it was given.
_USES_GRANT = (ConnectionStatus.ACTIVE, ConnectionStatus.PAUSED)


class CleanupStatus(StrEnum):
    DONE = "done"
    SKIPPED = "skipped"
    FAILED = "failed"


class CleanupDeferred(Exception):
    """The provider could not answer now; ``retry_after`` is set when it asked us to wait."""

    def __init__(self, retry_after: float | None = None) -> None:
        self.retry_after = retry_after
        super().__init__("calendar cleanup deferred")


@dataclass(frozen=True, slots=True)
class SealedCleanup:
    """Everything the provider has to be told, readable without any row of the organization."""

    payload: str = field(repr=False)
    seal: CleanupSeal


async def seal_cleanup(
    session: AsyncSession,
    connection: CalendarConnection,
    rows: list[ConnectedCalendar],
    *,
    outlives_organization: bool = False,
) -> SealedCleanup | None:
    """A purge takes the organization's key along, so work that may have to outlive it is sealed
    with the deployment's. None when there is no token left to withdraw.
    """
    if not connection.access_token_encrypted and not connection.refresh_token_encrypted:
        return None
    organization_id = connection.organization_id
    org_cipher = OrgCipher(session)

    async def opened(ciphertext: str | None) -> str | None:
        return await org_cipher.decrypt(organization_id, ciphertext) if ciphertext else None

    try:
        payload = dumps_str({
            "provider": connection.provider.value,
            "provider_account_id": connection.provider_account_id,
            "client_fingerprint": connection.client_fingerprint,
            "access_token": await opened(connection.access_token_encrypted),
            "refresh_token": await opened(connection.refresh_token_encrypted),
            "access_token_expires_at": (
                connection.access_token_expires_at.isoformat()
                if connection.access_token_expires_at
                else None
            ),
            "channels": [
                {"channel_id": row.push_channel_id, "resource_id": row.push_resource_id}
                for row in rows
                if row.push_channel_id
            ],
        })
    except CryptoError as exc:
        # Disconnecting must still work; the member can withdraw the grant at the provider.
        logger.error(
            "Calendar tokens unreadable, nothing to revoke",
            connection_id=str(connection.id),
            error_type=type(exc).__name__,
        )
        return None
    if outlives_organization:
        return SealedCleanup(
            await DeploymentCipher(session).encrypt(payload), CleanupSeal.DEPLOYMENT
        )
    return SealedCleanup(
        await org_cipher.encrypt(organization_id, payload), CleanupSeal.ORGANIZATION
    )


async def enqueue_cleanup(
    connection_id: UUID, organization_id: UUID, generation: int, sealed: SealedCleanup | None
) -> None:
    if sealed is None:
        return
    try:
        result = await enqueue_job_reconnecting(
            CLEANUP_CALENDAR_CONNECTION,
            str(connection_id),
            str(organization_id),
            generation,
            sealed.payload,
            sealed.seal.value,
            _job_id=f"calendar-disconnect:{connection_id}:{generation}",
            _expires=CLEANUP_LIFETIME_SECONDS,
        )
        if result.outcome not in (JobEnqueueOutcome.ENQUEUED, JobEnqueueOutcome.DEDUPLICATED):
            logger.warning(
                "Calendar provider cleanup was not queued", connection_id=str(connection_id)
            )
    except Exception as exc:
        logger.warning("Calendar provider cleanup queue unavailable", error_type=type(exc).__name__)


async def run_cleanup(
    session: AsyncSession,
    connection_id: UUID,
    organization_id: UUID,
    generation: int,
    sealed: SealedCleanup,
    *,
    first_attempt: bool = True,
) -> CleanupStatus:
    """Raises ``CleanupDeferred`` for a failure worth repeating; every attempt is fenced anew."""
    connection = await session.scalar(
        select(CalendarConnection).where(
            CalendarConnection.id == connection_id,
            CalendarConnection.organization_id == organization_id,
        )
    )
    # An erased account's row is gone by now; the sealed payload still names whose grant to revoke.
    fenced = connection is not None and (
        connection.generation != generation or connection.status != ConnectionStatus.DISCONNECTED
    )
    if fenced:
        await session.rollback()
        return CleanupStatus.SKIPPED
    payload = await _open(session, organization_id, sealed)
    grant_in_use = await _grant_in_use(session, payload)
    await session.rollback()
    client = _token_client(CalendarProvider(payload["provider"]))
    access_token, expiry = payload["access_token"], payload["access_token_expires_at"]
    usable = access_token and expiry and datetime.fromisoformat(expiry) > datetime.now(UTC)
    if first_attempt and usable and payload["channels"]:
        await stop_channels(
            client, access_token, [ChannelRef(**item) for item in payload["channels"]]
        )
    if grant_in_use:
        return CleanupStatus.SKIPPED
    if payload["refresh_token"]:
        try:
            await client.revoke(payload["refresh_token"])
        except ProviderError as exc:
            if _transient(exc):
                raise CleanupDeferred(exc.retry_after) from None
            logger.warning(
                "Calendar token revoke refused", provider=payload["provider"], status=exc.status
            )
            return CleanupStatus.FAILED
    return CleanupStatus.DONE


async def _open(
    session: AsyncSession, organization_id: UUID, sealed: SealedCleanup
) -> dict[str, Any]:
    if sealed.seal is CleanupSeal.DEPLOYMENT:
        return loads(await DeploymentCipher(session).decrypt(sealed.payload))
    return loads(await OrgCipher(session).decrypt(organization_id, sealed.payload))


async def _grant_in_use(session: AsyncSession, payload: dict[str, Any]) -> bool:
    """A revoke ends the provider account's whole grant to an app, so one that another live
    connection runs on stays: the person signed in again, or uses it in another organization.
    """
    found = await session.scalar(
        select(CalendarConnection.id)
        .where(
            CalendarConnection.provider == CalendarProvider(payload["provider"]),
            CalendarConnection.provider_account_id == payload["provider_account_id"],
            CalendarConnection.client_fingerprint == payload["client_fingerprint"],
            CalendarConnection.status.in_(_USES_GRANT),
        )
        .limit(1)
    )
    return found is not None


def _token_client(provider: CalendarProvider) -> ProviderClient:
    """Revoking a token and stopping a channel take the token alone, so the app's credentials,
    which a purge removes with the organization's settings, are not needed.
    """
    return client_for(
        ProviderCredentials(
            provider=provider,
            client_id="",
            client_secret="",
            source=CredentialSource.DEPLOYMENT,
        )
    )


def _transient(exc: ProviderError) -> bool:
    return exc.failure in _TRANSIENT_FAILURES or (
        exc.status is not None and exc.status >= _SERVER_ERROR
    )
