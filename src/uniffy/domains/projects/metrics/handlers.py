"""Task metrics RPC handler."""

from dataclasses import dataclass
from uuid import UUID

from connectrpc.code import Code
from connectrpc.errors import ConnectError
from connectrpc.request import RequestContext
from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession
from uniffy_proto.projects.v1.metrics_pb import (
    BugTrendPoint,
    BurndownPoint,
    DueGroups,
    GetTaskMetricsRequest,
    GetTaskMetricsResponse,
    MetricPeopleScope,
    MetricProject,
    MetricProjectScope,
    MetricSprintScope,
    ProjectStatusRow,
    SprintProgress,
    TaskActivityDay,
    TaskMetric,
    TaskMetricItem,
    TaskMetricQuery,
    TaskMetricResult,
    TaskMetricsScope,
    WorkloadRow,
)

from uniffy.core.auth.principal import current_user_id
from uniffy.core.converters import datetime_to_timestamp
from uniffy.domains.projects.metrics.queries import TaskMetricsReader
from uniffy.domains.projects.metrics.results import MetricItem, TaskList
from uniffy.domains.projects.metrics.scope import (
    MAX_SELECTED_PROJECTS,
    MetricScope,
    PeopleScope,
    ProjectScope,
    ResolvedScope,
    ScopeResolver,
    SprintScope,
)
from uniffy.domains.projects.rpc import map_domain_error, parse_uuid
from uniffy.infrastructure.database import open_session

logger = logger.bind(component="projects.metrics.handlers")

_PROJECT_SCOPE = {
    MetricProjectScope.UNSPECIFIED: ProjectScope.ALL,
    MetricProjectScope.ALL: ProjectScope.ALL,
    MetricProjectScope.MY_PROJECTS: ProjectScope.MY_PROJECTS,
    MetricProjectScope.SELECTED: ProjectScope.SELECTED,
}
_PEOPLE_SCOPE = {
    MetricPeopleScope.UNSPECIFIED: PeopleScope.EVERYONE,
    MetricPeopleScope.EVERYONE: PeopleScope.EVERYONE,
    MetricPeopleScope.ME: PeopleScope.ME,
    MetricPeopleScope.MY_TEAMS: PeopleScope.MY_TEAMS,
}
_SPRINT_SCOPE = {
    MetricSprintScope.UNSPECIFIED: SprintScope.ANY,
    MetricSprintScope.ANY: SprintScope.ANY,
    MetricSprintScope.ACTIVE: SprintScope.ACTIVE,
}

_KNOWN_METRICS = frozenset(TaskMetric) - {TaskMetric.UNSPECIFIED}

DEFAULT_LIMIT = 8
MAX_LIMIT = 50
DEFAULT_DAYS = 30
MIN_DAYS = 7
MAX_DAYS = 180
MAX_QUERIES = 20


@dataclass(frozen=True)
class MetricQuery:
    metric: TaskMetric
    scope: MetricScope
    limit: int
    days: int


def scope_from_proto(scope: TaskMetricsScope | None) -> MetricScope:
    if scope is None:
        return MetricScope()
    projects = _PROJECT_SCOPE.get(scope.projects)
    people = _PEOPLE_SCOPE.get(scope.people)
    sprint = _SPRINT_SCOPE.get(scope.sprint)
    if projects is None or people is None or sprint is None:
        raise ConnectError(Code.INVALID_ARGUMENT, "Unknown metrics scope")
    if len(scope.project_ids) > MAX_SELECTED_PROJECTS:
        raise ConnectError(
            Code.INVALID_ARGUMENT, f"At most {MAX_SELECTED_PROJECTS} projects can be selected"
        )
    project_ids: tuple[UUID, ...] = tuple(
        parse_uuid(project_id, "project_ids") for project_id in scope.project_ids
    )
    return MetricScope(projects=projects, project_ids=project_ids, people=people, sprint=sprint)


def _query_from_proto(query: TaskMetricQuery) -> MetricQuery:
    if query.metric not in _KNOWN_METRICS:
        raise ConnectError(Code.INVALID_ARGUMENT, "Unknown metric")
    return MetricQuery(
        metric=query.metric,
        scope=scope_from_proto(query.scope if query.has_field("scope") else None),
        limit=min(query.limit, MAX_LIMIT) if query.limit > 0 else DEFAULT_LIMIT,
        days=min(max(query.days, MIN_DAYS), MAX_DAYS) if query.days > 0 else DEFAULT_DAYS,
    )


def _item_to_proto(item: MetricItem) -> TaskMetricItem:
    return TaskMetricItem(
        task_id=str(item.task_id),
        project_id=str(item.project_id),
        number=item.number,
        title=item.title,
        due_date=item.due_date or "",
        assignee_ids=item.assignee_ids,
        status=item.status,
        priority=item.priority,
        task_type=item.task_type,
        updated_at=datetime_to_timestamp(item.updated_at),
        completed_at=(
            datetime_to_timestamp(item.completed_at) if item.completed_at is not None else None
        ),
    )


def _list_response(tasks: TaskList) -> TaskMetricResult:
    return TaskMetricResult(total=tasks.total, items=[_item_to_proto(item) for item in tasks.items])


async def _metric(reader: TaskMetricsReader, query: MetricQuery) -> TaskMetricResult:
    metric, limit, days = query.metric, query.limit, query.days
    if metric == TaskMetric.OVERDUE:
        return _list_response(await reader.overdue(limit))
    if metric == TaskMetric.BLOCKED:
        return _list_response(await reader.blocked(limit))
    if metric == TaskMetric.REVIEW_QUEUE:
        return _list_response(await reader.review_queue(limit))
    if metric == TaskMetric.RECENTLY_UPDATED:
        return _list_response(await reader.recently_updated(limit))
    if metric == TaskMetric.DUE_GROUPS:
        groups = await reader.due_groups(limit)
        counts = groups.counts
        return TaskMetricResult(
            total=counts.overdue + counts.due_today + counts.upcoming,
            items=[_item_to_proto(item) for item in groups.items],
            due_groups=DueGroups(
                overdue=counts.overdue, due_today=counts.due_today, upcoming=counts.upcoming
            ),
        )
    if metric == TaskMetric.ACTIVITY:
        days_activity = await reader.activity(days)
        return TaskMetricResult(
            total=sum(day.updated for day in days_activity),
            activity=[
                TaskActivityDay(
                    date=day.day.isoformat(), updated=day.updated, completed=day.completed
                )
                for day in days_activity
            ],
        )
    if metric == TaskMetric.WORKLOAD:
        total, rows = await reader.workload(limit)
        return TaskMetricResult(
            total=total,
            workload=[
                WorkloadRow(user_id=row.user_id or "", open=row.open, overdue=row.overdue)
                for row in rows
            ],
        )
    if metric == TaskMetric.STATUS_BY_PROJECT:
        rows = await reader.status_by_project(limit)
        return TaskMetricResult(
            total=sum(row.todo + row.in_progress + row.review for row in rows),
            status_by_project=[
                ProjectStatusRow(
                    project_id=str(row.project_id),
                    todo=row.todo,
                    in_progress=row.in_progress,
                    review=row.review,
                    completed=row.completed,
                    top_level_total=row.top_level_total,
                    top_level_completed=row.top_level_completed,
                    overdue=row.overdue,
                    estimated_minutes=row.estimated_minutes,
                    time_spent_minutes=row.time_spent_minutes,
                )
                for row in rows
            ],
        )
    if metric == TaskMetric.BUG_TREND:
        points = await reader.bug_trend(days)
        return TaskMetricResult(
            total=sum(point.opened for point in points),
            bug_trend=[
                BugTrendPoint(date=point.day.isoformat(), opened=point.opened, closed=point.closed)
                for point in points
            ],
        )
    if metric == TaskMetric.SPRINT_PROGRESS:
        sprints = await reader.sprints(limit)
        return TaskMetricResult(
            total=len(sprints),
            sprints=[
                SprintProgress(
                    sprint_id=str(sprint.sprint_id),
                    project_id=str(sprint.project_id),
                    name=sprint.name,
                    start_date=sprint.start_date or "",
                    end_date=sprint.end_date or "",
                    total=sprint.total,
                    completed=sprint.completed,
                    burndown=[
                        BurndownPoint(date=day.isoformat(), remaining=remaining)
                        for day, remaining in sprint.burndown
                    ],
                )
                for sprint in sprints
            ],
        )
    raise ValueError(f"Unhandled metric {metric}")


async def _answer(
    session: AsyncSession, scope: ResolvedScope, query: MetricQuery
) -> TaskMetricResult:
    """One query's result; a failure marks only this result, so the other widgets still load."""
    try:
        return await _metric(TaskMetricsReader(session, scope), query)
    except Exception:
        logger.exception("task metric {} failed", query.metric)
        # The failed statement aborted the transaction the remaining queries would run in.
        await session.rollback()
        return TaskMetricResult(failed=True)


class MetricsHandlers:
    async def get_task_metrics(
        self,
        request: GetTaskMetricsRequest,
        ctx: RequestContext,
    ) -> GetTaskMetricsResponse:
        user_id = current_user_id()
        organization_id = parse_uuid(request.organization_id, "organization_id")
        if not 1 <= len(request.queries) <= MAX_QUERIES:
            raise ConnectError(Code.INVALID_ARGUMENT, f"Send 1 to {MAX_QUERIES} queries")
        queries = [_query_from_proto(query) for query in request.queries]

        try:
            async with open_session() as session:
                scopes = ScopeResolver(session, user_id, organization_id, request.time_zone)
                resolved = [await scopes.resolve(query.scope) for query in queries]
                results = [
                    await _answer(session, scope, query)
                    for scope, query in zip(resolved, queries, strict=True)
                ]
                referenced = {
                    UUID(row.project_id)
                    for result in results
                    for rows in (result.items, result.status_by_project, result.sprints)
                    for row in rows
                }
                return GetTaskMetricsResponse(
                    results=results,
                    projects=[
                        MetricProject(id=str(ref.project_id), name=ref.name, slug=ref.slug)
                        for ref in await scopes.project_refs(referenced)
                    ],
                )
        except Exception as exc:
            raise map_domain_error("get_task_metrics", exc) from exc
