"""Projects, tasks, notes, sharing, tags and inbox history of the scale lab, in bulk."""

from uuid import UUID

from uniffy.core.models.projects.field_definition import DefaultTaskStatusId
from uniffy.core.types import NotificationType
from uniffy.scripts.org_scale.db import SeedConnection
from uniffy.scripts.org_scale.sizes import Scale

PRIORITIES = ["priority_low", "priority_medium", "priority_high", "priority_urgent"]
VERBS = ["Fix", "Ship", "Review", "Draft", "Migrate", "Measure", "Plan", "Test", "Refine"]
NOUNS = ["login flow", "billing page", "search index", "export job", "audit log", "sidebar",
         "release notes", "mobile build", "onboarding", "rate limits", "API docs"]  # fmt: skip
INBOX_TYPES = [
    NotificationType.CHAT_MENTION,
    NotificationType.CHAT_DM,
    NotificationType.CHAT_THREAD_REPLY,
    NotificationType.TASK_ASSIGNED,
    NotificationType.CONTENT_SHARED,
    NotificationType.CONTENT_MENTIONED,
    NotificationType.COMMENT_ADDED,
]


async def seed_projects(conn: SeedConnection, *, organization_id: UUID, scale: Scale) -> None:
    """Project rows and ``scale_projects``; the caller stages their default fields and views."""
    await conn.execute(
        """
        INSERT INTO projects_projects (id, organization_id, owner_id, access_mode,
                                       baseline_role, name, slug, task_counter, created_at,
                                       updated_at)
        SELECT uuidv7(), $1::uuid,
               (SELECT user_id FROM scale_users WHERE n = 1 + (p * 13) % $3::int),
               CASE WHEN p % 5 = 0 THEN 'EXPLICIT_MEMBERS' ELSE 'OPEN_TO_ORG' END::accessmode,
               CASE WHEN p % 5 = 0 THEN NULL ELSE 'EDITOR' END::contentrole,
               CASE WHEN p = 1 THEN 'Platform' ELSE format('Project %s', p) END,
               format('scale-project-%s', p), 0, now() - interval '400 days', now()
        FROM generate_series(1, $2::int) AS p
        """,
        organization_id,
        scale.projects,
        scale.active,
    )
    await conn.execute(
        """
        CREATE TEMP TABLE scale_projects ON COMMIT DROP AS
        SELECT id AS project_id, substring(slug FROM '([0-9]+)$')::int AS seq, owner_id,
               CASE WHEN slug = 'scale-project-1' THEN $2::int
                    ELSE greatest(10, ($3::int / greatest($4::int - 1, 1)
                                       * (0.5 + random()))::int) END AS task_target
        FROM projects_projects WHERE organization_id = $1::uuid AND slug LIKE 'scale-project-%'
        """,
        organization_id,
        scale.big_project_tasks,
        scale.other_tasks,
        scale.projects,
    )
    await conn.execute(
        """
        INSERT INTO permissions_content_members (id, organization_id, content_type, content_id,
            subject_type, subject_id, role, added_by_user_id, added_at)
        SELECT uuidv7(), $1::uuid, 'PROJECT', p.project_id, 'GROUP', g.group_id,
               CASE WHEN g.t % 2 = 0 THEN 'EDITOR' ELSE 'VIEWER' END::contentrole, p.owner_id,
               now()
        FROM scale_projects p
        JOIN projects_projects pp ON pp.id = p.project_id AND pp.access_mode = 'EXPLICIT_MEMBERS'
        JOIN scale_teams g ON g.t IN (1 + p.seq % 100, 1 + (p.seq * 3) % 100)
        ON CONFLICT DO NOTHING
        """,
        organization_id,
    )


async def seed_tasks(conn: SeedConnection, *, organization_id: UUID, scale: Scale) -> None:
    # Old work is mostly done; open tasks are due within three months, 5% of them overdue.
    await conn.execute(
        """
        INSERT INTO projects_tasks (id, project_id, organization_id, owner_id, title, status,
            priority, assignee_ids, due_date, completed_at, sort_order, number, task_type,
            created_at, updated_at)
        SELECT uuidv7(t.created - clock_timestamp()), p.project_id, $1::uuid, p.owner_id,
               format('%s %s %s', ($2::text[])[1 + i % cardinality($2::text[])],
                      ($3::text[])[1 + (i / 7) % cardinality($3::text[])], i),
               t.status, ($4::text[])[1 + floor(random() * 4)::int],
               CASE WHEN t.r < 0.1 THEN NULL ELSE jsonb_build_array(t.assignee::text) END,
               CASE WHEN t.status = $8::text
                    THEN to_char(t.created + interval '14 days', 'YYYY-MM-DD')
                    WHEN t.r < 0.3 THEN NULL
                    WHEN random() < 0.05
                    THEN to_char(current_date - (1 + floor(random() * 30))::int, 'YYYY-MM-DD')
                    ELSE to_char(current_date + floor(random() * 90)::int, 'YYYY-MM-DD') END,
               CASE WHEN t.status = $8::text THEN t.created + interval '10 days' END,
               i * 1000, i, 'task', t.created, t.created
        FROM scale_projects p
        CROSS JOIN LATERAL generate_series(1, p.task_target) AS i
        CROSS JOIN LATERAL (
            SELECT x.created, x.r,
                   CASE WHEN x.created < now() - interval '60 days' AND x.r2 < 0.8 THEN $8::text
                        WHEN x.r2 < 0.3 THEN $8::text
                        WHEN x.r2 < 0.6 THEN ($7::text[])[2]
                        WHEN x.r2 < 0.7 THEN ($7::text[])[3]
                        ELSE ($7::text[])[1] END AS status,
                   CASE WHEN random() < 0.7
                        THEN ($5::uuid[])[1 + floor(random() * cardinality($5::uuid[]))::int]
                        ELSE ($6::uuid[])[1 + floor(random() * cardinality($6::uuid[]))::int]
                   END AS assignee
            FROM (SELECT now() - random() * interval '365 days' AS created, random() AS r,
                         random() AS r2, i AS seq) AS x
        ) AS t
        """,
        organization_id,
        VERBS,
        NOUNS,
        PRIORITIES,
        await _ids(conn, active_only=True, active=scale.active),
        await _ids(conn, active_only=False, active=scale.active),
        [DefaultTaskStatusId.TODO, DefaultTaskStatusId.IN_PROGRESS, DefaultTaskStatusId.REVIEW],
        DefaultTaskStatusId.COMPLETED.value,
    )
    await conn.execute(
        """
        UPDATE projects_projects pp SET task_counter = p.task_target
        FROM scale_projects p WHERE pp.id = p.project_id;
        INSERT INTO projects_task_watchers (id, user_id, organization_id, task_id, created_at)
        SELECT uuidv7(), (t.assignee_ids ->> 0)::uuid, t.organization_id, t.id, t.created_at
        FROM projects_tasks t JOIN scale_projects p USING (project_id)
        WHERE t.assignee_ids IS NOT NULL AND random() < 0.4
        ON CONFLICT DO NOTHING
        """
    )
    # The reminder job would otherwise send every overdue task's notice the minute the seed
    # commits; tomorrow they go out as they would in a live organization.
    await conn.execute(
        """
        INSERT INTO projects_task_reminders (task_id, organization_id, reminded_on)
        SELECT t.id, t.organization_id, (now() AT TIME ZONE 'UTC')::date
        FROM projects_tasks t JOIN scale_projects p USING (project_id)
        WHERE t.completed_at IS NULL AND t.is_deleted = false AND t.due_date IS NOT NULL
          AND t.due_date <= to_char((now() AT TIME ZONE 'UTC')::date + 1, 'YYYY-MM-DD')
        ON CONFLICT DO NOTHING
        """
    )


async def seed_notes(conn: SeedConnection, *, organization_id: UUID, scale: Scale) -> None:
    await conn.execute(
        """
        INSERT INTO notes_notes (id, organization_id, owner_id, access_mode, baseline_role,
                                 node_type, title, content, slug, created_at, updated_at)
        SELECT uuidv7(t.at - clock_timestamp()), $1::uuid, t.owner, t.mode,
               CASE WHEN t.mode = 'OPEN_TO_ORG' THEN 'VIEWER' END::contentrole, 'NOTE',
               format('%s notes %s', ($3::text[])[1 + i % cardinality($3::text[])], i),
               repeat(($2::text[])[1 + i % cardinality($2::text[])] || E'\n\n', 1 + i % 20),
               format('scale-note-%s', i), t.at, t.at
        FROM generate_series(1, $4::int) AS i
        CROSS JOIN LATERAL (
            SELECT now() - random() * interval '700 days' + i * interval '0 seconds' AS at,
                   CASE WHEN random() < 0.7
                        THEN ($5::uuid[])[1 + floor(random() * cardinality($5::uuid[]))::int]
                        ELSE ($6::uuid[])[1 + floor(random() * cardinality($6::uuid[]))::int]
                   END AS owner,
                   (ARRAY['OWNER_ONLY', 'OPEN_TO_ORG', 'OPEN_TO_ORG', 'EXPLICIT_MEMBERS',
                          'EXPLICIT_MEMBERS'])[1 + i % 5]::accessmode AS mode
        ) AS t
        """,
        organization_id,
        VERBS,
        NOUNS,
        scale.notes,
        await _ids(conn, active_only=True, active=scale.active),
        await _ids(conn, active_only=False, active=scale.active),
    )
    # Explicit notes are shared with one to four people or teams, people mostly active ones.
    await conn.execute(
        """
        INSERT INTO permissions_content_members (id, organization_id, content_type, content_id,
            subject_type, subject_id, role, added_by_user_id, added_at)
        SELECT uuidv7(), $1::uuid, 'NOTE', n.id, x.kind,
               CASE WHEN x.kind = 'USER'
                    THEN ($2::uuid[])[1 + floor(x.r * cardinality($2::uuid[]))::int]
                    ELSE ($3::uuid[])[1 + floor(x.r * cardinality($3::uuid[]))::int] END,
               (ARRAY['VIEWER', 'COMMENTER', 'EDITOR'])[1 + k % 3]::contentrole, n.owner_id,
               n.created_at
        FROM notes_notes n
        CROSS JOIN LATERAL generate_series(1, 1 + abs(hashtext(n.id::text)) % 4) AS k
        CROSS JOIN LATERAL (
            SELECT CASE WHEN random() < 0.6 THEN 'USER' ELSE 'GROUP' END::subjecttype AS kind,
                   random() AS r, k AS seq
        ) AS x
        WHERE n.organization_id = $1::uuid AND n.access_mode = 'EXPLICIT_MEMBERS'
          AND n.slug LIKE 'scale-note-%'
        ON CONFLICT DO NOTHING
        """,
        organization_id,
        await _ids(conn, active_only=True, active=scale.active),
        [row["group_id"] for row in await conn.fetch("SELECT group_id FROM scale_teams")],
    )


async def seed_tags(
    conn: SeedConnection, *, organization_id: UUID, owner_id: UUID, scale: Scale
) -> None:
    await conn.execute(
        """
        INSERT INTO tags (id, organization_id, name, slug, created_by, created_at, updated_at)
        SELECT uuidv7(), $1::uuid, format('scale %s', t), format('scale-%s', t), $2::uuid,
               now(), now()
        FROM generate_series(1, $3::int) AS t
        """,
        organization_id,
        owner_id,
        scale.tags,
    )
    tag_ids = [
        row["id"]
        for row in await conn.fetch(
            "SELECT id FROM tags WHERE organization_id = $1::uuid AND slug LIKE 'scale-%'",
            organization_id,
        )
    ]
    for table, content_type, limit in (
        ("notes_notes", "NOTE", scale.tagged_notes),
        ("projects_tasks", "TASK", scale.tagged_tasks),
    ):
        await conn.execute(
            f"""
            INSERT INTO tag_assignments (tag_id, content_urn, content_type, sources, assigned_by,
                                         assigned_at)
            SELECT ($2::uuid[])[1 + floor(random() * cardinality($2::uuid[]))::int],
                   'urn:uniffy:content:{content_type}:' || c.id, '{content_type}',
                   ARRAY['manual'], $3::uuid, c.created_at
            FROM (SELECT id, created_at FROM {table} WHERE organization_id = $1::uuid
                  ORDER BY random() LIMIT $4::int) AS c
            CROSS JOIN LATERAL generate_series(1, CASE WHEN random() < 0.3 THEN 2 ELSE 1 END
                                                  + 0 * length(c.id::text)) AS k
            ON CONFLICT DO NOTHING
            """,  # noqa: S608 - table and type come from the fixed tuple above
            organization_id,
            tag_ids,
            owner_id,
            limit,
        )


async def seed_notifications(
    conn: SeedConnection, *, organization_id: UUID, owner_id: UUID, scale: Scale
) -> None:
    sources = [
        row["urn"]
        for row in await conn.fetch(
            """
            (SELECT 'urn:uniffy:content:TASK:' || id AS urn FROM projects_tasks
             WHERE organization_id = $1::uuid LIMIT 3000)
            UNION ALL
            (SELECT 'urn:uniffy:content:NOTE:' || id FROM notes_notes
             WHERE organization_id = $1::uuid LIMIT 3000)
            """,
            organization_id,
        )
    ]
    await conn.execute(
        """
        INSERT INTO notifications (id, organization_id, user_id, notification_type, title,
            source_urn, actor_id, is_read, read_at, created_at, event_id)
        SELECT uuidv7(t.at - clock_timestamp()), $1::uuid, r.user_id, t.kind,
               format('%s update %s', t.kind, i), t.urn, t.actor, t.read,
               CASE WHEN t.read THEN t.at + interval '1 hour' END, t.at, uuidv7()
        FROM (SELECT $2::uuid AS user_id, $3::int AS total
              UNION ALL SELECT user_id, $4::int FROM scale_users WHERE n <= $5::int) AS r
        CROSS JOIN LATERAL generate_series(1, r.total) AS i
        CROSS JOIN LATERAL (
            SELECT now() - random() * interval '90 days' + i * interval '0 seconds' AS at,
                   ($6::text[])[1 + floor(random() * cardinality($6::text[]))::int] AS kind,
                   ($7::text[])[1 + floor(random() * cardinality($7::text[]))::int] AS urn,
                   ($8::uuid[])[1 + floor(random() * cardinality($8::uuid[]))::int] AS actor,
                   random() < 0.92 AS read
        ) AS t
        """,
        organization_id,
        owner_id,
        scale.owner_notifications,
        scale.active_notifications,
        scale.active,
        [kind.value for kind in INBOX_TYPES],
        sources,
        await _ids(conn, active_only=True, active=scale.active),
    )


async def _ids(conn: SeedConnection, *, active_only: bool, active: int) -> list[UUID]:
    rows = await conn.fetch(
        "SELECT user_id FROM scale_users WHERE $1::bool = false OR n <= $2::int ORDER BY n",
        active_only,
        active,
    )
    return [row["user_id"] for row in rows]
