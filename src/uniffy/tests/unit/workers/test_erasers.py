"""The erasure job's composition: every eraser and what succession needs to resolve content."""

import importlib
from types import ModuleType

import pytest

from uniffy.core.types import ContentType
from uniffy.core.users.erasure import organization_erasers
from uniffy.workers.erasers import register_account_erasers


@pytest.fixture(scope="module")
def content_registry() -> ModuleType:
    """Read after the worker's own imports, so it holds what the job finds and nothing more."""
    register_account_erasers()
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
def test_content_with_no_registration_call_of_its_own_is_still_loadable(
    content_registry: ModuleType, content_type: ContentType
) -> None:
    """Notes, files, projects and calendars are installed by the worker's startup; these three
    install themselves when their module is imported, which only the erasers make certain.
    """
    assert content_registry.find_content_loader(content_type) is not None


def test_a_cron_task_changes_its_execution_identity_with_its_owner(
    content_registry: ModuleType,
) -> None:
    assert content_registry.find_ownership_transfer_hook(ContentType.AGENT_CRON_TASK) is not None
