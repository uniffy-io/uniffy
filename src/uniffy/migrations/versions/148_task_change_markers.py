"""Mark every task with the transaction that last changed it, and remember deleted tasks.

Revision ID: 148
Revises: 147
Create Date: 2026-12-28

A client that keeps a copy of a project asks for what changed since its last visit. A timestamp
cannot answer that: a transaction that commits late carries an earlier time than one the client
has already seen. Transaction ids can, because every transaction still open when the client read
has an id at or above that snapshot's ``xmin``.

Triggers set the marker, so bulk SQL, imports and cascades move it too. Tag assignments and tag
names live in other tables but show on the task, so changing them marks the task. The column
starts from a constant, which PostgreSQL stores without rewriting the table; every row then counts
as unchanged since before the first cursor. The index builds ``CONCURRENTLY`` so populated task
tables keep taking writes. Task updates were never HOT, because ``updated_at`` is indexed, so the
index costs them one more entry and nothing else.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "148"
down_revision: str | None = "147"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_INDEX = "ix_projects_tasks_project_change"
_INVALID = sa.text("SELECT NOT indisvalid FROM pg_index WHERE indexrelid = to_regclass(:name)")

_MARK_TASK = """
CREATE OR REPLACE FUNCTION projects_tasks_mark_changed() RETURNS trigger AS $$
BEGIN
    NEW.change_xid := pg_current_xact_id();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql
"""
_RECORD_REMOVALS = """
CREATE OR REPLACE FUNCTION projects_tasks_record_removals() RETURNS trigger AS $$
BEGIN
    INSERT INTO projects_task_removals
        (project_id, removed_xid, task_id, organization_id, removed_at)
    SELECT project_id, pg_current_xact_id(), id, organization_id, clock_timestamp()
    FROM removed;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql
"""
# The rows lock in id order, so two statements over the same tasks cannot deadlock. EXECUTE plans
# each call for its own row count; a plan cached from a bulk change would make every later single
# assignment on that connection scan the whole task table.
_MARK_TAGGED = """
CREATE OR REPLACE FUNCTION tag_assignments_mark_tasks() RETURNS trigger AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM changed WHERE content_type = 'TASK') THEN
        EXECUTE $statement$
            UPDATE projects_tasks AS task SET change_xid = pg_current_xact_id()
            FROM (
                SELECT id FROM projects_tasks
                WHERE id IN (
                    SELECT split_part(content_urn, ':', 5)::uuid FROM changed
                    WHERE content_type = 'TASK'
                )
                ORDER BY id FOR NO KEY UPDATE
            ) AS tagged
            WHERE task.id = tagged.id
        $statement$;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql
"""
_MARK_TAG_USERS = """
CREATE OR REPLACE FUNCTION tags_mark_tasks() RETURNS trigger AS $$
BEGIN
    EXECUTE $statement$
        UPDATE projects_tasks AS task SET change_xid = pg_current_xact_id()
        FROM (
            SELECT id FROM projects_tasks
            WHERE id IN (
                SELECT split_part(content_urn, ':', 5)::uuid FROM tag_assignments
                WHERE tag_id = $1 AND content_type = 'TASK'
            )
            ORDER BY id FOR NO KEY UPDATE
        ) AS tagged
        WHERE task.id = tagged.id
    $statement$ USING NEW.id;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql
"""
_TRIGGERS = (
    """
    CREATE OR REPLACE TRIGGER projects_tasks_mark_changed
        BEFORE INSERT OR UPDATE ON projects_tasks
        FOR EACH ROW EXECUTE FUNCTION projects_tasks_mark_changed()
    """,
    """
    CREATE OR REPLACE TRIGGER projects_tasks_record_removals
        AFTER DELETE ON projects_tasks REFERENCING OLD TABLE AS removed
        FOR EACH STATEMENT EXECUTE FUNCTION projects_tasks_record_removals()
    """,
    """
    CREATE OR REPLACE TRIGGER tag_assignments_mark_assigned_tasks
        AFTER INSERT ON tag_assignments REFERENCING NEW TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION tag_assignments_mark_tasks()
    """,
    """
    CREATE OR REPLACE TRIGGER tag_assignments_mark_unassigned_tasks
        AFTER DELETE ON tag_assignments REFERENCING OLD TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION tag_assignments_mark_tasks()
    """,
    """
    CREATE OR REPLACE TRIGGER tags_mark_tasks
        AFTER UPDATE OF name, slug, color, description ON tags
        FOR EACH ROW
        WHEN (
            (OLD.name, OLD.slug, OLD.color, OLD.description)
            IS DISTINCT FROM (NEW.name, NEW.slug, NEW.color, NEW.description)
        )
        EXECUTE FUNCTION tags_mark_tasks()
    """,
)


def upgrade() -> None:
    # The index build commits what comes before it, so a stopped upgrade runs all of this again.
    op.execute(
        "ALTER TABLE projects_tasks ADD COLUMN IF NOT EXISTS change_xid xid8 NOT NULL DEFAULT '0'"
    )
    op.execute("ALTER TABLE projects_tasks ALTER COLUMN change_xid SET DEFAULT pg_current_xact_id()")
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS projects_task_removals (
            project_id uuid NOT NULL REFERENCES projects_projects (id) ON DELETE CASCADE,
            removed_xid xid8 NOT NULL,
            task_id uuid NOT NULL,
            organization_id uuid NOT NULL REFERENCES login_organizations (id) ON DELETE CASCADE,
            removed_at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY (project_id, removed_xid, task_id)
        )
        """
    )
    op.create_index(
        "ix_projects_task_removals_removed_at",
        "projects_task_removals",
        ["removed_at"],
        if_not_exists=True,
    )
    for function in (_MARK_TASK, _RECORD_REMOVALS, _MARK_TAGGED, _MARK_TAG_USERS):
        op.execute(function)
    for trigger in _TRIGGERS:
        op.execute(trigger)
    with op.get_context().autocommit_block():
        # An interrupted concurrent build leaves an INVALID index that IF NOT EXISTS keeps.
        if op.get_bind().scalar(_INVALID, {"name": _INDEX}):
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {_INDEX}")
        op.execute(
            f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {_INDEX} "
            "ON projects_tasks (project_id, change_xid, id)"
        )


def downgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {_INDEX}")
    op.execute("DROP TRIGGER tags_mark_tasks ON tags")
    op.execute("DROP TRIGGER tag_assignments_mark_unassigned_tasks ON tag_assignments")
    op.execute("DROP TRIGGER tag_assignments_mark_assigned_tasks ON tag_assignments")
    op.execute("DROP TRIGGER projects_tasks_record_removals ON projects_tasks")
    op.execute("DROP TRIGGER projects_tasks_mark_changed ON projects_tasks")
    for function in (
        "tags_mark_tasks",
        "tag_assignments_mark_tasks",
        "projects_tasks_record_removals",
        "projects_tasks_mark_changed",
    ):
        op.execute(f"DROP FUNCTION {function}()")
    op.drop_table("projects_task_removals")
    op.drop_column("projects_tasks", "change_xid")
