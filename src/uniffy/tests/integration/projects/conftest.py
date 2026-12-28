"""The projects integration suites share the access suite's seeded organization."""

import pytest_asyncio

from uniffy.tests.integration.access.conftest import (  # noqa: F401
    access,
    buffer,
    database,
    session,
    unread_job_queues,
    valkey_backend,
    valkey_namespace,
)
from uniffy.tests.integration.projects.synced_project import (
    create_synced_project,
    discard_time_records,
)


@pytest_asyncio.fixture(loop_scope="session")
async def project(session, access, buffer):
    """An open project of the member, built by the same operations a person uses."""
    created = await create_synced_project(session, access.org_id, access.member_id, buffer)
    try:
        yield created
    finally:
        await discard_time_records(session, access.org_id)
