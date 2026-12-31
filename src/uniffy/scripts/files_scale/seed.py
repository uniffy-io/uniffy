"""Seed one organization with tens of thousands of files to measure list and tree query plans.

Rows are bulk inserted, so the files have no stored bytes and no search documents, and the
grants skip the sharing audit. Running it again against a seeded organization changes nothing.
"""

import random
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from loguru import logger
from sqlalchemy import Table, and_, delete, func, insert, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.config.settings import OrgSettingsOperations
from uniffy.core.models import Organization, User
from uniffy.core.models.files.file import File
from uniffy.core.models.files.folder import Folder
from uniffy.core.models.login.group import Group
from uniffy.core.models.login.group_member import GroupMember
from uniffy.core.models.login.organization_member import OrganizationRole
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.tags.tag import Tag, TagAssignment
from uniffy.core.search import SearchIndexer, WorkspaceSearch
from uniffy.core.types import ContentType
from uniffy.domains.files.quota.usage import stage_usage_recount
from uniffy.domains.organizations.operations import OrganizationOperations
from uniffy.infrastructure.database.session import close_db, init_db, open_session
from uniffy.infrastructure.search import MeiliSearchEngine
from uniffy.scripts.files_scale.rows import (
    LAB_BUCKET,
    Row,
    file_rows,
    folder_rows,
    grant_rows,
    tag_assignment_rows,
    word,
)

logger = logger.bind(component="scripts.files_scale.seed")

LAB_SLUG = "files-scale-lab"
LAB_NAME = "Files Scale Lab"
LAB_GROUP_SLUG = "lab-reviewers"
TAG_SLUG_PREFIX = "lab-"
# Written when this script creates the lab. A slug alone proves nothing on a shared
# deployment, so an organization without the mark is never seeded or cleared.
SENTINEL_NAMESPACE = "seed"
SENTINEL_KEY = "files_scale_lab"
# The Free plan admits five members, the owner included.
MEMBER_COUNT = 4
TAG_COUNT = 100
BATCH_SIZE = 5_000


@dataclass(frozen=True, slots=True)
class SeededRows:
    """What the last run wrote beside the lab-bucket files, so a reset removes only that."""

    folder_ids: tuple[UUID, ...] = ()
    tag_ids: tuple[UUID, ...] = ()
    group_id: UUID | None = None

    def to_json(self) -> dict[str, Any]:
        return {
            "folder_ids": [str(folder_id) for folder_id in self.folder_ids],
            "tag_ids": [str(tag_id) for tag_id in self.tag_ids],
            "group_id": str(self.group_id) if self.group_id else None,
        }

    @classmethod
    def from_json(cls, value: Any) -> SeededRows:
        if not isinstance(value, dict):
            return cls()
        group_id = value.get("group_id")
        return cls(
            folder_ids=tuple(UUID(folder_id) for folder_id in value.get("folder_ids", ())),
            tag_ids=tuple(UUID(tag_id) for tag_id in value.get("tag_ids", ())),
            group_id=UUID(group_id) if group_id else None,
        )


async def _seeded_rows(session: AsyncSession, organization_id: UUID) -> SeededRows | None:
    """The lab's mark, or None for an organization this script did not create."""
    marks = await OrgSettingsOperations(session).get_namespace(organization_id, SENTINEL_NAMESPACE)
    mark = marks.get(SENTINEL_KEY)
    return SeededRows.from_json(mark.value) if mark is not None else None


async def _mark_lab(session: AsyncSession, organization_id: UUID, seeded: SeededRows) -> None:
    await OrgSettingsOperations(session).set(
        organization_id=organization_id,
        namespace=SENTINEL_NAMESPACE,
        key=SENTINEL_KEY,
        value=seeded.to_json(),
    )


def member_email(index: int) -> str:
    return f"{LAB_SLUG}-{index}@uniffy.local"


async def _lab_user(session: AsyncSession, index: int) -> User:
    email = member_email(index)
    user = await session.scalar(select(User).where(User.email == email))
    if user is None:
        # No password: these members own files, nobody signs in as them.
        user = User(
            email=email,
            username=f"{LAB_SLUG}-{index}",
            full_name=f"Lab Member {index}",
            email_verified=True,
        )
        session.add(user)
        await session.flush()
    return user


async def _lab_organization(owner_email: str) -> tuple[UUID, UUID, list[UUID]]:
    """The lab organization with ``owner_email`` as OWNER and the synthetic members added."""
    search = WorkspaceSearch(MeiliSearchEngine())
    await search.prepare()
    await search.startup()
    try:
        indexer = SearchIndexer(search)
        async with open_session() as session:
            owner = await session.scalar(select(User).where(User.email == owner_email))
            if owner is None:
                raise SystemExit(f"No user with email {owner_email!r}")
            org_ops = OrganizationOperations(session)
            organization = await session.scalar(
                select(Organization).where(Organization.slug == LAB_SLUG)
            )
            # Checked before any write, so a refused run leaves nothing behind.
            if organization is not None and await _seeded_rows(session, organization.id) is None:
                raise SystemExit(
                    f"{LAB_SLUG} exists but this script did not create it; it is left untouched"
                )
            members = [await _lab_user(session, index) for index in range(1, MEMBER_COUNT + 1)]
            await session.commit()

            if organization is None:
                organization = await org_ops.create(
                    name=LAB_NAME,
                    slug=LAB_SLUG,
                    owner_user_id=owner.id,
                    search_indexer=indexer,
                )
                await _mark_lab(session, organization.id, SeededRows())
                await session.commit()
            owner_membership = await org_ops.get_membership(owner.id, organization.id)
            if (
                owner_membership is None
                or not owner_membership.is_active
                or owner_membership.role != OrganizationRole.OWNER
            ):
                raise SystemExit(f"{owner_email} is not the active owner of {LAB_SLUG}")
            for member in members:
                membership = await org_ops.get_membership(member.id, organization.id)
                if membership is None or not membership.is_active:
                    await org_ops.add_member(
                        member.id,
                        organization.id,
                        OrganizationRole.MEMBER,
                        owner.id,
                        search_indexer=indexer,
                    )
            return organization.id, owner.id, [member.id for member in members]
    finally:
        await search.shutdown()


async def _insert_batches(session: AsyncSession, table: Table, rows: list[Row]) -> None:
    for start in range(0, len(rows), BATCH_SIZE):
        await session.execute(insert(table), rows[start : start + BATCH_SIZE])


async def _clear(session: AsyncSession, organization_id: UUID, seeded: SeededRows) -> None:
    """Remove the lab-bucket files and what the last run recorded; deleting a tag drops its uses."""
    lab_files = select(File.id).where(
        File.organization_id == organization_id, File.storage_bucket == LAB_BUCKET
    )
    await session.execute(
        delete(Tag).where(Tag.organization_id == organization_id, Tag.id.in_(seeded.tag_ids))
    )
    await session.execute(
        delete(ContentMember).where(
            ContentMember.organization_id == organization_id,
            or_(
                and_(
                    ContentMember.content_type == ContentType.FILE,
                    ContentMember.content_id.in_(lab_files),
                ),
                and_(
                    ContentMember.content_type == ContentType.FOLDER,
                    ContentMember.content_id.in_(seeded.folder_ids),
                ),
            ),
        )
    )
    if seeded.group_id is not None:
        await session.execute(delete(GroupMember).where(GroupMember.group_id == seeded.group_id))
        await session.execute(
            delete(Group).where(
                Group.organization_id == organization_id, Group.id == seeded.group_id
            )
        )
    await session.execute(
        delete(File).where(
            File.organization_id == organization_id, File.storage_bucket == LAB_BUCKET
        )
    )
    # A folder that still holds an uploaded file fails this delete and rolls the reset back.
    await session.execute(
        delete(Folder).where(
            Folder.organization_id == organization_id, Folder.id.in_(seeded.folder_ids)
        )
    )


async def _seed_content(
    session: AsyncSession,
    organization_id: UUID,
    owner_id: UUID,
    member_ids: list[UUID],
    *,
    file_count: int,
    rng: random.Random,
) -> tuple[dict[str, int], SeededRows]:
    now = datetime.now(UTC)
    owners = ([owner_id, *member_ids], [40, *([60 // len(member_ids)] * len(member_ids))])

    folders = folder_rows(rng, organization_id, owners, now)
    await _insert_batches(session, Folder.__table__, folders)
    files = file_rows(rng, organization_id, owners, [row["id"] for row in folders], file_count, now)
    await _insert_batches(session, File.__table__, files)

    tags = [
        Tag(
            organization_id=organization_id,
            name=f"{word(rng)} {index:03d}",
            slug=f"{TAG_SLUG_PREFIX}{index:03d}",
            created_by=owner_id,
        )
        for index in range(1, TAG_COUNT + 1)
    ]
    session.add_all(tags)
    await session.flush()
    assignments = tag_assignment_rows(rng, [tag.id for tag in tags], files)
    await _insert_batches(session, TagAssignment.__table__, assignments)

    reviewer, colleague = member_ids[0], member_ids[1]
    group = Group(
        organization_id=organization_id,
        name="Lab reviewers",
        slug=LAB_GROUP_SLUG,
        created_by_user_id=owner_id,
    )
    session.add(group)
    await session.flush()
    session.add_all([
        GroupMember(user_id=reviewer, group_id=group.id),
        GroupMember(user_id=colleague, group_id=group.id),
    ])
    grants = grant_rows(rng, reviewer, group.id, files, folders, now)
    await _insert_batches(session, ContentMember.__table__, grants)

    await stage_usage_recount(session, organization_id)
    counts = {
        "folders": len(folders),
        "files": len(files),
        "deleted_files": sum(1 for row in files if row["is_deleted"]),
        "tags": len(tags),
        "tag_assignments": len(assignments),
        "grants": len(grants),
    }
    seeded = SeededRows(
        folder_ids=tuple(row["id"] for row in folders),
        tag_ids=tuple(tag.id for tag in tags),
        group_id=group.id,
    )
    return counts, seeded


async def seed(*, owner_email: str, file_count: int, seed_value: int, reset: bool) -> None:
    await init_db(application_name="files-scale-seed")
    try:
        organization_id, owner_id, member_ids = await _lab_organization(owner_email)
        async with open_session() as session:
            previous = await _seeded_rows(session, organization_id)
            if previous is None:
                raise SystemExit(f"{LAB_SLUG} lost its seed mark; it is left untouched")
            seeded_files = await session.scalar(
                select(func.count())
                .select_from(File)
                .where(File.organization_id == organization_id, File.storage_bucket == LAB_BUCKET)
            )
            if seeded_files and not reset:
                logger.info(f"{LAB_SLUG} holds {seeded_files} seeded files; pass --reset to reseed")
                return
            await _clear(session, organization_id, previous)
            counts, seeded = await _seed_content(
                session,
                organization_id,
                owner_id,
                member_ids,
                file_count=file_count,
                rng=random.Random(seed_value),
            )
            await _mark_lab(session, organization_id, seeded)
            await session.commit()
            # Fresh statistics, so plans see the new rows before autovacuum gets to them.
            await session.execute(
                text(
                    "ANALYZE files_files, files_folders, tag_assignments, "
                    "permissions_content_members"
                )
            )
            await session.commit()
        logger.info(
            f"Seeded {LAB_SLUG} ({organization_id}) owned by {owner_email}, members "
            f"{', '.join(member_email(i) for i in range(1, MEMBER_COUNT + 1))}: {counts}"
        )
    finally:
        await close_db()
