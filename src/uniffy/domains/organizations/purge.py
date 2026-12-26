"""Erase a soft-deleted organization completely: rows, stored objects and search documents.

The row plan is derived from the models, so a table added later is purged without anyone
remembering to list it, and a guard test fails when a table cannot be tied to an organization.
"""

from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import MetaData, Uuid, bindparam, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import SQLModel

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.avatars import delete_avatar
from uniffy.core.errors import FailedPreconditionError
from uniffy.core.models.agents.agent import Agent
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.login.organization import Organization
from uniffy.core.search import SearchIndexer
from uniffy.core.search.engine import SearchTerm
from uniffy.core.storage import ObjectStorage
from uniffy.domains.billing.lifecycle import billing_stop_pending
from uniffy.infrastructure.database.session import allow_long_statements

logger = logger.bind(component="organizations.purge")

_ORGANIZATIONS = "login_organizations"
_ORGANIZATION_COLUMN = "organization_id"
_ORGANIZATION_PARAM = "organization_id"
_AUDIT_EVENTS = "audit_events"

# Tables that belong to the deployment or to accounts, which outlive any one organization.
GLOBAL_TABLES = frozenset({
    "billing_plan_terms",
    "deployment_encryption_keys",
    "deployment_settings",
    "login_account_deletions",
    "login_password_reset_tokens",
    "login_user_mfa",
    "login_user_recovery_codes",
    "login_users",
    "mail_suppressions",
    "platform_mfa_reset_requests",
    "push_subscriptions",
    "settings_profiles",
})

# Children the schema ties to their parent without a foreign key.
_UNDECLARED_PARENTS = {"files_renditions": ("file_id", "files_files", "id")}

# A row here belongs to an account and only remembers the organization; it is detached, not deleted.
_DETACHED_TABLES = frozenset({"login_user_sessions"})


class UnscopedTableError(RuntimeError):
    """A table is neither tied to an organization nor declared global."""


class PurgeNotReadyError(FailedPreconditionError):
    """Something outside still has to end first; asking again later is all it takes."""


@dataclass(frozen=True, slots=True)
class PurgeStep:
    table: str
    statement: str


def _scope_predicates(metadata: MetaData) -> dict[str, str]:
    """For each tenant table, the WHERE clause that selects one organization's rows."""
    predicates: dict[str, str | None] = {}

    def resolve(table_name: str, trail: tuple[str, ...]) -> str | None:
        if table_name in predicates:
            return predicates[table_name]
        if table_name in GLOBAL_TABLES or table_name in trail:
            return None
        table = metadata.tables[table_name]
        if table_name == _ORGANIZATIONS:
            predicate: str | None = f'"id" = :{_ORGANIZATION_PARAM}'
        elif _ORGANIZATION_COLUMN in table.columns:
            predicate = f'"{_ORGANIZATION_COLUMN}" = :{_ORGANIZATION_PARAM}'
        else:
            links: list[tuple[str, str, str]] = [
                (foreign_key.parent.name, *foreign_key.target_fullname.rsplit(".", 1))
                for foreign_key in table.foreign_keys
            ]
            if table_name in _UNDECLARED_PARENTS:
                links.append(_UNDECLARED_PARENTS[table_name])
            clauses = []
            for column, parent, parent_column in sorted(set(links)):
                parent_predicate = resolve(parent, (*trail, table_name))
                if parent_predicate is not None:
                    clauses.append(
                        f'"{column}" IN (SELECT "{parent_column}" FROM "{parent}" '
                        f"WHERE {parent_predicate})"
                    )
            predicate = " OR ".join(clauses) if clauses else None
        predicates[table_name] = predicate
        return predicate

    for name in metadata.tables:
        resolve(name, ())
    unscoped = sorted(
        name
        for name, predicate in predicates.items()
        if predicate is None and name not in GLOBAL_TABLES
    )
    if unscoped:
        raise UnscopedTableError(
            f"Tie these tables to an organization or declare them global: {unscoped}"
        )
    return {name: predicate for name, predicate in predicates.items() if predicate is not None}


def _ordered_statements(metadata: MetaData, predicates: dict[str, str]) -> list[PurgeStep]:
    """Delete a table only once nothing left points at it.

    Two tables that point at each other cannot be ordered, so the nullable side of such a pair
    is cleared first and the pair then deletes like any other.
    """
    tables = set(predicates)
    references: set[tuple[str, str, str, bool]] = set()
    for name in tables:
        for foreign_key in metadata.tables[name].foreign_keys:
            parent = foreign_key.target_fullname.rsplit(".", 1)[0]
            if parent in tables and parent != name:
                references.add((name, foreign_key.parent.name, parent, foreign_key.parent.nullable))
        if name in _UNDECLARED_PARENTS:
            column, parent, _ = _UNDECLARED_PARENTS[name]
            references.add((name, column, parent, False))

    steps: list[PurgeStep] = []
    remaining = set(tables)
    while remaining:
        referenced = {parent for child, _, parent, _ in references if child in remaining}
        free = sorted(remaining - referenced)
        if free:
            for name in free:
                steps.append(_remove_rows(name, predicates[name]))
            remaining -= set(free)
            references = {ref for ref in references if ref[0] in remaining}
            continue
        breakable = sorted(ref for ref in references if ref[3] and ref[0] in remaining)
        if not breakable:
            raise UnscopedTableError(f"Foreign keys form a cycle among: {sorted(remaining)}")
        child, column, _, _ = breakable[0]
        steps.append(
            PurgeStep(
                table=child,
                statement=f'UPDATE "{child}" SET "{column}" = NULL WHERE {predicates[child]}',
            )
        )
        references = {ref for ref in references if (ref[0], ref[1]) != (child, column)}
    return steps


def _remove_rows(name: str, predicate: str) -> PurgeStep:
    if name in _DETACHED_TABLES:
        return PurgeStep(
            table=name,
            statement=f'UPDATE "{name}" SET "{_ORGANIZATION_COLUMN}" = NULL WHERE {predicate}',
        )
    return PurgeStep(table=name, statement=f'DELETE FROM "{name}" WHERE {predicate}')


def build_purge_plan(metadata: MetaData | None = None) -> list[PurgeStep]:
    metadata = metadata or SQLModel.metadata
    return _ordered_statements(metadata, _scope_predicates(metadata))


async def purge_organization(
    session: AsyncSession,
    organization_id: UUID,
    *,
    storage: ObjectStorage,
    search_indexer: SearchIndexer,
    actor_user_id: UUID | None,
) -> bool:
    """Each table commits on its own, so an interrupted purge resumes by simply running again.

    The marker set here is what makes that safe: from the first removal on, a restore is refused.
    The session comes from ``open_maintenance_session``: one statement empties a whole table, and
    a driver timeout would start the same delete over on every run.
    """
    organization = (
        await session.execute(
            select(Organization)
            .where(Organization.id == organization_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if organization is None:
        await session.commit()
        return False
    if organization.deleted_at is None:
        await session.commit()
        raise FailedPreconditionError("Only a deleted organization can be purged")
    if await billing_stop_pending(session, organization_id):
        await session.commit()
        raise PurgeNotReadyError("The organization's billing has not ended yet")
    if organization.purge_started_at is None:
        organization.purge_started_at = datetime.now(UTC)
        session.add(organization)

    avatar_keys = (
        (
            await session.execute(
                select(Agent.avatar_key).where(
                    Agent.organization_id == organization_id, Agent.avatar_key.is_not(None)
                )
            )
        )
        .scalars()
        .all()
    )
    # Ends the read without expiring rows the caller still holds, which a rollback would do.
    await session.commit()

    await search_indexer.remove_by_filter(SearchTerm(_ORGANIZATION_COLUMN, str(organization_id)))
    removed_objects = await storage.delete_prefix(f"{organization_id}/")
    for avatar_key in avatar_keys:
        await delete_avatar(storage, avatar_key)

    parameters = {_ORGANIZATION_PARAM: organization_id}
    for step in build_purge_plan():
        await allow_long_statements(session)
        if step.table == _AUDIT_EVENTS:
            await session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))
        if step.table == _ORGANIZATIONS and step.statement.startswith("DELETE"):
            await write_audit_event(
                session,
                organization_id=None,
                actor_user_id=actor_user_id,
                action=Action.ORGANIZATION_PURGED,
                resource_type=AuditResourceType.ORGANIZATION,
                resource_id=organization_id,
                details={"stored_objects_removed": removed_objects},
            )
        await session.execute(
            text(step.statement).bindparams(bindparam(_ORGANIZATION_PARAM, type_=Uuid())),
            parameters,
        )
        await session.commit()
    logger.info("organization purged", organization_id=str(organization_id))
    return True
