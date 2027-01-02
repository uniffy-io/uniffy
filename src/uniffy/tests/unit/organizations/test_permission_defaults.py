from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID

import pytest

from uniffy.core.converters.common_proto import content_type_to_proto
from uniffy.core.events import realtime as realtime_events
from uniffy.core.models.permissions.org_permission_defaults import (
    OrganizationPermissionDefaults,
)
from uniffy.core.realtime import publisher as realtime_publisher
from uniffy.core.types import AccessMode, ContentRole, ContentType, generate_id
from uniffy.domains.organizations import operations as operations_module
from uniffy.domains.organizations.operations import OrganizationOperations
from uniffy.domains.permissions.jobs.contracts import REINDEX_ORG_CONTENT_FOR_DEFAULTS


async def test_defaults_change_enqueues_content_reindex_on_core_queue() -> None:
    organization_id = generate_id()
    user_id = generate_id()
    defaults = OrganizationPermissionDefaults(
        organization_id=organization_id,
        content_type=ContentType.NOTE,
        default_access_mode=AccessMode.OWNER_ONLY,
        updated_by_user_id=user_id,
    )
    query_result = MagicMock()
    query_result.scalar_one_or_none.return_value = defaults
    session = AsyncMock()
    session.execute.return_value = query_result

    operations = OrganizationOperations.__new__(OrganizationOperations)
    operations._session = session
    operations.require_org_admin = AsyncMock()

    enqueue = AsyncMock()
    with (
        patch("uniffy.domains.organizations.operations.enqueue_job", enqueue),
        patch(
            "uniffy.domains.organizations.operations.write_audit_event",
            new=AsyncMock(),
        ),
        patch(
            "uniffy.core.realtime.publisher.publish_defaults_changed",
            new=AsyncMock(),
        ),
    ):
        updated = await operations.update_permission_defaults(
            user_id,
            organization_id,
            ContentType.NOTE,
            default_access_mode=AccessMode.OPEN_TO_ORG,
            default_baseline_role=ContentRole.VIEWER,
        )

    assert updated is defaults
    run_id = str(int(defaults.updated_at.timestamp() * 1_000_000))
    enqueue.assert_awaited_once_with(
        REINDEX_ORG_CONTENT_FOR_DEFAULTS,
        str(organization_id),
        ContentType.NOTE.value,
        None,
        run_id,
        _job_id=f"reindex_defaults:{organization_id}:{ContentType.NOTE.value}:{run_id}",
    )


OPEN = AccessMode.OPEN_TO_ORG
MEMBERS = AccessMode.EXPLICIT_MEMBERS
PRIVATE = AccessMode.OWNER_ONLY
VIEWER = ContentRole.VIEWER
EDITOR = ContentRole.EDITOR


async def _organization_events(
    monkeypatch: pytest.MonkeyPatch,
    organization_id: UUID,
    stored: tuple[AccessMode, ContentRole | None] | None,
    change: tuple[AccessMode | None, ContentRole | None],
) -> list[dict]:
    row = stored and OrganizationPermissionDefaults(
        organization_id=organization_id,
        content_type=ContentType.NOTE,
        default_access_mode=stored[0],
        default_baseline_role=stored[1],
        updated_by_user_id=generate_id(),
    )
    session = AsyncMock()
    session.add = MagicMock()
    session.execute.return_value = MagicMock(
        scalar_one_or_none=MagicMock(return_value=row), first=MagicMock(return_value=stored)
    )
    operations = OrganizationOperations.__new__(OrganizationOperations)
    operations._session = session
    operations.require_org_admin = AsyncMock()
    sent: list[dict] = []

    async def publish(channel: str, payload: dict) -> None:
        if channel == f"content:{organization_id}":
            sent.append(payload)

    monkeypatch.setattr(realtime_events, "publish_to_channel", publish)
    monkeypatch.setattr(realtime_publisher, "publish_to_channel", publish)
    monkeypatch.setattr(operations_module, "enqueue_job", AsyncMock())
    monkeypatch.setattr(operations_module, "write_audit_event", AsyncMock())
    await operations.update_permission_defaults(
        generate_id(), organization_id, ContentType.NOTE, *change
    )
    return sent


@pytest.mark.parametrize(
    ("stored", "change"),
    [
        pytest.param((OPEN, VIEWER), (None, EDITOR), id="role-raised"),
        pytest.param((OPEN, EDITOR), (PRIVATE, None), id="closed"),
        pytest.param((MEMBERS, None), (OPEN, VIEWER), id="opened"),
        pytest.param(None, (OPEN, VIEWER), id="first-change-of-the-shipped-default"),
    ],
)
async def test_the_organization_hears_once_that_the_role_it_inherits_changed(
    monkeypatch: pytest.MonkeyPatch, stored, change
) -> None:
    organization_id = generate_id()

    assert await _organization_events(monkeypatch, organization_id, stored, change) == [
        {
            "_type": "content_access_changed",
            "content_type": content_type_to_proto(ContentType.NOTE),
            "content_id": "",
            "action": "access_mode_changed",
            "organization_id": str(organization_id),
        }
    ]


@pytest.mark.parametrize(
    ("stored", "change"),
    [
        pytest.param((OPEN, EDITOR), (OPEN, EDITOR), id="same-policy"),
        pytest.param((PRIVATE, None), (MEMBERS, None), id="never-open"),
        pytest.param(None, (OPEN, EDITOR), id="shipped-default-stored"),
    ],
)
async def test_the_organization_hears_nothing_while_the_role_it_inherits_stays(
    monkeypatch: pytest.MonkeyPatch, stored, change
) -> None:
    assert await _organization_events(monkeypatch, generate_id(), stored, change) == []
