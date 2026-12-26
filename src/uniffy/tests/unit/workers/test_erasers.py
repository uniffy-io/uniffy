"""The erasure job's composition: every eraser and what succession needs to resolve content."""

import importlib
from types import ModuleType

import pytest

from uniffy.core.types import ContentType
from uniffy.core.users.erasure import organization_erasers
from uniffy.domains.agents.registration import register_agent_content
from uniffy.domains.scheduling.rooms.registration import register_room_content
from uniffy.workers.erasers import register_account_erasers


@pytest.fixture(scope="module")
def content_registry() -> ModuleType:
    """What the worker's startup installs before the erasure job runs."""
    register_account_erasers()
    register_agent_content()
    register_room_content()
    return importlib.import_module("uniffy.core.content.registry")


def test_every_domain_eraser_is_installed_in_run_order(content_registry: ModuleType) -> None:
    assert list(organization_erasers()) == [
        "calendar",
        "rooms",
        "projects",
        "agents",
        "notes",
        "chat",
        "files",
        "comments",
    ]


@pytest.mark.parametrize(
    "content_type", [ContentType.ROOM, ContentType.AGENT, ContentType.AGENT_CRON_TASK]
)
def test_succession_can_load_rooms_agents_and_cron_tasks(
    content_registry: ModuleType, content_type: ContentType
) -> None:
    assert content_registry.find_content_loader(content_type) is not None


def test_a_cron_task_changes_its_execution_identity_with_its_owner(
    content_registry: ModuleType,
) -> None:
    assert content_registry.find_ownership_transfer_hook(ContentType.AGENT_CRON_TASK) is not None
