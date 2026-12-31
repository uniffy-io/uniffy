"""Seed one organization at enterprise scale to measure request and job cost on real shapes.

Rows are bulk inserted in one transaction, so a failed run leaves no partial content. Nothing
reaches the search index, realtime snapshots or object storage, and sharing skips its audit.
"""

import time
from typing import Any
from uuid import UUID

from loguru import logger
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.config.settings import OrgSettingsOperations
from uniffy.core.models import Organization, User
from uniffy.core.models.projects.project import Project
from uniffy.core.search import SearchIndexer, WorkspaceSearch
from uniffy.domains.chat.cache import invalidate_cached_member_ids
from uniffy.domains.organizations.operations import OrganizationOperations
from uniffy.domains.projects.defaults import (
    stage_default_project_fields,
    stage_default_project_views,
)
from uniffy.infrastructure.database.session import close_db, init_db, open_session
from uniffy.infrastructure.search import MeiliSearchEngine
from uniffy.infrastructure.valkey.ops import close_ops_client, init_ops_client
from uniffy.scripts.org_scale.chat import seed_chat
from uniffy.scripts.org_scale.db import SeedConnection
from uniffy.scripts.org_scale.people import seed_people
from uniffy.scripts.org_scale.sizes import PRESETS, Scale, Size
from uniffy.scripts.org_scale.work import (
    seed_notes,
    seed_notifications,
    seed_projects,
    seed_tags,
    seed_tasks,
)

logger = logger.bind(component="scripts.org_scale.seed")

LAB_SLUG = "org-scale-lab"
LAB_NAME = "Org Scale Lab"
# Written when this script creates the lab. A slug alone proves nothing on a shared
# deployment, so an organization without the mark is never seeded.
SENTINEL_NAMESPACE = "seed"
SENTINEL_KEY = "org_scale_lab"
_COUNTED = (
    "login_organization_members",
    "chat_channels",
    "notes_notes",
    "projects_projects",
    "projects_tasks",
    "notifications",
    "permissions_content_members",
    "tags",
)


async def _mark(session: AsyncSession, organization_id: UUID) -> dict[str, Any] | None:
    marks = await OrgSettingsOperations(session).get_namespace(organization_id, SENTINEL_NAMESPACE)
    mark = marks.get(SENTINEL_KEY)
    return mark.value if mark is not None and isinstance(mark.value, dict) else None


async def _set_mark(session: AsyncSession, organization_id: UUID, value: dict[str, Any]) -> None:
    await OrgSettingsOperations(session).set(
        organization_id=organization_id,
        namespace=SENTINEL_NAMESPACE,
        key=SENTINEL_KEY,
        value=value,
    )


async def _lab(owner_email: str, slug: str) -> tuple[UUID, UUID, dict[str, Any]]:
    """The lab organization with ``owner_email`` as OWNER, created on the first run."""
    search = WorkspaceSearch(MeiliSearchEngine())
    await search.prepare()
    await search.startup()
    try:
        async with open_session() as session:
            owner = await session.scalar(select(User).where(User.email == owner_email))
            if owner is None:
                raise SystemExit(f"No user with email {owner_email!r}")
            organization = await session.scalar(
                select(Organization).where(Organization.slug == slug)
            )
            if organization is None:
                organization = await OrganizationOperations(session).create(
                    name=f"{LAB_NAME} ({slug})" if slug != LAB_SLUG else LAB_NAME,
                    slug=slug,
                    owner_user_id=owner.id,
                    search_indexer=SearchIndexer(search),
                )
                await _set_mark(session, organization.id, {"seeded": False})
                await session.commit()
            mark = await _mark(session, organization.id)
            if mark is None:
                raise SystemExit(
                    f"{slug} exists but this script did not create it; it is left untouched"
                )
            return organization.id, owner.id, mark
    finally:
        await search.shutdown()


async def _stage_project_defaults(session: AsyncSession, organization_id: UUID) -> None:
    projects = await session.scalars(
        select(Project).where(
            Project.organization_id == organization_id, Project.slug.like("scale-project-%")
        )
    )
    for project in projects:
        await stage_default_project_fields(session, project.id)
        project.default_view_id = await stage_default_project_views(session, project)
    await session.flush()


async def _step(name: str, started: float) -> float:
    now = time.monotonic()
    logger.info(f"{name} done in {now - started:.1f}s")
    return now


async def _seed_rows(
    session: AsyncSession, organization_id: UUID, owner_id: UUID, scale: Scale, seed_value: int
) -> None:
    # Through the session first: it opens the transaction lazily, and raw statements sent
    # before that would autocommit one by one. A million-row insert outlives the pool's
    # statement timeout by design.
    await session.execute(text("SET LOCAL statement_timeout = 0"))
    raw = await (await session.connection()).get_raw_connection()
    conn = SeedConnection(raw.driver_connection)
    await conn.execute("SELECT setseed($1::float8)", (seed_value % 1000) / 1000)
    at = time.monotonic()
    await seed_people(
        conn,
        organization_id=organization_id,
        owner_id=owner_id,
        members=scale.members,
        active=scale.active,
        teams=scale.teams,
    )
    at = await _step("people", at)
    await seed_chat(conn, organization_id=organization_id, owner_id=owner_id, scale=scale)
    at = await _step("chat", at)
    await seed_projects(conn, organization_id=organization_id, scale=scale)
    await _stage_project_defaults(session, organization_id)
    await seed_tasks(conn, organization_id=organization_id, scale=scale)
    at = await _step("projects", at)
    await seed_notes(conn, organization_id=organization_id, scale=scale)
    await seed_tags(conn, organization_id=organization_id, owner_id=owner_id, scale=scale)
    at = await _step("notes and tags", at)
    await seed_notifications(conn, organization_id=organization_id, owner_id=owner_id, scale=scale)
    await _step("notifications", at)


async def _counts(session: AsyncSession, organization_id: UUID) -> dict[str, int]:
    counts: dict[str, int] = {}
    for table in _COUNTED:
        counts[table] = await session.scalar(
            text(f"SELECT count(*) FROM {table} WHERE organization_id = :org"),  # noqa: S608
            {"org": organization_id},
        )
    counts["chat_messages"] = await session.scalar(
        text(
            "SELECT count(*) FROM chat_messages m JOIN chat_channels c ON c.id = m.channel_id "
            "WHERE c.organization_id = :org"
        ),
        {"org": organization_id},
    )
    return counts


def lab_slug(size: Size) -> str:
    return LAB_SLUG if size == Size.LARGE else f"{LAB_SLUG}-{size.value}"


async def seed(*, owner_email: str, size: Size, seed_value: int) -> None:
    scale = PRESETS[size]
    slug = lab_slug(size)
    await init_db(application_name="org-scale-seed")
    await init_ops_client()
    try:
        organization_id, owner_id, mark = await _lab(owner_email, slug)
        if mark.get("seeded"):
            logger.info(f"{slug} is already seeded: {mark.get('counts')}")
            return
        started = time.monotonic()
        async with open_session() as session:
            await _seed_rows(session, organization_id, owner_id, scale, seed_value)
            counts = await _counts(session, organization_id)
            await _set_mark(session, organization_id, {"seeded": True, "counts": counts})
            await session.commit()
        default_channels = await _default_channels(organization_id)
        for channel_id in default_channels:
            # The roster cache still holds the owner alone from when the organization was made.
            await invalidate_cached_member_ids(channel_id)
        async with open_session() as session:
            await session.execute(text("ANALYZE"))
            await session.commit()
        logger.info(
            f"Seeded {slug} ({organization_id}) in {time.monotonic() - started:.0f}s: {counts}"
        )
    finally:
        await close_ops_client()
        await close_db()


async def _default_channels(organization_id: UUID) -> list[UUID]:
    async with open_session() as session:
        rows = await session.execute(
            text("SELECT id FROM chat_channels WHERE organization_id = :org AND is_default"),
            {"org": organization_id},
        )
        return [row[0] for row in rows]
