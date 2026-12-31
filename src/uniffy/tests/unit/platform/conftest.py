from collections.abc import Iterator
from unittest.mock import AsyncMock, patch
from uuid import UUID

import pytest

from uniffy.core.models.settings.deployment_setting import DeploymentSetting
from uniffy.domains.users.operations import UserOperations


class DeploymentSettingsStore:
    """Stands in for the deployment_settings table behind every reader and writer."""

    def __init__(self) -> None:
        self.rows: dict[tuple[str, str], DeploymentSetting] = {}

    def __call__(self, session: object) -> DeploymentSettingsStore:
        return self

    async def get_namespace(self, namespace: str) -> dict[str, DeploymentSetting]:
        return {key: row for (ns, key), row in self.rows.items() if ns == namespace}

    async def set(
        self,
        *,
        namespace: str,
        key: str,
        value: object,
        is_secret: bool = False,
        updated_by_user_id: UUID | None = None,
    ) -> None:
        self.rows[namespace, key] = DeploymentSetting(
            namespace=namespace,
            key=key,
            value=value,
            is_secret=is_secret,
            updated_by_user_id=updated_by_user_id,
        )

    async def delete_key(self, *, namespace: str, key: str) -> bool:
        return self.rows.pop((namespace, key), None) is not None


@pytest.fixture
def store(monkeypatch: pytest.MonkeyPatch) -> Iterator[DeploymentSettingsStore]:
    for name in ("UNIFFY_ALLOW_ORG_CREATION", "UNIFFY_ALLOW_PUBLIC_REGISTRATION", "UNIFFY_ACCOUNT_DELETION_GRACE_DAYS"):
        monkeypatch.delenv(name, raising=False)
    fake = DeploymentSettingsStore()
    with (
        patch("uniffy.domains.platform.config.operations.DeploymentSettingsOperations", fake),
        patch("uniffy.core.config.org_creation.DeploymentSettingsOperations", fake),
        patch("uniffy.core.config.registration.DeploymentSettingsOperations", fake),
        patch("uniffy.core.config.account_deletion.DeploymentSettingsOperations", fake),
        patch.object(UserOperations, "require_system_admin", AsyncMock()),
    ):
        yield fake
