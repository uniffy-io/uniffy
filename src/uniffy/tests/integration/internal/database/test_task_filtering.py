"""The shared view filter and sort cases, compiled to SQL and run on real rows."""

import csv
import io
from datetime import datetime
from types import SimpleNamespace
from uuid import UUID

import pytest
import pytest_asyncio
from protobuf import Oneof
from sqlalchemy import delete, update
from sqlalchemy.ext.asyncio import AsyncSession
from uniffy_proto.projects.v1.projects_pb import (
    FilterLogic,
    SortDirection,
    TableLayout,
    TaskFieldRef,
    TaskFilterCondition,
    TaskFilterDate,
    TaskFilterDateRange,
    TaskFilterGroup,
    TaskFilterIdSet,
    TaskFilterNode,
    TaskFilterOperator,
    TaskFilterValue,
    TaskPseudoField,
    TaskSort,
    ViewDefinition,
)

from uniffy.core.errors import ValidationError
from uniffy.core.models.login.group import Group
from uniffy.core.models.login.group_member import GroupMember
from uniffy.core.models.login.user import User
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.projects.field_definition import FieldDefinition
from uniffy.core.models.projects.project import Project
from uniffy.core.models.projects.sprint import Sprint, SprintStatus
from uniffy.core.models.projects.task import Task
from uniffy.core.models.projects.view_config import ProjectViewVisibility, ViewConfig
from uniffy.core.models.tags.tag import Tag, TagAssignment
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import AccessMode, ContentRole, ContentType, SubjectType, generate_id
from uniffy.domains.projects.export.operations import ProjectExportOperations
from uniffy.domains.projects.export.plan import ExportRequest
from uniffy.domains.projects.operations import ProjectViewOperations
from uniffy.domains.projects.tasks.listing import TaskListing
from uniffy.domains.projects.tasks.reader import TaskReader
from uniffy.domains.projects.tasks.validation import TaskValidator
from uniffy.infrastructure.database import open_session
from uniffy.tests.view_filter_cases import (
    CASES,
    CONTEXT,
    field_definitions,
    noon_of_today,
    sort_keys,
    symbols,
    task_filter,
)

pytestmark = pytest.mark.asyncio(loop_scope="session")


def _map_people(value, ids: dict[str, UUID]):
    if isinstance(value, dict):
        return {key: _map_people(inner, ids) for key, inner in value.items()}
    if isinstance(value, list):
        return [_map_people(item, ids) for item in value]
    if isinstance(value, str) and value in ids:
        return str(ids[value])
    return value


async def _seed(session: AsyncSession, env: SimpleNamespace) -> SimpleNamespace:
    ids = symbols()
    ids["user-me"], ids["user-other"] = env.admin_id, env.member_id
    names = {user["id"]: user["name"] for user in CASES["users"]}
    for symbol in ("user-me", "user-other"):
        await session.execute(
            update(User).where(User.id == ids[symbol]).values(full_name=names[symbol])
        )

    project = Project(
        organization_id=env.org_id,
        owner_id=env.admin_id,
        access_mode=AccessMode.EXPLICIT_MEMBERS,
        name=f"Filters {generate_id().hex[:10]}",
        slug=f"FT{generate_id().hex[:8].upper()}",
    )
    session.add(project)
    await session.flush()
    session.add(
        ContentMember(
            organization_id=env.org_id,
            content_type=ContentType.PROJECT,
            content_id=project.id,
            subject_type=SubjectType.USER,
            subject_id=env.member_id,
            role=ContentRole.VIEWER,
            added_by_user_id=env.admin_id,
        )
    )
    session.add_all(field_definitions(project.id))
    session.add_all([
        Sprint(
            id=ids[sprint["id"]],
            project_id=project.id,
            organization_id=env.org_id,
            name=sprint["id"],
            status=SprintStatus(sprint["status"]),
            sort_order=index,
        )
        for index, sprint in enumerate(CASES["sprints"])
    ])
    session.add_all([
        Tag(id=ids[tag], organization_id=env.org_id, name=tag, slug=f"{tag}-{generate_id().hex[:6]}")
        for tag in CASES["tags"]
    ])
    await session.flush()

    tasks = []
    for row in CASES["tasks"]:
        tasks.append(
            Task(
                id=ids[row["id"]],
                project_id=project.id,
                organization_id=env.org_id,
                owner_id=ids[row["creator"]],
                title=row["title"],
                task_type=row.get("task_type", "task"),
                status=row.get("status", "status_todo"),
                priority=row.get("priority", "priority_medium"),
                parent_id=ids[row["parent"]] if "parent" in row else None,
                assignee_ids=[str(ids[user]) for user in row.get("assignees", [])],
                blocked_by_task_ids=[str(ids[task]) for task in row.get("blocked_by", [])],
                sprint_id=ids[row["sprint"]] if "sprint" in row else None,
                due_date=row.get("due_date"),
                completed_at=(
                    datetime.fromisoformat(row["completed_at"]) if "completed_at" in row else None
                ),
                is_milestone=row.get("is_milestone", False),
                number=row["number"],
                sort_order=row["sort_order"],
                field_values=_map_people(row["field_values"], ids),
                created_at=datetime.fromisoformat(row["created_at"]),
                updated_at=datetime.fromisoformat(row["updated_at"]),
            )
        )
    # Parents first, so the self-referencing foreign key holds at every insert.
    for task in sorted(tasks, key=lambda task: task.parent_id is not None):
        session.add(task)
        await session.flush()
    session.add_all([
        TagAssignment(
            tag_id=ids[tag],
            content_urn=build_content_urn(ContentType.TASK, ids[row["id"]]),
            content_type=ContentType.TASK.value,
        )
        for row in CASES["tasks"]
        for tag in row.get("tags", [])
    ])
    await session.commit()
    # updated_at follows every write; pin it back to the file's value.
    for row in CASES["tasks"]:
        await session.execute(
            update(Task)
            .where(Task.id == ids[row["id"]])
            .values(updated_at=datetime.fromisoformat(row["updated_at"]))
        )
    await session.commit()
    return SimpleNamespace(project_id=project.id, ids=ids, names={v: k for k, v in ids.items()})


async def _cleanup(session: AsyncSession, env: SimpleNamespace, seeded: SimpleNamespace) -> None:
    await session.rollback()
    task_ids = [seeded.ids[row["id"]] for row in CASES["tasks"]]
    await session.execute(
        delete(TagAssignment).where(
            TagAssignment.content_urn.in_([
                build_content_urn(ContentType.TASK, task_id) for task_id in task_ids
            ])
        )
    )
    await session.execute(delete(Tag).where(Tag.organization_id == env.org_id))
    await session.execute(update(Task).where(Task.id.in_(task_ids)).values(parent_id=None))
    await session.execute(delete(Task).where(Task.project_id == seeded.project_id))
    await session.execute(delete(Sprint).where(Sprint.project_id == seeded.project_id))
    await session.execute(delete(ViewConfig).where(ViewConfig.project_id == seeded.project_id))
    await session.execute(
        delete(FieldDefinition).where(FieldDefinition.project_id == seeded.project_id)
    )
    await session.execute(delete(Project).where(Project.id == seeded.project_id))
    await session.commit()


@pytest_asyncio.fixture(loop_scope="session")
async def seeded(session, env):
    data = await _seed(session, env)
    try:
        yield data
    finally:
        await _cleanup(session, env, data)


async def _list(session, env, seeded, **kwargs) -> list[str]:
    zone = kwargs.pop("time_zone", CONTEXT["time_zone"])
    page = await TaskReader(session).list_page(
        kwargs.pop("user_id", env.admin_id),
        env.org_id,
        TaskListing(seeded.project_id, time_zone=zone, **kwargs),
        now=noon_of_today(zone),
    )
    assert page.total_count == len(page.tasks) and page.next_cursor is None
    return [seeded.names[task.id] for task in page.tasks]


async def test_every_filter_case_keeps_what_the_web_keeps(session, env, seeded) -> None:
    mismatches = {}
    for case in CASES["filters"]:
        kept = await _list(
            session,
            env,
            seeded,
            task_filter=task_filter(case, seeded.ids),
            time_zone=case.get("time_zone", CONTEXT["time_zone"]),
        )
        if sorted(kept) != case["expected"]:
            mismatches[case["name"]] = sorted(kept)
    assert mismatches == {}


async def test_extreme_calendar_bounds_return_rows_without_overflow(session, env, seeded) -> None:
    fields = [
        TaskFieldRef(ref=Oneof(field="field_id", value="field_due_date")),
        TaskFieldRef(ref=Oneof(field="pseudo", value=TaskPseudoField.CREATED_AT)),
    ]
    operators = TaskFilterOperator
    for field in fields:
        for zone in ("UTC", "Asia/Tokyo", "America/Los_Angeles"):
            for day, operator, matches in (
                ("0001-01-01", operators.BEFORE, False),
                ("0001-01-01", operators.ON_OR_AFTER, True),
                ("9999-12-31", operators.AFTER, False),
                ("9999-12-31", operators.IS, False),
                ("9999-12-31", operators.ON_OR_BEFORE, True),
            ):
                group = TaskFilterGroup(
                    nodes=[
                        TaskFilterNode(
                            node=Oneof(
                                field="condition",
                                value=TaskFilterCondition(
                                    field=field,
                                    operator=operator,
                                    value=TaskFilterValue(
                                        value=Oneof(
                                            field="date",
                                            value=TaskFilterDate(
                                                value=Oneof(field="fixed", value=day)
                                            ),
                                        )
                                    ),
                                ),
                            )
                        )
                    ]
                )
                kept = await _list(session, env, seeded, task_filter=group, time_zone=zone)
                expected = [
                    row["id"]
                    for row in CASES["tasks"]
                    if matches and (field.has_field("pseudo") or row.get("due_date"))
                ]
                assert sorted(kept) == sorted(expected), (field, zone, day, operator)
    full_range = TaskFilterGroup(
        nodes=[
            TaskFilterNode(
                node=Oneof(
                    field="condition",
                    value=TaskFilterCondition(
                        field=fields[1],
                        operator=operators.BETWEEN,
                        value=TaskFilterValue(
                            value=Oneof(
                                field="date_range",
                                value=TaskFilterDateRange(
                                    start=TaskFilterDate(
                                        value=Oneof(field="fixed", value="0001-01-01")
                                    ),
                                    end=TaskFilterDate(
                                        value=Oneof(field="fixed", value="9999-12-31")
                                    ),
                                ),
                            )
                        ),
                    ),
                )
            )
        ]
    )
    assert set(await _list(session, env, seeded, task_filter=full_range)) == {
        row["id"] for row in CASES["tasks"]
    }


async def test_a_filter_on_an_unknown_field_is_refused(session, env, seeded) -> None:
    for case in CASES["rejected_filters"]:
        with pytest.raises(ValidationError, match="gone"):
            await _list(session, env, seeded, task_filter=task_filter(case, seeded.ids))


async def test_every_sort_case_orders_as_the_web_does(session, env, seeded) -> None:
    mismatches = {}
    for case in CASES["sorts"]:
        ordered = await _list(session, env, seeded, sort=sort_keys(case, seeded.ids))
        if ordered != case["expected"]:
            mismatches[case["name"]] = ordered
    assert mismatches == {}


async def test_every_sort_case_keeps_its_order_across_pages(session, env, seeded) -> None:
    """One task per page, so every pair of neighbours, empty values included, crosses a cursor."""
    reader = TaskReader(session)
    mismatches = {}
    for case in CASES["sorts"]:
        listing = TaskListing(
            seeded.project_id,
            sort=sort_keys(case, seeded.ids),
            time_zone=CONTEXT["time_zone"],
        )
        walked, cursor = [], None
        while len(walked) <= len(CASES["tasks"]):
            page = await reader.list_page(
                env.admin_id,
                env.org_id,
                listing,
                cursor=cursor,
                limit=1,
                now=noon_of_today(CONTEXT["time_zone"]),
            )
            walked += [seeded.names[task.id] for task in page.tasks]
            cursor = page.next_cursor
            if cursor is None:
                break
        if walked != case["expected"]:
            mismatches[case["name"]] = walked
    assert mismatches == {}


async def test_the_current_user_in_a_shared_view_is_each_caller(session, env, seeded) -> None:
    mine = TaskFilterGroup(
        logic=FilterLogic.AND,
        nodes=[
            TaskFilterNode(
                node=Oneof(
                    field="condition",
                    value=TaskFilterCondition(
                        field=TaskFieldRef(ref=Oneof(field="field_id", value="field_assignee")),
                        operator=TaskFilterOperator.IS_ANY_OF,
                        value=TaskFilterValue(
                            value=Oneof(
                                field="ids", value=TaskFilterIdSet(include_current_user=True)
                            )
                        ),
                    ),
                )
            )
        ],
    )
    view = await ProjectViewOperations(session).create(
        env.admin_id,
        env.org_id,
        seeded.project_id,
        name="My tasks",
        definition=ViewDefinition(layout=Oneof(field="table", value=TableLayout()), filter=mine),
        visibility=ProjectViewVisibility.SHARED,
    )

    # Named by id for one caller and by name, in any case, for the other.
    for user_id, named, expected in (
        (env.admin_id, view.id, ["story"]),
        (env.member_id, "my TASKS", ["task-b"]),
    ):
        assert await _list(session, env, seeded, user_id=user_id, view=named) == expected


async def test_an_unknown_view_lists_the_views_the_caller_has(session, env, seeded) -> None:
    with pytest.raises(ValidationError, match="Views: "):
        await _list(session, env, seeded, user_id=env.member_id, view="Nowhere")


def _on(field_id: str, operator: int, ids: list[str]) -> TaskFilterNode:
    return TaskFilterNode(
        node=Oneof(
            field="condition",
            value=TaskFilterCondition(
                field=TaskFieldRef(ref=Oneof(field="field_id", value=field_id)),
                operator=operator,
                value=TaskFilterValue(value=Oneof(field="ids", value=TaskFilterIdSet(ids=ids))),
            ),
        )
    )


async def test_a_view_on_a_deleted_field_keeps_what_the_web_keeps(session, env, seeded) -> None:
    # Once "size" is gone, "size is not s" matches nothing rather than every task, and the size
    # sort key drops, as the web evaluates the same stored view.
    either = TaskFilterGroup(
        logic=FilterLogic.OR,
        nodes=[
            _on("size", TaskFilterOperator.IS_NOT, ["s"]),
            _on("labels", TaskFilterOperator.IS_ANY_OF, ["l-ui"]),
        ],
    )
    by_size = TaskSort(
        field=TaskFieldRef(ref=Oneof(field="field_id", value="size")), direction=SortDirection.DESC
    )
    await ProjectViewOperations(session).create(
        env.admin_id,
        env.org_id,
        seeded.project_id,
        name="Sized",
        definition=ViewDefinition(
            layout=Oneof(field="table", value=TableLayout()), filter=either, sort=[by_size]
        ),
        visibility=ProjectViewVisibility.SHARED,
    )
    await session.execute(
        delete(FieldDefinition).where(
            FieldDefinition.project_id == seeded.project_id, FieldDefinition.id == "size"
        )
    )
    await session.commit()

    assert await _list(session, env, seeded, view="sized") == ["task-a", "task-b"]
    # A caller naming the deleted field is told so instead.
    with pytest.raises(ValidationError, match="size"):
        await _list(session, env, seeded, view="sized", sort=[by_size])


async def _soft_delete(session, task_id) -> None:
    await session.execute(update(Task).where(Task.id == task_id).values(is_deleted=True))
    await session.commit()


async def test_a_subtask_of_a_deleted_task_stays_one_level_down(session, env, seeded) -> None:
    await _soft_delete(session, seeded.ids["epic-task"])
    top_level = TaskFilterGroup(
        logic=FilterLogic.AND,
        nodes=[
            TaskFilterNode(
                node=Oneof(
                    field="condition",
                    value=TaskFilterCondition(
                        field=TaskFieldRef(ref=Oneof(field="pseudo", value=TaskPseudoField.DEPTH)),
                        operator=TaskFilterOperator.IS,
                        value=TaskFilterValue(value=Oneof(field="number", value=0)),
                    ),
                )
            )
        ],
    )
    # The web has not loaded the deleted epic but still counts the story's parent id.
    assert await _list(session, env, seeded, task_filter=top_level) == ["loose"]


async def test_a_person_outside_the_organization_sorts_by_id(session, env, seeded) -> None:
    stranger = User(
        email=f"stranger-{generate_id().hex[:8]}@example.com",
        username=f"stranger{generate_id().hex[:8]}",
        full_name="Zed Outsider",
    )
    session.add(stranger)
    await session.flush()
    await session.execute(
        update(Task).where(Task.id == seeded.ids["loose"]).values(assignee_ids=[str(stranger.id)])
    )
    await session.commit()
    try:
        by_assignee = [
            TaskSort(field=TaskFieldRef(ref=Oneof(field="field_id", value="field_assignee")))
        ]
        ordered = await _list(session, env, seeded, sort=by_assignee)
        # Not a member, so the name stays hidden and the id text, digits first, sorts ahead.
        assert ordered[:3] == ["loose", "task-b", "story"]
    finally:
        await session.execute(
            update(Task).where(Task.id == seeded.ids["loose"]).values(assignee_ids=[])
        )
        await session.execute(delete(User).where(User.id == stranger.id))
        await session.commit()


@pytest.mark.parametrize("field_id", ["field_assignee", "reviewer"])
async def test_person_fields_sort_groups_by_visible_names(
    session, env, second_env, seeded, field_id
) -> None:
    groups = [
        Group(
            id=UUID(identifier),
            organization_id=organization_id,
            name=name,
            slug=generate_id().hex,
            created_by_user_id=env.admin_id,
            is_private=private,
        )
        for identifier, organization_id, name, private in (
            ("ffffffff-0000-4000-8000-000000000001", env.org_id, "Alpha team", False),
            ("11111111-0000-4000-8000-000000000002", env.org_id, "Zulu team", False),
            ("22222222-0000-4000-8000-000000000003", env.org_id, "Middle private", True),
            ("33333333-0000-4000-8000-000000000004", second_env.org_id, "Foreign secret", False),
        )
    ]
    session.add_all(groups)
    await session.flush()
    task_names = ["task-a", "task-b", "story", "loose"]
    for name, group in zip(task_names, groups, strict=True):
        task = await session.get(Task, seeded.ids[name])
        if field_id == "field_assignee":
            task.assignee_ids = [str(group.id)]
        else:
            task.field_values = {**task.field_values, field_id: [str(group.id)]}
    await session.commit()
    by_person = [TaskSort(field=TaskFieldRef(ref=Oneof(field="field_id", value=field_id)))]

    async def ordered():
        return [
            name for name in await _list(session, env, seeded, sort=by_person) if name in task_names
        ]

    assert await ordered() == ["story", "loose", "task-a", "task-b"]
    membership = GroupMember(group_id=groups[2].id, user_id=env.admin_id)
    session.add(membership)
    await session.commit()
    assert await ordered() == ["loose", "task-a", "story", "task-b"]
    membership.is_active = False
    await session.commit()
    assert await ordered() == ["story", "loose", "task-a", "task-b"]


async def test_a_blocker_in_another_project_does_not_count(session, env, seeded) -> None:
    other = Project(
        organization_id=env.org_id,
        owner_id=env.member_id,
        access_mode=AccessMode.OWNER_ONLY,
        name=f"Hidden {generate_id().hex[:10]}",
        slug=f"HD{generate_id().hex[:8].upper()}",
    )
    session.add(other)
    await session.flush()
    hidden = Task(
        project_id=other.id,
        organization_id=env.org_id,
        owner_id=env.member_id,
        title="Hidden blocker",
        number=1,
    )
    session.add(hidden)
    await session.flush()
    await session.execute(
        update(Task)
        .where(Task.id == seeded.ids["story"])
        .values(blocked_by_task_ids=[str(hidden.id)])
    )
    await session.commit()
    blocked = TaskFilterGroup(
        logic=FilterLogic.AND,
        nodes=[
            TaskFilterNode(
                node=Oneof(
                    field="condition",
                    value=TaskFilterCondition(
                        field=TaskFieldRef(
                            ref=Oneof(field="pseudo", value=TaskPseudoField.IS_BLOCKED)
                        ),
                        operator=TaskFilterOperator.IS,
                        value=TaskFilterValue(value=Oneof(field="flag", value=True)),
                    ),
                )
            )
        ],
    )
    try:
        # The web resolves blockers among the project's own tasks, and so does the server.
        assert await _list(session, env, seeded, task_filter=blocked) == ["task-a"]
        # Completing the story names no blocker from the other project.
        story = await session.get(Task, seeded.ids["story"])
        validator = TaskValidator(session)
        assert await validator.blockers_resolved(story, completing=True) == []
        # And no new link reaches outside the project.
        with pytest.raises(ValidationError, match="this project"):
            await validator.validate_in_project(seeded.project_id, [hidden.id], "blocked_by")
        await validator.validate_in_project(
            seeded.project_id, [seeded.ids["loose"], seeded.ids["epic-task"]], "parent_id"
        )
    finally:
        await session.execute(delete(Task).where(Task.project_id == other.id))
        await session.execute(delete(Project).where(Project.id == other.id))
        await session.commit()


async def _exported(env, seeded, **kwargs) -> list[str]:
    request = ExportRequest(env.org_id, (seeded.project_id,), **kwargs)
    async with open_session() as export_session:
        ops = ProjectExportOperations(export_session)
        plan = await ops.prepare(env.admin_id, request)
        data = b"".join([chunk async for chunk in ops.stream(plan)])
    rows = list(csv.reader(io.StringIO(data.decode("utf-8-sig"))))[1:]
    by_number = {str(row["number"]): row["id"] for row in CASES["tasks"]}
    return [by_number[row[2].rsplit("-", 1)[1]] for row in rows]


async def _listed_now(session, env, seeded, **kwargs) -> list[str]:
    """The table's rows for the same clock the export runs on."""
    page = await TaskReader(session).list_page(
        env.admin_id, env.org_id, TaskListing(seeded.project_id, **kwargs)
    )
    return [seeded.names[task.id] for task in page.tasks]


async def test_every_filter_and_sort_case_exports_the_rows_the_table_lists(
    session, env, seeded
) -> None:
    mismatches = {}
    for case in CASES["filters"]:
        options = {
            "task_filter": task_filter(case, seeded.ids),
            "time_zone": case.get("time_zone", CONTEXT["time_zone"]),
        }
        exported = await _exported(env, seeded, **options)
        if exported != await _listed_now(session, env, seeded, **options):
            mismatches[case["name"]] = exported
    for case in CASES["sorts"]:
        options = {"sort": sort_keys(case, seeded.ids)}
        exported = await _exported(env, seeded, sort=tuple(options["sort"]))
        if exported != await _listed_now(session, env, seeded, **options):
            mismatches[case["name"]] = exported
    assert mismatches == {}
