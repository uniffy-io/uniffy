"""Dashboard widgets count only tasks the viewer can read, and layouts save per viewer and org.

Asserted on the rows and counts the aggregates return: org owners and admins are ordinary
members, so another member's private project never reaches their numbers.
"""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
import pytest_asyncio
from connectrpc.code import Code
from connectrpc.errors import ConnectError
from sqlalchemy import select, text
from uniffy_proto.projects.v1.metrics_pb import (
    GetTaskMetricsRequest,
    GetTaskMetricsResponse,
    MetricPeopleScope,
    MetricProjectScope,
    TaskMetric,
    TaskMetricQuery,
    TaskMetricsScope,
)

from uniffy.core.auth.permissions.queries import ContentAccessQuery
from uniffy.core.errors import ConflictError, MembershipRequiredError
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.projects.field_definition import (
    FieldDefinition,
    ProjectFieldType,
    SystemProjectFieldId,
)
from uniffy.core.models.projects.project import Project
from uniffy.core.models.projects.sprint import Sprint, SprintStatus
from uniffy.core.models.projects.task import Task, TaskType
from uniffy.core.types import AccessMode, ContentRole, ContentType, SubjectType, generate_id
from uniffy.domains.projects.metrics.handlers import MAX_QUERIES, MetricsHandlers
from uniffy.domains.projects.metrics.queries import TaskMetricsReader
from uniffy.domains.projects.metrics.scope import (
    MetricScope,
    PeopleScope,
    ProjectScope,
    ScopeResolver,
    SprintScope,
)
from uniffy.domains.settings.dashboard.definition import Definition, Widget, load_catalog
from uniffy.domains.settings.dashboard.operations import DashboardOperations
from uniffy.domains.settings.operations import SettingsOperations
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.rpc_calls import call_rpc

pytestmark = pytest.mark.asyncio(loop_scope="session")

_STATUS_CONFIG = {
    "options": [
        {"id": "status_todo", "label": "To do", "semantic": "todo"},
        {"id": "status_doing", "label": "Doing", "semantic": "in_progress"},
        {"id": "status_check", "label": "Check", "semantic": "review"},
        {"id": "status_done", "label": "Done", "semantic": "completed"},
    ]
}


def _project(access, owner_id, name: str, mode: AccessMode, baseline=None) -> Project:
    return Project(
        organization_id=access.org_id,
        owner_id=owner_id,
        access_mode=mode,
        baseline_role=baseline,
        name=name,
        slug=f"D{generate_id().hex[-6:].upper()}",
    )


@pytest_asyncio.fixture(loop_scope="session")
async def board(session, access):
    yesterday = (datetime.now(UTC) - timedelta(days=1)).date().isoformat()
    week_ago = (datetime.now(UTC) - timedelta(days=7)).date().isoformat()
    open_project = _project(
        access, access.member_id, "Open", AccessMode.OPEN_TO_ORG, ContentRole.VIEWER
    )
    private = _project(access, access.member_id, "Private", AccessMode.OWNER_ONLY)
    shared = _project(access, access.member_id, "Shared", AccessMode.EXPLICIT_MEMBERS)
    session.add_all([open_project, private, shared])
    await session.flush()
    session.add_all([
        FieldDefinition(
            id=SystemProjectFieldId.STATUS,
            project_id=project.id,
            name="Status",
            type=ProjectFieldType.SINGLE_SELECT,
            config=_STATUS_CONFIG,
        )
        for project in (open_project, private, shared)
    ])
    sprint = Sprint(
        project_id=open_project.id,
        organization_id=access.org_id,
        name="Sprint A",
        status=SprintStatus.ACTIVE,
        start_date=week_ago,
    )
    session.add(sprint)
    await session.flush()

    def task(project, number, **fields) -> Task:
        return Task(
            project_id=project.id,
            organization_id=access.org_id,
            owner_id=access.member_id,
            title=f"{project.name} {number}",
            number=number,
            **fields,
        )

    blocker = task(open_project, 1, assignee_ids=[str(access.ghost_id)], due_date=yesterday)
    session.add(blocker)
    await session.flush()
    session.add_all([
        task(
            open_project,
            2,
            assignee_ids=[str(access.member_id)],
            blocked_by_task_ids=[str(blocker.id)],
            sprint_id=sprint.id,
        ),
        task(open_project, 3, status="status_check", assignee_ids=[str(access.peer_id)]),
        task(
            open_project,
            4,
            completed_at=datetime.now(UTC),
            status="status_done",
            task_type=TaskType.BUG.value,
            sprint_id=sprint.id,
        ),
        task(private, 1, due_date=yesterday, assignee_ids=[str(access.member_id)]),
        task(private, 2, status="status_check"),
        task(shared, 1, due_date=yesterday, task_type=TaskType.BUG.value),
    ])
    session.add_all([
        ContentMember(
            organization_id=access.org_id,
            content_type=ContentType.PROJECT,
            content_id=shared.id,
            subject_type=SubjectType.USER,
            subject_id=access.admin_id,
            role=ContentRole.VIEWER,
            added_by_user_id=access.member_id,
        ),
        ContentMember(
            organization_id=access.org_id,
            content_type=ContentType.PROJECT,
            content_id=open_project.id,
            subject_type=SubjectType.USER,
            subject_id=access.owner_id,
            role=ContentRole.BLOCKED,
            added_by_user_id=access.member_id,
        ),
    ])
    await session.commit()
    return SimpleNamespace(
        open=open_project.id, private=private.id, shared=shared.id, sprint=sprint.id
    )


async def _metric(access, user_id, method: str, scope: MetricScope = MetricScope(), *args):
    async with open_session() as db:
        resolved = await ScopeResolver(db, user_id, access.org_id).resolve(scope)
        return await getattr(TaskMetricsReader(db, resolved), method)(*args)


async def test_admin_overdue_skips_a_private_project(access, board) -> None:
    overdue = await _metric(access, access.admin_id, "overdue", MetricScope(), 10)
    assert {item.project_id for item in overdue.items} == {board.open, board.shared}
    assert overdue.total == 2


async def test_owner_sees_everything_they_own_and_nothing_blocked(access, board) -> None:
    member = await _metric(access, access.member_id, "overdue", MetricScope(), 10)
    assert member.total == 3
    owner = await _metric(access, access.owner_id, "overdue", MetricScope(), 10)
    assert owner.total == 0


async def test_my_projects_means_owned_or_granted_not_open(access, board) -> None:
    scope = MetricScope(projects=ProjectScope.MY_PROJECTS)
    overdue = await _metric(access, access.admin_id, "overdue", scope, 10)
    assert {item.project_id for item in overdue.items} == {board.shared}


async def test_selected_projects_stay_limited_to_readable_ones(access, board) -> None:
    scope = MetricScope(projects=ProjectScope.SELECTED, project_ids=(board.private, board.open))
    overdue = await _metric(access, access.admin_id, "overdue", scope, 10)
    assert {item.project_id for item in overdue.items} == {board.open}


async def test_me_and_my_teams_resolve_for_the_viewer(access, board) -> None:
    mine = await _metric(access, access.member_id, "overdue", MetricScope(people=PeopleScope.ME), 10)
    assert [item.project_id for item in mine.items] == [board.private]
    # The team holds member and ghost; peer's membership is inactive.
    _, rows = await _metric(
        access, access.member_id, "workload", MetricScope(people=PeopleScope.MY_TEAMS), 10
    )
    assert {row.user_id for row in rows} == {str(access.member_id), str(access.ghost_id)}


async def test_blocked_and_review_queue_follow_project_semantics(access, board) -> None:
    blocked = await _metric(access, access.peer_id, "blocked", MetricScope(), 10)
    assert [item.number for item in blocked.items] == [2]
    review = await _metric(access, access.admin_id, "review_queue", MetricScope(), 10)
    assert [(item.project_id, item.number) for item in review.items] == [(board.open, 3)]


async def test_status_bug_trend_and_sprints_respect_access(access, board) -> None:
    rows = await _metric(access, access.admin_id, "status_by_project", MetricScope(), 10)
    by_project = {row.project_id: row for row in rows}
    assert set(by_project) == {board.open, board.shared}
    open_counts = by_project[board.open]
    assert (open_counts.todo, open_counts.review, open_counts.completed) == (2, 1, 1)
    assert (open_counts.top_level_total, open_counts.top_level_completed) == (4, 1)
    assert open_counts.overdue == 1
    mine = await _metric(
        access, access.member_id, "status_by_project", MetricScope(people=PeopleScope.ME), 10
    )
    # Health under Me scores only the viewer's own tasks: one open task in Open, one overdue
    # task in Private.
    by_mine = {row.project_id: row for row in mine}
    assert (by_mine[board.open].top_level_total, by_mine[board.open].overdue) == (1, 0)
    assert (by_mine[board.private].top_level_total, by_mine[board.private].overdue) == (1, 1)
    bugs = await _metric(access, access.admin_id, "bug_trend", MetricScope(), 7)
    assert sum(day.opened for day in bugs) == 2
    assert sum(day.closed for day in bugs) == 1
    sprints = await _metric(access, access.admin_id, "sprints", MetricScope(), 5)
    assert [(s.sprint_id, s.total, s.completed) for s in sprints] == [(board.sprint, 2, 1)]
    assert sprints[0].burndown[-1][1] == 1
    active = await _metric(
        access, access.admin_id, "overdue", MetricScope(sprint=SprintScope.ACTIVE), 10
    )
    assert active.total == 0


async def test_workload_ranks_people_and_counts_unassigned_work_apart(
    session, access, board
) -> None:
    session.add_all([
        Task(
            project_id=board.open,
            organization_id=access.org_id,
            owner_id=access.member_id,
            title=f"Pair {number}",
            number=number,
            assignee_ids=[str(access.peer_id), str(access.ghost_id)],
        )
        for number in (50, 51)
    ])
    await session.commit()
    ghost, peer = str(access.ghost_id), str(access.peer_id)

    # Shared is unassigned and overdue; equal open counts rank by overdue work.
    total, rows = await _metric(access, access.admin_id, "workload", MetricScope(), 10)
    assert total == 6
    assert [(row.user_id, row.open, row.overdue) for row in rows] == [
        (ghost, 3, 1),
        (peer, 3, 0),
        (None, 1, 1),
        (str(access.member_id), 1, 0),
    ]
    total, rows = await _metric(access, access.admin_id, "workload", MetricScope(), 2)
    assert (total, [row.user_id for row in rows]) == (6, [ghost, peer])
    # A pair task counts for the viewer alone when the scope is the viewer.
    mine = MetricScope(people=PeopleScope.ME)
    total, rows = await _metric(access, access.peer_id, "workload", mine, 10)
    assert (total, [(row.user_id, row.open) for row in rows]) == (3, [(peer, 3)])


async def test_bug_trend_counts_each_end_only_inside_the_window(session, access, board) -> None:
    now = datetime.now(UTC)
    session.add_all([
        Task(
            project_id=board.open,
            organization_id=access.org_id,
            owner_id=access.member_id,
            title=f"Old bug {number}",
            number=number,
            task_type=TaskType.BUG.value,
            created_at=now - timedelta(days=40),
            completed_at=completed_at,
        )
        for number, completed_at in ((60, now), (61, now - timedelta(days=20)), (62, None))
    ])
    await session.commit()
    days = await _metric(access, access.admin_id, "bug_trend", MetricScope(), 7)
    # The board has two bugs opened today, one of them closed; only one old bug closed this week.
    assert (sum(day.opened for day in days), sum(day.closed for day in days)) == (2, 2)
    assert (days[-1].opened, days[-1].closed) == (2, 2)


async def test_a_task_list_counts_past_its_limit(access, board) -> None:
    overdue = await _metric(access, access.member_id, "overdue", MetricScope(), 1)
    assert (overdue.total, len(overdue.items)) == (3, 1)


async def test_sprints_under_me_skip_sprints_without_the_viewers_work(
    session, access, board
) -> None:
    session.add(
        Sprint(
            project_id=board.shared,
            organization_id=access.org_id,
            name="Sprint 0",
            status=SprintStatus.ACTIVE,
            end_date=datetime.now(UTC).date().isoformat(),
        )
    )
    await session.commit()
    everyone = await _metric(access, access.member_id, "sprints", MetricScope(), 1)
    assert [s.name for s in everyone] == ["Sprint 0"]
    mine = await _metric(access, access.member_id, "sprints", MetricScope(people=PeopleScope.ME), 1)
    assert [(s.sprint_id, s.total) for s in mine] == [(board.sprint, 1)]


async def test_due_groups_count_every_open_task_and_list_the_first_rows(
    session, access, board
) -> None:
    today = datetime.now(UTC).date()
    member = [str(access.member_id)]

    def task(project_id, number, **fields) -> Task:
        return Task(
            project_id=project_id,
            organization_id=access.org_id,
            owner_id=access.member_id,
            title=f"Task {number}",
            number=number,
            **fields,
        )

    session.add_all([
        *(
            task(board.open, number, due_date=today.isoformat(), assignee_ids=member)
            for number in (10, 11, 12)
        ),
        task(board.open, 20, due_date=(today + timedelta(days=3)).isoformat(), assignee_ids=member),
        task(
            board.open,
            21,
            due_date=today.isoformat(),
            assignee_ids=member,
            completed_at=datetime.now(UTC),
        ),
        # The admin cannot read the private project, so its task never reaches their groups.
        task(board.private, 30, due_date=today.isoformat(), assignee_ids=[str(access.admin_id)]),
    ])
    await session.commit()

    mine = MetricScope(people=PeopleScope.ME)
    groups = await _metric(access, access.member_id, "due_groups", mine, 2)
    counts = groups.counts
    assert (counts.overdue, counts.due_today, counts.upcoming) == (1, 3, 2)
    # At most two rows per group: overdue, then due today, then dated before undated.
    assert [(item.project_id, item.number) for item in groups.items] == [
        (board.private, 1),
        (board.open, 10),
        (board.open, 11),
        (board.open, 20),
        (board.open, 2),
    ]
    admin = await _metric(access, access.admin_id, "due_groups", mine, 5)
    assert (admin.counts.overdue, admin.counts.due_today, admin.counts.upcoming) == (0, 0, 0)
    assert admin.items == []


async def test_recently_updated_lists_readable_tasks_newest_first(session, access, board) -> None:
    newest = datetime.now(UTC) + timedelta(minutes=5)
    rows = (
        await session.execute(
            select(Task).where(Task.project_id.in_([board.open, board.private]), Task.number == 1)
        )
    ).scalars()
    for task in rows:
        task.updated_at = newest + (
            timedelta(minutes=1) if task.project_id == board.private else timedelta(0)
        )
    await session.commit()

    recent = await _metric(access, access.admin_id, "recently_updated", MetricScope(), 10)
    assert recent.items[0].project_id == board.open
    assert recent.items[0].number == 1
    assert {item.project_id for item in recent.items} == {board.open, board.shared}
    assert recent.total == len(recent.items) == 5
    member = await _metric(access, access.member_id, "recently_updated", MetricScope(), 1)
    assert [(item.project_id, item.number) for item in member.items] == [(board.private, 1)]


async def test_activity_counts_the_viewers_tasks_per_day(session, access, board) -> None:
    session.add(
        Task(
            project_id=board.open,
            organization_id=access.org_id,
            owner_id=access.member_id,
            title="Closed",
            number=40,
            assignee_ids=[str(access.member_id)],
            completed_at=datetime.now(UTC),
        )
    )
    await session.commit()

    days = await _metric(access, access.member_id, "activity", MetricScope(people=PeopleScope.ME), 7)
    assert len(days) == 7
    assert days[-1].day == datetime.now(UTC).date()
    # Open 2 and Private 1 are assigned to the member, plus the task closed today.
    assert (days[-1].updated, days[-1].completed) == (3, 1)
    assert all(day.updated == day.completed == 0 for day in days[:-1])
    admin = await _metric(access, access.admin_id, "activity", MetricScope(people=PeopleScope.ME), 7)
    assert sum(day.updated for day in admin) == 0


async def test_project_refs_name_only_readable_projects(access, board) -> None:
    async with open_session() as db:
        scopes = ScopeResolver(db, access.admin_id, access.org_id)
        await scopes.resolve(MetricScope())
        refs = await scopes.project_refs({
            board.open,
            board.shared,
            board.private,
        })
    assert {ref.project_id: ref.name for ref in refs} == {
        board.open: "Open",
        board.shared: "Shared",
    }


async def test_a_non_member_counts_nothing(access, board) -> None:
    assert (await _metric(access, access.outsider_id, "overdue", MetricScope(), 10)).total == 0


async def _ask(access, user_id, *queries: TaskMetricQuery) -> GetTaskMetricsResponse:
    return await call_rpc(
        MetricsHandlers().get_task_metrics,
        GetTaskMetricsRequest(organization_id=str(access.org_id), queries=list(queries)),
        user_id=user_id,
        organization_id=access.org_id,
    )


async def test_one_request_answers_every_query_in_order_under_its_own_scope(access, board) -> None:
    response = await _ask(
        access,
        access.member_id,
        TaskMetricQuery(metric=TaskMetric.OVERDUE),
        TaskMetricQuery(
            metric=TaskMetric.OVERDUE, scope=TaskMetricsScope(people=MetricPeopleScope.ME)
        ),
        TaskMetricQuery(
            metric=TaskMetric.OVERDUE,
            scope=TaskMetricsScope(
                projects=MetricProjectScope.SELECTED, project_ids=[str(board.shared)]
            ),
        ),
        TaskMetricQuery(metric=TaskMetric.REVIEW_QUEUE, limit=1),
    )
    assert [result.total for result in response.results] == [3, 1, 1, 2]
    assert [item.project_id for item in response.results[1].items] == [str(board.private)]
    assert [item.project_id for item in response.results[2].items] == [str(board.shared)]
    assert len(response.results[3].items) == 1
    assert {project.name for project in response.projects} == {"Open", "Private", "Shared"}


async def test_a_selected_private_project_stays_hidden_beside_readable_queries(
    access, board
) -> None:
    response = await _ask(
        access,
        access.admin_id,
        TaskMetricQuery(metric=TaskMetric.STATUS_BY_PROJECT),
        TaskMetricQuery(
            metric=TaskMetric.OVERDUE,
            scope=TaskMetricsScope(
                projects=MetricProjectScope.SELECTED, project_ids=[str(board.private)]
            ),
        ),
    )
    assert response.results[1].total == 0
    assert {project.name for project in response.projects} == {"Open", "Shared"}


async def test_queries_of_one_request_share_the_access_resolution(
    access, board, monkeypatch
) -> None:
    resolutions = 0
    build = ContentAccessQuery.build_accessible_filter

    async def counted(self, **kwargs):
        nonlocal resolutions
        resolutions += 1
        return await build(self, **kwargs)

    monkeypatch.setattr(ContentAccessQuery, "build_accessible_filter", counted)
    me = TaskMetricsScope(people=MetricPeopleScope.ME)
    await _ask(
        access,
        access.member_id,
        TaskMetricQuery(metric=TaskMetric.OVERDUE),
        TaskMetricQuery(metric=TaskMetric.WORKLOAD, scope=me),
        TaskMetricQuery(metric=TaskMetric.DUE_GROUPS, scope=me),
    )
    assert resolutions == 1


async def test_a_failing_query_leaves_the_other_results_standing(access, board, monkeypatch) -> None:
    async def broken(self, limit):
        await self.session.execute(text("SELECT 1 / 0"))

    monkeypatch.setattr(TaskMetricsReader, "blocked", broken)
    response = await _ask(
        access,
        access.member_id,
        TaskMetricQuery(metric=TaskMetric.OVERDUE),
        TaskMetricQuery(metric=TaskMetric.BLOCKED),
        TaskMetricQuery(metric=TaskMetric.REVIEW_QUEUE),
    )
    assert [result.failed for result in response.results] == [False, True, False]
    assert [result.total for result in response.results] == [3, 0, 2]
    assert {project.name for project in response.projects} == {"Open", "Private", "Shared"}


@pytest.mark.parametrize(
    "queries",
    [
        [],
        [TaskMetricQuery(metric=TaskMetric.OVERDUE)] * (MAX_QUERIES + 1),
        [TaskMetricQuery(metric=TaskMetric.OVERDUE), TaskMetricQuery()],
    ],
    ids=["none", "too many", "no metric"],
)
async def test_a_malformed_request_is_refused(access, board, queries) -> None:
    with pytest.raises(ConnectError) as refused:
        await _ask(access, access.member_id, *queries)
    assert refused.value.code == Code.INVALID_ARGUMENT


async def test_an_outsider_gets_empty_results_and_no_project_names(access, board) -> None:
    response = await _ask(
        access,
        access.outsider_id,
        TaskMetricQuery(metric=TaskMetric.OVERDUE),
        TaskMetricQuery(metric=TaskMetric.RECENTLY_UPDATED),
    )
    assert [result.total for result in response.results] == [0, 0]
    assert list(response.projects) == []


async def test_layout_saves_per_viewer_with_revision_checks(access, board) -> None:
    catalog = load_catalog()
    layout = Definition(widgets=(Widget("overdue-tasks"), Widget("my-tasks")))
    async with open_session() as db:
        ops = DashboardOperations(db)
        assert (await ops.get(access.peer_id, access.org_id)).definition is None
        saved = await ops.save(access.peer_id, access.org_id, layout, 0, keep_previous=False)
        assert saved.revision == 1
        with pytest.raises(ConflictError):
            await ops.save(access.peer_id, access.org_id, layout, 0, keep_previous=False)
        preset = catalog.preset("qa")
        assert preset is not None
        applied = await ops.save(
            access.peer_id, access.org_id, preset.definition, 1, keep_previous=True
        )
        assert applied.has_previous and applied.definition.preset == "qa"
        renamed = await ops.save(
            access.peer_id,
            access.org_id,
            Definition(widgets=applied.definition.widgets, name="My QA"),
            applied.revision,
            keep_previous=False,
        )
        assert renamed.has_previous and renamed.definition.name == "My QA"
        applied = renamed
        restored = await ops.restore_previous(access.peer_id, access.org_id, applied.revision)
        assert [w.widget_id for w in restored.definition.widgets] == ["overdue-tasks", "my-tasks"]
        assert not restored.has_previous
        assert (await ops.get(access.admin_id, access.org_id)).definition is None
        with pytest.raises(MembershipRequiredError):
            await ops.get(access.outsider_id, access.org_id)


async def test_a_save_from_a_stale_read_is_refused(access, board) -> None:
    layout = Definition(widgets=(Widget("overdue-tasks"),))
    other = Definition(widgets=(Widget("my-tasks"),))
    async with open_session() as db:
        await DashboardOperations(db).save(
            access.peer_id, access.org_id, other, 0, keep_previous=False
        )
    async with open_session() as stale, open_session() as fresh:
        stale_ops = DashboardOperations(stale)
        # Holding the profile keeps this session's copy alive across the other save, the window
        # between the unlocked read and the row lock.
        held = await SettingsOperations(stale).get_default_profile(access.peer_id)
        assert held is not None
        await DashboardOperations(fresh).save(
            access.peer_id, access.org_id, layout, 1, keep_previous=False
        )
        with pytest.raises(ConflictError):
            await stale_ops.save(access.peer_id, access.org_id, other, 1, keep_previous=False)
    async with open_session() as db:
        stored = await DashboardOperations(db).get(access.peer_id, access.org_id)
    assert [w.widget_id for w in stored.definition.widgets] == ["overdue-tasks"]
