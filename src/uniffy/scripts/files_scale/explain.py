"""Plans of the files list, folder and tree queries in the scale lab, run as one of its members.

Statements are captured from the real query code, compiled with literal values and run under
EXPLAIN (ANALYZE, BUFFERS), so a plan always matches the SQL the server sends.
"""

import re
import statistics
from collections.abc import Awaitable, Callable, Generator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from enum import Enum
from typing import Any
from uuid import UUID

from sqlalchemy import String, event, func, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import ORMExecuteState
from sqlalchemy.sql import Select
from sqlalchemy.sql.sqltypes import NullType

from uniffy.core.models import Organization, User
from uniffy.core.models.files.file import File
from uniffy.core.models.files.folder import Folder
from uniffy.core.models.tags.tag import Tag, TagAssignment
from uniffy.core.pagination import encode_keyset_cursor
from uniffy.core.types import AccessMode, ParentSelection, SortOrder
from uniffy.domains.files.folders.operations import FolderOperations
from uniffy.domains.files.folders.tree_reads import FolderTreeReader
from uniffy.domains.files.listing import FileFilters, FileListQuery, FileSortField, FileViewScope
from uniffy.domains.files.operations import FileOperations
from uniffy.infrastructure.database.session import close_db, init_db, open_session
from uniffy.scripts.files_scale.seed import LAB_SLUG

_FILES_TABLES = re.compile(r"\bFROM (files_files|files_folders)\b")
_EXECUTION = re.compile(r"Execution Time: ([\d.]+) ms")
_PLANNING = re.compile(r"Planning Time: ([\d.]+) ms")
# Scans of the files, folders and tag tables; permission lookups are small and always the same.
_ACCESS = re.compile(
    r"((?:Parallel )?(?:Seq Scan|Index Only Scan|Index Scan|Bitmap Index Scan)"
    r"(?: Backward)? (?:using|on) \w*(?:files|tag)\w*)"
)
_SORT = re.compile(r"Sort Method: ([\w-]+(?: [\w-]+)?)")
_BUFFERS = re.compile(r"Buffers: (shared [^\n]+)")


@dataclass(frozen=True, slots=True)
class Lab:
    organization_id: UUID
    user_id: UUID
    largest_folder_id: UUID
    widest_parent_id: UUID
    tag_ids_by_use: list[UUID]


@dataclass(frozen=True, slots=True)
class Measured:
    case: str
    statement: str
    sql: str
    plan: str
    median_ms: float
    planning_ms: float


@contextmanager
def _captured(session: AsyncSession) -> Generator[list[Any]]:
    statements: list[Any] = []

    def record(state: ORMExecuteState) -> None:
        if not state.is_relationship_load:
            statements.append(state.statement)

    event.listen(session.sync_session, "do_orm_execute", record)
    try:
        yield statements
    finally:
        event.remove(session.sync_session, "do_orm_execute", record)


def _literal_sql(session: AsyncSession, statement: Any) -> str:
    dialect = session.get_bind().dialect

    class LiteralCompiler(dialect.statement_compiler):
        def render_literal_value(self, value: Any, type_: Any) -> str:
            # An enum member bound without a column type is sent untyped at runtime and
            # PostgreSQL infers the enum; a quoted label resolves the same way.
            if isinstance(type_, NullType) and isinstance(value, Enum):
                return super().render_literal_value(value.value, String())
            rendered = super().render_literal_value(value, type_)
            # An array literal reads as text[]; the bound parameter carries its element type.
            if isinstance(type_, ARRAY):
                return f"{rendered}::{self.dialect.type_compiler_instance.process(type_)}"
            return rendered

    return str(LiteralCompiler(dialect, statement, compile_kwargs={"literal_binds": True}))


async def _measure(
    session: AsyncSession, case: str, statement: str, sql: str, runs: int
) -> Measured:
    connection = await session.connection()
    times: list[float] = []
    plan = ""
    for _ in range(runs):
        result = await connection.exec_driver_sql(f"EXPLAIN (ANALYZE, BUFFERS) {sql}")
        plan = "\n".join(row[0] for row in result)
        times.append(float(_EXECUTION.search(plan).group(1)))
    planning = _PLANNING.search(plan)
    return Measured(
        case=case,
        statement=statement,
        sql=sql,
        plan=plan,
        median_ms=statistics.median(times),
        planning_ms=float(planning.group(1)) if planning else 0.0,
    )


def _files_statements(session: AsyncSession, captured: list[Any]) -> list[tuple[Any, str]]:
    """Captured statements that read files or folders, membership lookups left out."""
    compiled = [(statement, _literal_sql(session, statement)) for statement in captured]
    return [(statement, sql) for statement, sql in compiled if _FILES_TABLES.search(sql)]


async def _list_case(
    session: AsyncSession,
    lab: Lab,
    case: str,
    listing: FileListQuery,
    *,
    deep_rows: int,
    runs: int,
) -> list[Measured]:
    """The first page with its count and, when ``deep_rows`` is set, a page that far in."""
    files = FileOperations(session)
    with _captured(session) as captured:
        page = await files.list_files(lab.user_id, lab.organization_id, listing)
    measured: list[Measured] = []
    page_statement: Select | None = None
    for statement, sql in _files_statements(session, captured):
        if sql.startswith("SELECT count(*)"):
            measured.append(await _measure(session, case, "count", sql, runs))
        else:
            page_statement = statement
            measured.append(await _measure(session, case, "page", sql, runs))

    depth = min(deep_rows, (page.total_count or 0) // 2)
    if page_statement is None or depth <= 0:
        return measured
    row = (await session.execute(page_statement.limit(1).offset(depth))).one()
    cursor = encode_keyset_cursor(row[1], row[0].id, listing.fingerprint())
    with _captured(session) as captured:
        await files.list_files(lab.user_id, lab.organization_id, listing, cursor=cursor)
    for _, sql in _files_statements(session, captured):
        measured.append(await _measure(session, case, f"page at row {depth}", sql, runs))
    return measured


async def _captured_case(
    session: AsyncSession,
    case: str,
    labels: list[str],
    read: Callable[[], Awaitable[object]],
    runs: int,
) -> list[Measured]:
    with _captured(session) as captured:
        await read()
    statements = _files_statements(session, captured)
    return [
        await _measure(session, case, label, sql, runs)
        for label, (_, sql) in zip(labels, statements, strict=True)
    ]


async def _lab(session: AsyncSession, actor_email: str) -> Lab:
    organization_id = await session.scalar(
        select(Organization.id).where(Organization.slug == LAB_SLUG)
    )
    user_id = await session.scalar(select(User.id).where(User.email == actor_email))
    if organization_id is None or user_id is None:
        raise SystemExit(f"Seed {LAB_SLUG} first, and pass the email of one of its members")
    live_files = select(File.folder_id).where(
        File.organization_id == organization_id,
        File.is_deleted.is_(False),
        File.folder_id.is_not(None),
    )
    largest_folder_id = await session.scalar(
        live_files.group_by(File.folder_id).order_by(func.count().desc()).limit(1)
    )
    widest_parent_id = await session.scalar(
        select(Folder.parent_id)
        .where(Folder.organization_id == organization_id, Folder.parent_id.is_not(None))
        .group_by(Folder.parent_id)
        .order_by(func.count().desc())
        .limit(1)
    )
    tag_ids_by_use = list(
        (
            await session.scalars(
                select(TagAssignment.tag_id)
                .join(Tag, Tag.id == TagAssignment.tag_id)
                .where(Tag.organization_id == organization_id)
                .group_by(TagAssignment.tag_id)
                .order_by(func.count().desc())
                .limit(3)
            )
        ).all()
    )
    return Lab(organization_id, user_id, largest_folder_id, widest_parent_id, tag_ids_by_use)


def _list_cases(lab: Lab) -> list[tuple[str, FileListQuery, bool]]:
    """(name, listing, also measure a deep page)."""
    every_folder = ParentSelection.ALL
    sorts = [
        (field, order)
        for field in FileSortField
        for order in (SortOrder.DESCENDING, SortOrder.ASCENDING)
    ]
    cases = [
        (
            f"all {field.value} {order.value}",
            FileListQuery(folder_id=every_folder, sort_field=field, sort_order=order),
            True,
        )
        for field, order in sorts
    ]
    cases += [
        (
            f"one folder {field.value} {order.value}",
            FileListQuery(folder_id=lab.largest_folder_id, sort_field=field, sort_order=order),
            field == FileSortField.UPDATED_AT,
        )
        for field, order in sorts
    ]
    cases.append(("root updated_at desc", FileListQuery(folder_id=None), True))
    cases += [
        (f"scope {scope.value}", FileListQuery(folder_id=every_folder, view_scope=scope), False)
        for scope in (FileViewScope.PERSONAL, FileViewScope.SHARED, FileViewScope.ORGANIZATION)
    ]
    cases += [
        (
            f"{len(tags)} tag filter",
            FileListQuery(folder_id=every_folder, filters=FileFilters(tag_ids=tuple(tags))),
            False,
        )
        for tags in (lab.tag_ids_by_use[:1], lab.tag_ids_by_use[:3])
    ]
    criteria = FileFilters(
        mime_categories=("document", "image"),
        size_min_bytes=1_000_000,
        created_after=datetime.now(UTC) - timedelta(days=365),
        access_mode=AccessMode.OPEN_TO_ORG,
    )
    cases.append(("criteria mix", FileListQuery(folder_id=every_folder, filters=criteria), False))
    return cases


async def _measure_all(
    session: AsyncSession, lab: Lab, *, deep_rows: int, runs: int, only: str | None
) -> list[Measured]:
    measured: list[Measured] = []
    for case, listing, deep in _list_cases(lab):
        if only and only not in case:
            continue
        measured += await _list_case(
            session, lab, case, listing, deep_rows=deep_rows if deep else 0, runs=runs
        )

    tree = FolderTreeReader(session)
    folders = FolderOperations(session)
    captured_cases: list[tuple[str, list[str], Callable[[], Awaitable[object]]]] = [
        (
            "tree",
            ["folders", "file totals"],
            lambda: tree.read(lab.user_id, lab.organization_id),
        ),
        (
            "folders at root",
            ["folders"],
            lambda: folders.list_folders(lab.user_id, lab.organization_id),
        ),
        (
            "folders in a folder",
            ["folders"],
            lambda: folders.list_folders(lab.user_id, lab.organization_id, lab.widest_parent_id),
        ),
    ]
    for case, labels, read in captured_cases:
        if only and only not in case:
            continue
        measured += await _captured_case(session, case, labels, read, runs)
    return measured


def _summary_row(item: Measured) -> str:
    access = sorted(set(_ACCESS.findall(item.plan)))
    sort = _SORT.search(item.plan)
    buffers = _BUFFERS.search(item.plan)
    return (
        f"| {item.case} | {item.statement} | {item.median_ms:.2f} | {item.planning_ms:.2f} "
        f"| {'; '.join(access)} | {sort.group(1) if sort else ''} "
        f"| {buffers.group(1) if buffers else ''} |"
    )


async def explain(
    *, actor_email: str, deep_rows: int, runs: int, print_plans: bool, only: str | None
) -> None:
    await init_db(skip_migrations=True, application_name="files-scale-explain")
    try:
        async with open_session() as session:
            lab = await _lab(session, actor_email)
            measured = await _measure_all(session, lab, deep_rows=deep_rows, runs=runs, only=only)
            await session.rollback()
    finally:
        await close_db()

    print(f"Plans in {LAB_SLUG} as {actor_email}, median execution of {runs} runs\n")
    print("| case | statement | ms | planning ms | access paths | sort | top buffers |")
    print("| --- | --- | --- | --- | --- | --- | --- |")
    for item in measured:
        print(_summary_row(item))
    if print_plans:
        for item in measured:
            print(f"\n## {item.case}: {item.statement}\n\n{item.sql}\n\n{item.plan}")
