"""Keep a client's copy of a project's tasks current: a snapshot once, then only what changed.

A pass is one snapshot or one delta, read over as many pages as it takes. Its first page pins the
snapshot ``xmin`` the next pass starts from. A transaction still open at that moment has an id at
or above ``xmin``, so whatever it commits later is in the next pass. Some rows arrive twice, none
is missed.
"""

import base64
import hashlib
from dataclasses import dataclass, field
from datetime import timedelta
from enum import StrEnum
from typing import Any
from uuid import UUID

from sqlalchemy import Row, Select, delete, func, literal, select, text, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.json_codec import dumps_bytes, loads
from uniffy.core.models.projects.task import Task
from uniffy.core.models.projects.task_removal import TaskRemoval
from uniffy.core.models.xid import Xid8
from uniffy.domains.projects.projects import ProjectOperations

MAX_SYNC_PAGE_SIZE = 500
CURSOR_LIFETIME = timedelta(days=7)
# Longer than a cursor lives: the transaction behind a removal can have started well before the
# snapshot that cursor was taken from.
REMOVAL_RETENTION = CURSOR_LIFETIME + timedelta(days=1)

_MAX_XID = 2**63 - 1
_FIRST_ID = UUID(int=0)
# Transaction ids belong to one history of one database. A restored dump has new table ids, another
# server its own identifier, and a point in time recovery a new timeline; a cursor from before any
# of those could skip changes, so all three are part of what it is bound to.
_CLOCK = text(
    "SELECT pg_snapshot_xmin(snapshot) AS xmin, pg_snapshot_xmax(snapshot) AS xmax, "
    "extract(epoch FROM now())::bigint AS seconds, "
    "concat_ws(':', system.system_identifier, checkpoint.timeline_id, "
    "'projects_tasks'::regclass::oid) AS history "
    "FROM pg_current_snapshot() AS snapshot, pg_control_system() AS system, "
    "pg_control_checkpoint() AS checkpoint"
)


class SyncMode(StrEnum):
    # Newest change first, so a large project shows what people work on before the rest arrives.
    # Rows that change meanwhile move behind the start, where the delta that follows finds them.
    SNAPSHOT = "s"
    # Oldest change first, so rows that change meanwhile move ahead and the pass still meets them.
    DELTA = "d"


@dataclass(frozen=True, slots=True)
class SyncStart:
    """Where a pass begins, and when that was read, in database seconds."""

    xid: int
    seconds: int


@dataclass(frozen=True, slots=True)
class SyncCursor:
    mode: SyncMode
    # Last row sent; the snapshot's first page has none.
    xid: int
    row_id: UUID
    # When the pass this position belongs to was pinned.
    seconds: int
    # Where the next pass starts. None at the start of a pass, which pins its own.
    following: SyncStart | None = None

    @property
    def pinned_xid(self) -> int:
        """The snapshot horizon behind this cursor. ``xid`` itself can lie far ahead of it, on a
        row that came with a restored dump.
        """
        return self.xid if self.following is None else self.following.xid

    def encode(self, binding: str) -> str:
        payload: dict[str, str | int | list[int]] = {
            "f": binding,
            "m": self.mode,
            "x": self.xid,
            "i": str(self.row_id),
            "t": self.seconds,
        }
        if self.following is not None:
            payload["n"] = [self.following.xid, self.following.seconds]
        return base64.urlsafe_b64encode(dumps_bytes(payload)).decode("ascii").rstrip("=")

    @classmethod
    def decode(cls, token: str, binding: str) -> SyncCursor | None:
        """None for anything this caller cannot continue; the client then starts over."""
        try:
            padding = "=" * (-len(token) % 4)
            data = loads(base64.urlsafe_b64decode((token + padding).encode("ascii")))
            if data["f"] != binding:
                return None
            following = data.get("n")
            return cls(
                mode=SyncMode(data["m"]),
                xid=_number(data["x"]),
                row_id=UUID(data["i"]),
                seconds=_number(data["t"]),
                following=SyncStart(*map(_number, following)) if following is not None else None,
            )
        except ValueError, KeyError, TypeError, AttributeError:
            return None


@dataclass(frozen=True, slots=True)
class SyncPage:
    # Plain rows: a mapped object per task costs more than reading it, and nothing here edits one.
    tasks: list[Row] = field(default_factory=list)
    removed_task_ids: list[UUID] = field(default_factory=list)
    next_cursor: str = ""
    has_more: bool = False
    reset: bool = False


@dataclass(frozen=True, slots=True)
class _Scope:
    organization_id: UUID
    project_id: UUID
    limit: int


def _number(raw: object) -> int:
    if isinstance(raw, bool) or not isinstance(raw, int) or not 0 <= raw <= _MAX_XID:
        raise ValueError("not a position")
    return raw


def _position(cursor: SyncCursor) -> Any:
    return tuple_(literal(cursor.xid, Xid8), literal(cursor.row_id))


class TaskSync:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def page(
        self,
        user_id: UUID,
        organization_id: UUID,
        project_id: UUID,
        *,
        cursor: str = "",
        limit: int = MAX_SYNC_PAGE_SIZE,
    ) -> SyncPage:
        """The view gate runs on every page and before the cursor is read, so access that ended
        since the last page ends the sync too.
        """
        await ProjectOperations(self.session).get_by_id(user_id, organization_id, project_id)
        # Read before the rows. Pinned after them, it could pass over a transaction that
        # committed in between.
        clock = (await self.session.execute(_CLOCK)).one()
        binding = hashlib.sha256(
            f"{organization_id}:{user_id}:{project_id}:{clock.history}".encode()
        ).hexdigest()[:32]
        start = SyncStart(clock.xmin, clock.seconds)
        scope = _Scope(
            organization_id,
            project_id,
            max(1, min(limit, MAX_SYNC_PAGE_SIZE)) if limit else MAX_SYNC_PAGE_SIZE,
        )
        if not cursor:
            return await self._snapshot(scope, binding, None, start)

        position = SyncCursor.decode(cursor, binding)
        oldest = clock.seconds - int(CURSOR_LIFETIME.total_seconds())
        # A pass pinned past every id handed out is from a history this database no longer has.
        if position is None or position.seconds < oldest or position.pinned_xid > clock.xmax:
            return SyncPage(reset=True)
        following = position.following or start
        if position.mode is SyncMode.SNAPSHOT:
            return await self._snapshot(scope, binding, position, following)
        return await self._delta(scope, binding, position, following, clock.xmax)

    async def _snapshot(
        self, scope: _Scope, binding: str, position: SyncCursor | None, following: SyncStart
    ) -> SyncPage:
        query = _project_tasks(scope).where(Task.is_deleted.is_(False))
        if position is not None:
            query = query.where(tuple_(Task.change_xid, Task.id) < _position(position))
        query = query.order_by(Task.change_xid.desc(), Task.id.desc()).limit(scope.limit + 1)
        tasks = list((await self.session.execute(query)).all())
        if len(tasks) > scope.limit:
            tasks = tasks[: scope.limit]
            last = tasks[-1]
            cursor = SyncCursor(
                SyncMode.SNAPSHOT, last.change_xid, last.id, following.seconds, following
            )
            return SyncPage(tasks=tasks, next_cursor=cursor.encode(binding), has_more=True)
        # Tasks removed while the pages went out were already sent, so the caller goes on into the
        # first delta. One page is one read, which leaves nothing to catch up on.
        return SyncPage(
            tasks=tasks,
            next_cursor=_starting(following).encode(binding),
            has_more=position is not None,
        )

    async def _delta(
        self, scope: _Scope, binding: str, position: SyncCursor, following: SyncStart, xmax: int
    ) -> SyncPage:
        # Rows of a restored dump keep ids of the old server, which can lie far ahead of this one.
        # The snapshot delivered them; without the upper bound every delta would send them again.
        ceiling = literal(xmax, Xid8)
        changed = await self.session.execute(
            _project_tasks(scope)
            .where(tuple_(Task.change_xid, Task.id) > _position(position), Task.change_xid < ceiling)
            .order_by(Task.change_xid, Task.id)
            .limit(scope.limit + 1)
        )
        removed = await self.session.execute(
            select(TaskRemoval.removed_xid, TaskRemoval.task_id)
            .where(
                TaskRemoval.project_id == scope.project_id,
                TaskRemoval.organization_id == scope.organization_id,
                tuple_(TaskRemoval.removed_xid, TaskRemoval.task_id) > _position(position),
                TaskRemoval.removed_xid < ceiling,
            )
            .order_by(TaskRemoval.removed_xid, TaskRemoval.task_id)
            .limit(scope.limit + 1)
        )
        rows: list[tuple[int, UUID, Row | None]] = [
            (task.change_xid, task.id, None if task.is_deleted else task) for task in changed
        ]
        rows += [(xid, task_id, None) for xid, task_id in removed]
        rows.sort(key=lambda row: row[:2])
        has_more = len(rows) > scope.limit
        rows = rows[: scope.limit]
        if has_more:
            xid, row_id, _ = rows[-1]
            cursor = SyncCursor(SyncMode.DELTA, xid, row_id, position.seconds, following)
        else:
            cursor = _starting(following)
        return SyncPage(
            tasks=[task for _, _, task in rows if task is not None],
            removed_task_ids=[row_id for _, row_id, task in rows if task is None],
            next_cursor=cursor.encode(binding),
            has_more=has_more,
        )


async def prune_removals(session: AsyncSession, *, batch_size: int) -> int:
    """Forget one batch of removals that every cursor still accepted was taken after."""
    expired = (
        select(TaskRemoval.project_id, TaskRemoval.removed_xid, TaskRemoval.task_id)
        .where(TaskRemoval.removed_at < func.now() - REMOVAL_RETENTION)
        .order_by(TaskRemoval.removed_at)
        .limit(batch_size)
    )
    result = await session.execute(
        delete(TaskRemoval)
        .where(
            tuple_(TaskRemoval.project_id, TaskRemoval.removed_xid, TaskRemoval.task_id).in_(expired)
        )
        .execution_options(synchronize_session=False)
    )
    return result.rowcount


def _project_tasks(scope: _Scope) -> Select[Any]:
    return select(*Task.__table__.columns).where(
        Task.project_id == scope.project_id, Task.organization_id == scope.organization_id
    )


def _starting(start: SyncStart) -> SyncCursor:
    return SyncCursor(SyncMode.DELTA, start.xid, _FIRST_ID, start.seconds)
