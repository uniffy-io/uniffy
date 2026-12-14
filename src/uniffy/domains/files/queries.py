"""Permission-filtered file queries."""

from collections.abc import Sequence
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import DateTime, Select, and_, bindparam, func, or_, select, union_all
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import selectinload

from uniffy.core.models.files.file import File
from uniffy.core.models.files.folder import Folder
from uniffy.core.models.login.group import Group
from uniffy.core.models.login.group_member import GroupMember
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.pagination import KeysetCursor, decode_keyset_cursor, encode_keyset_cursor
from uniffy.core.types import (
    AccessMode,
    ContentRole,
    ContentType,
    ParentSelection,
    SortOrder,
    SubjectType,
)
from uniffy.domains.files.listing import (
    ACTIVITY_DAY,
    DEFAULT_PAGE_SIZE,
    MAX_PAGE_SIZE,
    SORT_VALUE_TYPES,
    TOTAL_COUNT_CAP,
    FileListPage,
    FileListQuery,
    filter_conditions,
    keyset_after,
    keyset_order,
    mime_category_branches,
    mime_category_condition,
    require_activity_days,
    sort_key,
    view_scope_condition,
)


class FileQueryOperations:
    def __init__(self, files: object) -> None:
        self.files = files
        self.session = files.session
        self.content_type = files.content_type
        self.access_query = files.access_query

    async def list_files(
        self,
        user_id: UUID,
        organization_id: UUID,
        listing: FileListQuery,
        *,
        cursor: str | None = None,
        page_size: int = DEFAULT_PAGE_SIZE,
        count_total: bool = True,
    ) -> FileListPage:
        """One keyset page of accessible files; the total is counted only on the first page."""
        page_size = max(1, min(page_size, MAX_PAGE_SIZE))
        fingerprint = listing.fingerprint()
        position = (
            decode_keyset_cursor(
                cursor,
                SORT_VALUE_TYPES[listing.sort_field],
                fingerprint=fingerprint,
            )
            if cursor
            else None
        )
        branches = mime_category_branches(listing)
        if branches:
            without_categories = replace(listing.filters, mime_categories=())
            shared = await self._listing_conditions(
                user_id, organization_id, replace(listing, filters=without_categories)
            )
            conditions = [*shared, mime_category_condition(branches)]
        else:
            shared = conditions = await self._listing_conditions(user_id, organization_id, listing)

        total_count = None
        total_count_capped = False
        if position is None and count_total:
            # One row past the cap tells "exactly the cap" apart from "more than the cap".
            capped_scope = select(File.id).where(*conditions).limit(TOTAL_COUNT_CAP + 1)
            count_query = select(func.count()).select_from(capped_scope.subquery())
            total_count = (await self.session.execute(count_query)).scalar_one()
            if total_count > TOTAL_COUNT_CAP:
                total_count, total_count_capped = TOTAL_COUNT_CAP, True

        if branches:
            query = self._merged_category_page(shared, branches, listing, position, page_size + 1)
        else:
            key = sort_key(listing.sort_field)
            query = select(File, key.label("sort_key")).where(*conditions)
            if position is not None:
                query = query.where(keyset_after(key, listing.sort_order, position))
            query = query.order_by(*keyset_order(key, listing.sort_order)).limit(page_size + 1)
        query = query.options(selectinload(File.media_info))
        rows = list((await self.session.execute(query)).all())

        next_cursor = None
        if len(rows) > page_size:
            rows = rows[:page_size]
            last_file, last_key = rows[-1]
            next_cursor = encode_keyset_cursor(last_key, last_file.id, fingerprint)
        return FileListPage(
            files=[row[0] for row in rows],
            next_cursor=next_cursor,
            total_count=total_count,
            total_count_capped=total_count_capped,
        )

    def _merged_category_page(
        self,
        conditions: list[Any],
        categories: tuple[str, ...],
        listing: FileListQuery,
        position: KeysetCursor | None,
        limit: int,
    ) -> Select:
        """Each category's first ``limit`` rows in listing order, merged and cut to ``limit``."""
        key = sort_key(listing.sort_field)
        branches = []
        for category in categories:
            branch = select(File.id.label("id"), key.label("sort_key")).where(
                *conditions, mime_category_condition((category,))
            )
            if position is not None:
                branch = branch.where(keyset_after(key, listing.sort_order, position))
            branches.append(
                branch.order_by(*keyset_order(key, listing.sort_order)).limit(limit).subquery()
            )
        merged = union_all(*(select(branch.c.id, branch.c.sort_key) for branch in branches))
        page = merged.subquery("category_page")
        order = (
            (page.c.sort_key.asc(), page.c.id.asc())
            if listing.sort_order == SortOrder.ASCENDING
            else (page.c.sort_key.desc(), page.c.id.desc())
        )
        return (
            select(File, page.c.sort_key)
            .join(page, File.id == page.c.id)
            .order_by(*order)
            .limit(limit)
        )

    async def count_updates_by_day(
        self,
        user_id: UUID,
        organization_id: UUID,
        day_starts: Sequence[datetime],
    ) -> list[int]:
        """Live files updated in each day, over the same rows the every-folder listing shows."""
        require_activity_days(day_starts)
        conditions = await self._listing_conditions(
            user_id,
            organization_id,
            FileListQuery(folder_id=ParentSelection.ALL),
        )
        thresholds = bindparam(
            "day_starts",
            list(day_starts),
            type_=ARRAY(DateTime(timezone=True)),
        )
        # Bucket i holds day_starts[i - 1] up to the next start, so a local day of 23 or
        # 25 hours keeps its own length.
        day = func.width_bucket(File.updated_at, thresholds)
        query = (
            select(day.label("day"), func.count())
            .where(
                *conditions,
                File.updated_at >= day_starts[0],
                File.updated_at < day_starts[-1] + ACTIVITY_DAY,
            )
            .group_by(day)
        )
        counts = [0] * len(day_starts)
        for bucket, count in (await self.session.execute(query)).all():
            counts[bucket - 1] = count
        return counts

    async def _listing_conditions(
        self,
        user_id: UUID,
        organization_id: UUID,
        listing: FileListQuery,
    ) -> list[Any]:
        conditions: list[Any] = [
            File.organization_id == organization_id,
            await self.access_query.build_accessible_filter(
                user_id=user_id,
                organization_id=organization_id,
                content_type=self.content_type,
                content_id_column=File.id,
                owner_id_column=File.owner_id,
                access_mode_column=File.access_mode,
                baseline_role_column=File.baseline_role,
            ),
            await self._folder_condition(user_id, organization_id, listing),
        ]
        if not listing.include_deleted:
            conditions.append(File.is_deleted == False)  # noqa: E712

        # What a NULL row mode reports, read once per request rather than once per row.
        default_mode, _ = await self.files.permission_checker.get_org_defaults(
            organization_id, self.content_type
        )
        default_mode = default_mode or AccessMode.OWNER_ONLY
        scope = view_scope_condition(
            listing.view_scope,
            user_id,
            default_mode,
            self._explicit_grant_subquery(user_id, organization_id),
        )
        if scope is not None:
            conditions.append(scope)

        if listing.group_id is not None:
            now = datetime.now(UTC)
            group_member_subq = select(ContentMember.content_id).where(
                ContentMember.organization_id == organization_id,
                ContentMember.content_type == self.content_type,
                ContentMember.subject_type == SubjectType.GROUP,
                ContentMember.subject_id == listing.group_id,
                ContentMember.role != ContentRole.BLOCKED,
                or_(
                    ContentMember.expires_at.is_(None),
                    ContentMember.expires_at > now,
                ),
            )
            conditions.append(File.id.in_(group_member_subq))

        conditions.extend(filter_conditions(listing.filters, organization_id, default_mode))
        return conditions

    async def _folder_condition(
        self,
        user_id: UUID,
        organization_id: UUID,
        listing: FileListQuery,
    ) -> Any:
        if listing.folder_ids:
            return File.folder_id.in_(sorted(set(listing.folder_ids)))
        folder_id = listing.folder_id
        if folder_id is None:
            return File.folder_id.is_(None)
        if folder_id != ParentSelection.ALL:
            return File.folder_id == folder_id
        folder_access_filter = await self.access_query.build_accessible_filter(
            user_id=user_id,
            organization_id=organization_id,
            content_type=ContentType.FOLDER,
            content_id_column=Folder.id,
            owner_id_column=Folder.owner_id,
            access_mode_column=Folder.access_mode,
            baseline_role_column=Folder.baseline_role,
        )
        accessible_folders_query = select(Folder.id).where(
            Folder.organization_id == organization_id,
            folder_access_filter,
        )
        # The folder gate hides org-baseline files that merely sit inside
        # a private folder. Ownership and explicit grants pierce it: a file
        # shared directly with this user must be listable even when its
        # parent folder is not - the folder and siblings stay hidden.
        return or_(
            File.folder_id.is_(None),
            File.folder_id.in_(accessible_folders_query),
            File.owner_id == user_id,
            File.id.in_(self._explicit_grant_subquery(user_id, organization_id)),
        )

    def _explicit_grant_subquery(self, user_id: UUID, organization_id: UUID):
        """File ids carrying a live non-BLOCKED direct or group grant for the user."""
        now = datetime.now(UTC)
        user_groups_subq = (
            select(GroupMember.group_id)
            .join(Group, Group.id == GroupMember.group_id)
            .where(
                GroupMember.user_id == user_id,
                GroupMember.is_active.is_(True),
                Group.organization_id == organization_id,
            )
        )
        return select(ContentMember.content_id).where(
            ContentMember.organization_id == organization_id,
            ContentMember.content_type == self.content_type,
            ContentMember.role != ContentRole.BLOCKED,
            or_(
                ContentMember.expires_at.is_(None),
                ContentMember.expires_at > now,
            ),
            or_(
                and_(
                    ContentMember.subject_type == SubjectType.USER,
                    ContentMember.subject_id == user_id,
                ),
                and_(
                    ContentMember.subject_type == SubjectType.GROUP,
                    ContentMember.subject_id.in_(user_groups_subq),
                ),
            ),
        )
