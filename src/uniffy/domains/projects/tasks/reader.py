"""Task query and listing operations."""

from datetime import UTC, datetime
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import Select, and_, func, select
from uniffy_proto.projects.v1.projects_pb import TaskFilterGroup, TaskSort

from uniffy.core.errors import ValidationError
from uniffy.core.models.projects.field_definition import FieldDefinition
from uniffy.core.models.projects.sprint import Sprint, SprintStatus
from uniffy.core.models.projects.task import Task
from uniffy.domains.projects.projects import ProjectOperations
from uniffy.domains.projects.queries import get_fields_for_project, get_views_for_project
from uniffy.domains.projects.tasks.content import TaskContentOperations
from uniffy.domains.projects.tasks.filtering import FilterContext, TaskFilterCompiler
from uniffy.domains.projects.tasks.listing import (
    COUNT_CAP,
    DEFAULT_PAGE_SIZE,
    MAX_PAGE_SIZE,
    TaskListing,
    TaskPage,
    TaskQuery,
    encode_position,
    rows_after,
)
from uniffy.domains.projects.tasks.sorting import compile_task_sort
from uniffy.domains.projects.views.definition import (
    MAX_VIEW_NAME_LENGTH,
    definition_from_dict,
    validate_task_filter,
    validate_task_sort,
)
from uniffy.domains.settings.preferences import get_user_calendar_preferences

# The longest IANA zone name is 32 characters.
_MAX_ZONE_LENGTH = 64


class TaskReader(TaskContentOperations):
    async def list_page(
        self,
        user_id: UUID,
        organization_id: UUID,
        listing: TaskListing,
        *,
        cursor: str | None = None,
        limit: int = DEFAULT_PAGE_SIZE,
        now: datetime | None = None,
    ) -> TaskPage:
        """The total is counted on the first page only."""
        limit = max(1, min(limit or DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE))
        found = await self._compile(user_id, organization_id, listing, now)
        fingerprint = listing.fingerprint(user_id, organization_id)
        total, capped = (None, False) if cursor else await self._capped_count(found.query)

        page = found.ordered().add_columns(
            *(key.value.label(f"sort_key_{index}") for index, key in enumerate(found.keys))
        )
        if cursor:
            page = page.where(rows_after(cursor, found.keys, fingerprint))
        rows = (await self.session.execute(page.limit(limit + 1))).all()
        next_cursor = None
        if len(rows) > limit:
            rows = rows[:limit]
            next_cursor = encode_position(rows[-1], found.keys, fingerprint)
        return TaskPage(
            tasks=[row[0] for row in rows],
            user_role=found.user_role,
            next_cursor=next_cursor,
            total_count=total,
            total_count_capped=capped,
        )

    async def list_numbered(
        self,
        user_id: UUID,
        organization_id: UUID,
        listing: TaskListing,
        *,
        page: int = 1,
        page_size: int = DEFAULT_PAGE_SIZE,
    ) -> TaskPage:
        """For language models, which count pages reliably and do not copy long cursors."""
        found = await self._compile(user_id, organization_id, listing)
        total, capped = await self._capped_count(found.query)
        rows = await self.session.scalars(
            found.ordered().offset((page - 1) * page_size).limit(page_size)
        )
        return TaskPage(
            tasks=list(rows.all()),
            user_role=found.user_role,
            total_count=total,
            total_count_capped=capped,
        )

    async def list_query(
        self, user_id: UUID, organization_id: UUID, listing: TaskListing
    ) -> Select[tuple[Task]]:
        """The ordered query of every listed task, after the project access check."""
        return (await self._compile(user_id, organization_id, listing)).ordered()

    async def _capped_count(self, query: Select[tuple[Task]]) -> tuple[int, bool]:
        # One row past the cap tells "exactly the cap" apart from "more than the cap".
        matching = query.with_only_columns(Task.id).limit(COUNT_CAP + 1).subquery()
        count = await self.session.scalar(select(func.count()).select_from(matching)) or 0
        return min(count, COUNT_CAP), count > COUNT_CAP

    async def _compile(
        self,
        user_id: UUID,
        organization_id: UUID,
        listing: TaskListing,
        now: datetime | None = None,
    ) -> TaskQuery:
        project_id = listing.project_id
        project_ops = ProjectOperations(self.session)
        project = await project_ops.get_by_id(user_id, organization_id, project_id)
        # Answered from the facts the gate loaded, without another read.
        user_role = await project_ops._resolve_role(user_id, organization_id, project)

        query = select(Task).where(
            Task.project_id == project_id, Task.organization_id == organization_id
        )
        if not listing.include_deleted:
            query = query.where(Task.is_deleted == False)  # noqa: E712
        if listing.parent_id is not None:
            query = query.where(Task.parent_id == listing.parent_id)

        task_filter, sort = listing.task_filter, listing.sort
        stored_filter = stored_sort = False
        if listing.view is not None:
            view_filter, view_sort = await self._view_query(user_id, project_id, listing.view)
            if task_filter is None:
                task_filter, stored_filter = view_filter, True
            if sort is None:
                sort, stored_sort = view_sort, True
        has_filter = task_filter is not None and len(task_filter.nodes) > 0
        if not has_filter and not sort:
            return TaskQuery(query, (), user_role)

        fields = await get_fields_for_project(self.session, project_id)
        keys = validate_task_sort(sort or (), fields, stored=stored_sort)
        ctx = await self._filter_context(
            user_id, organization_id, project_id, fields, listing.time_zone, now
        )
        compiler = TaskFilterCompiler(ctx)
        if has_filter:
            checked = validate_task_filter(task_filter, fields, stored=stored_filter)
            query = query.where(compiler.compile(checked))
        return TaskQuery(*compile_task_sort(query, keys, compiler), user_role)

    async def _view_query(
        self, user_id: UUID, project_id: UUID, view: str
    ) -> tuple[TaskFilterGroup | None, list[TaskSort]]:
        """The filter and sort of a saved view the caller can see, named by id or by name."""
        views = await get_views_for_project(self.session, project_id, user_id)
        wanted = view.strip().casefold()
        match = next((row for row in views if row.id == view), None) or next(
            (row for row in views if row.name.casefold() == wanted), None
        )
        if match is None:
            known = ", ".join(f"{row.name} ({row.id})" for row in views)
            raise ValidationError(
                "view", f"No view '{view[:MAX_VIEW_NAME_LENGTH]}' in this project. Views: {known}"
            )
        definition = definition_from_dict(match.definition, match.type)
        task_filter = definition.filter if definition.has_field("filter") else None
        return task_filter, list(definition.sort)

    async def _filter_context(
        self,
        user_id: UUID,
        organization_id: UUID,
        project_id: UUID,
        fields: list[FieldDefinition],
        time_zone: str | None,
        now: datetime | None,
    ) -> FilterContext:
        preferences = await get_user_calendar_preferences(self.session, user_id)
        # A stored zone this server does not know falls back as an unset one does; only a zone
        # the request itself names is refused.
        zone = _known_zone(preferences.timezone) or _request_zone(time_zone)
        active_sprint = await self.session.execute(
            select(Sprint.id)
            .where(
                and_(
                    Sprint.project_id == project_id,
                    Sprint.organization_id == organization_id,
                    Sprint.status == SprintStatus.ACTIVE,
                )
            )
            .order_by(Sprint.sort_order.asc())
            .limit(1)
        )
        return FilterContext(
            organization_id=organization_id,
            project_id=project_id,
            current_user_id=user_id,
            active_sprint_id=active_sprint.scalar_one_or_none(),
            today=(now or datetime.now(UTC)).astimezone(zone).date(),
            week_start=preferences.week_start,
            zone=zone,
            fields={field.id: field for field in fields},
        )


def _known_zone(name: str | None) -> ZoneInfo | None:
    if not name or len(name) > _MAX_ZONE_LENGTH:
        return None
    try:
        return ZoneInfo(name)
    except ZoneInfoNotFoundError, ValueError:
        return None


def _request_zone(name: str | None) -> ZoneInfo:
    if not name:
        return ZoneInfo("UTC")
    zone = _known_zone(name)
    if zone is None:
        raise ValidationError("time_zone", f"Unknown time zone '{name[:_MAX_ZONE_LENGTH]}'")
    return zone
