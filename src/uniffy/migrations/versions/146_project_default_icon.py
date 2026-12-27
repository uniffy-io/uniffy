"""Move projects off the default icon no client can draw."""

import sqlalchemy as sa
from alembic import op

revision: str = "146"
down_revision: str | None = "145"
branch_labels: str | None = None
depends_on: str | None = None

_TABLE = "projects_projects"
_ICON = "icon"
_UNKNOWN_ICON = "folder"
_DEFAULT_ICON = "kanban"


def upgrade() -> None:
    op.alter_column(_TABLE, _ICON, server_default=_DEFAULT_ICON)
    projects = sa.table(_TABLE, sa.column(_ICON, sa.String))
    op.execute(
        projects
        .update()
        .where(projects.c[_ICON] == _UNKNOWN_ICON)
        .values({_ICON: _DEFAULT_ICON})
    )


def downgrade() -> None:
    op.alter_column(_TABLE, _ICON, server_default=_UNKNOWN_ICON)
