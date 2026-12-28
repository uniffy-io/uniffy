"""Clients hear about a project once per change a person made, however often it commits."""

from unittest.mock import AsyncMock

import pytest

from uniffy.core.events.realtime import ContentAccessAction
from uniffy.core.types import generate_id
from uniffy.domains.projects import changes
from uniffy.domains.projects.changes import one_change_event, tasks_changed

ORG, FIRST, SECOND = generate_id(), generate_id(), generate_id()


@pytest.fixture
def publish(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    publish = AsyncMock()
    monkeypatch.setattr(changes, "publish_content_access_changed", publish)
    return publish


def _published(publish: AsyncMock) -> list:
    return [call.kwargs["content_id"] for call in publish.await_args_list]


async def test_a_lone_change_goes_out_at_once_for_streams_to_filter(publish) -> None:
    await tasks_changed(ORG, FIRST)

    event = publish.await_args.kwargs
    assert event["action"] == ContentAccessAction.TASKS_CHANGED
    assert (event["organization_id"], event["content_id"]) == (ORG, FIRST)
    assert "target_user_ids" not in event


async def test_changes_inside_one_operation_leave_as_one_event_per_project(publish) -> None:
    async with one_change_event():
        for project_id in (FIRST, SECOND, FIRST):
            await tasks_changed(ORG, project_id)
        publish.assert_not_awaited()

    assert _published(publish) == [FIRST, SECOND]


async def test_a_nested_operation_joins_the_outer_one(publish) -> None:
    async with one_change_event():
        for _ in range(3):
            async with one_change_event():
                await tasks_changed(ORG, FIRST)
        publish.assert_not_awaited()
    assert _published(publish) == [FIRST]

    await tasks_changed(ORG, SECOND)
    assert _published(publish) == [FIRST, SECOND]


async def test_what_was_saved_before_a_failure_is_still_announced(publish) -> None:
    with pytest.raises(RuntimeError, match="half way"):
        async with one_change_event():
            await tasks_changed(ORG, FIRST)
            raise RuntimeError("half way")
    assert _published(publish) == [FIRST]


async def test_an_operation_that_changed_nothing_is_silent(publish) -> None:
    async with one_change_event():
        pass
    publish.assert_not_awaited()


async def test_a_failed_publish_does_not_fail_the_saved_change(publish) -> None:
    publish.side_effect = [ConnectionError("no Valkey"), None]
    async with one_change_event():
        await tasks_changed(ORG, FIRST)
        await tasks_changed(ORG, SECOND)
    assert _published(publish) == [FIRST, SECOND]
