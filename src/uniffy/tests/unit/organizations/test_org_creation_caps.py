"""Every organization creation path stages its billing caps inside the creation transaction."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from uniffy.core.models.login.organization import Organization
from uniffy.core.types import generate_id
from uniffy.domains.organizations.operations import OrganizationOperations

_MODULE = "uniffy.domains.organizations.operations"


async def test_stage_organization_stages_new_organization_caps() -> None:
    owner_lookup = MagicMock()
    owner_lookup.scalar_one_or_none.return_value = SimpleNamespace(id=generate_id())
    session = MagicMock()
    session.flush = AsyncMock()
    session.execute = AsyncMock(return_value=owner_lookup)
    session.commit = AsyncMock()
    stage_caps = AsyncMock()

    with (
        patch(f"{_MODULE}.OrgCipher", return_value=MagicMock(provision=AsyncMock())),
        patch(f"{_MODULE}.stage_personal_attachments_folder", AsyncMock()),
        patch(f"{_MODULE}.create_default_presets", AsyncMock()),
        patch(f"{_MODULE}.create_default_tag_filter_presets", AsyncMock()),
        patch(
            f"{_MODULE}.ChatChannelOperations",
            return_value=MagicMock(stage_channel=AsyncMock(return_value=MagicMock())),
        ),
        patch(f"{_MODULE}.stage_default_agent", AsyncMock(return_value=MagicMock())),
        patch(f"{_MODULE}.write_audit_event", AsyncMock()),
        patch(f"{_MODULE}.stage_new_organization_caps", stage_caps),
    ):
        staged = await OrganizationOperations(session).stage_organization(
            "Acme", "acme", generate_id()
        )

    stage_caps.assert_awaited_once()
    staged_session, organization = stage_caps.await_args.args
    assert staged_session is session
    assert isinstance(organization, Organization)
    assert organization is staged.organization
    session.commit.assert_not_awaited()
