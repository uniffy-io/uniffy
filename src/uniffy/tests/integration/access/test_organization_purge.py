"""Purging a deleted organization on real rows."""

from datetime import UTC, datetime
from uuid import UUID

import pytest
from sqlalchemy import Uuid, bindparam, func, select, text, update

from uniffy.core.audit.actions import Action
from uniffy.core.errors import FailedPreconditionError
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.user import User
from uniffy.core.models.login.user_session import UserSession
from uniffy.core.types import AccessMode
from uniffy.domains.organizations.lifecycle import stage_organization_restore
from uniffy.domains.organizations.purge import build_purge_plan, purge_organization
from uniffy.tests.integration.access.conftest import _note
from uniffy.tests.integration.access.recording_search import recording_indexer
from uniffy.tests.integration.access.recording_storage import RecordingStorage

pytestmark = pytest.mark.asyncio(loop_scope="session")


async def _soft_delete(session, organization_id: UUID) -> None:
    await session.execute(
        update(Organization)
        .where(Organization.id == organization_id)
        .values(deleted_at=datetime.now(UTC))
    )
    await session.commit()


async def _rows_left(session, organization_id: UUID) -> dict[str, int]:
    left: dict[str, int] = {}
    for step in build_purge_plan():
        if not step.statement.startswith("DELETE"):
            continue
        predicate = step.statement.split(" WHERE ", 1)[1]
        count = (
            await session.execute(
                text(f'SELECT count(*) FROM "{step.table}" WHERE {predicate}').bindparams(
                    bindparam("organization_id", type_=Uuid())
                ),
                {"organization_id": organization_id},
            )
        ).scalar_one()
        if count:
            left[step.table] = count
    return left


async def _purge(session, organization_id: UUID, storage: RecordingStorage | None = None) -> bool:
    return await purge_organization(
        session,
        organization_id,
        storage=storage or RecordingStorage(),
        search_indexer=recording_indexer(),
        actor_user_id=None,
    )


async def test_a_live_organization_is_refused(session, access) -> None:
    with pytest.raises(FailedPreconditionError):
        await _purge(session, access.other_org_id)
    await session.rollback()

    assert await _rows_left(session, access.other_org_id) != {}


async def test_everything_of_the_organization_goes_and_nothing_else(session, access) -> None:
    session.add_all([
        _note(
            access.other_org_id,
            access.outsider_id,
            "Outsider private",
            access_mode=AccessMode.OWNER_ONLY,
        ),
        UserSession(user_id=access.outsider_id, organization_id=access.other_org_id),
    ])
    await session.commit()
    untouched_before = await _rows_left(session, access.org_id)
    await _soft_delete(session, access.other_org_id)
    storage = RecordingStorage()

    assert await _purge(session, access.other_org_id, storage) is True

    assert await _rows_left(session, access.other_org_id) == {}
    assert storage.prefixes == [f"{access.other_org_id}/"]
    assert await _rows_left(session, access.org_id) == untouched_before
    owner_still_exists = (
        await session.execute(
            select(func.count()).select_from(User).where(User.id == access.outsider_id)
        )
    ).scalar_one()
    assert owner_still_exists == 1
    detached = (
        (
            await session.execute(
                select(UserSession.organization_id).where(UserSession.user_id == access.outsider_id)
            )
        )
        .scalars()
        .all()
    )
    assert detached == [None]
    recorded = (
        await session.execute(
            select(func.count())
            .select_from(AuditEvent)
            .where(
                AuditEvent.action == Action.ORGANIZATION_PURGED,
                AuditEvent.resource_id == access.other_org_id,
            )
        )
    ).scalar_one()
    assert recorded == 1

    await session.execute(
        text("DELETE FROM login_user_sessions WHERE user_id = :user_id").bindparams(
            bindparam("user_id", type_=Uuid())
        ),
        {"user_id": access.outsider_id},
    )
    await session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))
    await session.execute(
        text("DELETE FROM audit_events WHERE resource_id = :organization_id").bindparams(
            bindparam("organization_id", type_=Uuid())
        ),
        {"organization_id": access.other_org_id},
    )
    await session.commit()


async def test_a_second_purge_finds_nothing(session, access) -> None:
    await _soft_delete(session, access.other_org_id)
    await _purge(session, access.other_org_id)

    assert await _purge(session, access.other_org_id) is False

    await session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))
    await session.execute(
        text("DELETE FROM audit_events WHERE resource_id = :organization_id").bindparams(
            bindparam("organization_id", type_=Uuid())
        ),
        {"organization_id": access.other_org_id},
    )
    await session.commit()


async def test_an_organization_whose_purge_has_started_cannot_be_restored(session, access) -> None:
    organization = (
        await session.execute(select(Organization).where(Organization.id == access.other_org_id))
    ).scalar_one()
    organization.deleted_at = datetime.now(UTC)
    organization.purge_started_at = datetime.now(UTC)

    with pytest.raises(FailedPreconditionError):
        await stage_organization_restore(
            session, organization, actor_user_id=access.outsider_id, reason="changed my mind"
        )
    await session.rollback()
