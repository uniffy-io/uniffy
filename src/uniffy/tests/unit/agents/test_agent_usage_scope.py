"""Usage stats return the caller's own runs unless an organization admin asks for all of them."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from connectrpc.code import Code
from connectrpc.errors import ConnectError
from uniffy_proto.agents.v1.runtime_pb import (
    GetUsageStatsRequest,
    GetUsageStatsResponse,
    UsageScope,
)

from uniffy.core.models.login.organization_member import OrganizationRole
from uniffy.core.types import generate_id
from uniffy.domains.agents.runtime.handlers import RuntimeHandlers

_HANDLERS = "uniffy.domains.agents.runtime.handlers"
_ORGANIZATIONS = "uniffy.domains.organizations.operations"

ORG = generate_id()
ACTOR = generate_id()


@asynccontextmanager
async def _session() -> AsyncIterator[MagicMock]:
    yield MagicMock()


async def _read(role: OrganizationRole | None, scope: UsageScope) -> AsyncMock:
    stats = AsyncMock(return_value={})
    membership = SimpleNamespace(role=role) if role is not None else None
    with (
        patch(f"{_HANDLERS}.current_user_id", return_value=ACTOR),
        patch(f"{_HANDLERS}.resolve_organization_id", return_value=ORG),
        patch(f"{_HANDLERS}.open_session", _session),
        patch(f"{_ORGANIZATIONS}.get_active_membership", AsyncMock(return_value=membership)),
        patch(f"{_HANDLERS}.UsageOperations", return_value=SimpleNamespace(get_usage_stats=stats)),
        patch(f"{_HANDLERS}.usage_stats_to_proto", return_value=GetUsageStatsResponse()),
    ):
        try:
            await RuntimeHandlers.get_usage_stats(
                MagicMock(),
                GetUsageStatsRequest(organization_id=str(ORG), scope=scope),
                MagicMock(),
            )
        except ConnectError:
            stats.assert_not_awaited()
            raise
    return stats


@pytest.mark.parametrize("role", list(OrganizationRole))
@pytest.mark.parametrize("scope", [UsageScope.UNSPECIFIED, UsageScope.PERSONAL])
async def test_personal_usage_is_the_callers_own_for_every_role(
    role: OrganizationRole, scope: UsageScope
) -> None:
    stats = await _read(role, scope)

    assert stats.await_args.kwargs["user_id"] == ACTOR
    assert stats.await_args.kwargs["organization_id"] == ORG


@pytest.mark.parametrize("role", [OrganizationRole.ADMIN, OrganizationRole.OWNER])
async def test_an_admin_reads_organization_usage(role: OrganizationRole) -> None:
    stats = await _read(role, UsageScope.ORGANIZATION)

    assert stats.await_args.kwargs["user_id"] is None
    assert stats.await_args.kwargs["organization_id"] == ORG


@pytest.mark.parametrize("role", [OrganizationRole.MEMBER, None])
async def test_organization_usage_is_refused_without_the_admin_role(
    role: OrganizationRole | None,
) -> None:
    with pytest.raises(ConnectError) as refused:
        await _read(role, UsageScope.ORGANIZATION)

    assert refused.value.code == Code.PERMISSION_DENIED


async def test_personal_usage_is_refused_without_a_membership() -> None:
    with pytest.raises(ConnectError) as refused:
        await _read(None, UsageScope.PERSONAL)

    assert refused.value.code == Code.PERMISSION_DENIED
