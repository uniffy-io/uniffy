"""The organization purge plan covers every tenant table and nothing that outlives a tenant."""

import importlib
import pkgutil

import pytest
import sqlalchemy as sa
from sqlmodel import SQLModel

import uniffy.core.models as models_package
from uniffy.domains.organizations.purge import (
    GLOBAL_TABLES,
    UnscopedTableError,
    build_purge_plan,
)

_ORGANIZATIONS = "login_organizations"
_PARAMETER = ":organization_id"
_USERS = "login_users"
_SESSIONS = "login_user_sessions"
_WHERE = " WHERE "
_PARENT_SUBQUERY = '"thing_id" IN (SELECT "id" FROM "things"'


@pytest.fixture(scope="module")
def plan():
    for module in pkgutil.walk_packages(models_package.__path__, f"{models_package.__name__}."):
        importlib.import_module(module.name)
    return build_purge_plan(SQLModel.metadata)


def test_every_table_is_purged_or_declared_global(plan) -> None:
    covered = {step.table for step in plan} | GLOBAL_TABLES

    assert set(SQLModel.metadata.tables) - covered == set()


def test_no_global_table_is_ever_touched(plan) -> None:
    assert {step.table for step in plan} & GLOBAL_TABLES == set()
    assert all(_USERS not in step.statement.split(_WHERE)[0] for step in plan)


def test_every_statement_is_bound_to_one_organization(plan) -> None:
    assert all(_PARAMETER in step.statement for step in plan)
    assert all(_WHERE in step.statement for step in plan)


def test_the_organization_row_goes_last(plan) -> None:
    assert plan[-1].table == _ORGANIZATIONS
    assert plan[-1].statement.startswith("DELETE")


def test_a_table_is_deleted_only_after_everything_that_points_at_it(plan) -> None:
    deleted_at = {
        step.table: position
        for position, step in enumerate(plan)
        if step.statement.startswith("DELETE")
    }
    cleared = {
        (step.table, step.statement.split('"')[3])
        for step in plan
        if step.statement.startswith("UPDATE")
    }
    out_of_order = []
    for name, position in deleted_at.items():
        for foreign_key in SQLModel.metadata.tables[name].foreign_keys:
            parent = foreign_key.target_fullname.rsplit(".", 1)[0]
            if parent == name or parent not in deleted_at:
                continue
            if (name, foreign_key.parent.name) in cleared:
                continue
            if deleted_at[parent] < position:
                out_of_order.append((name, parent))

    assert out_of_order == []


def test_a_session_is_detached_from_the_organization_instead_of_deleted(plan) -> None:
    (step,) = [step for step in plan if step.table == _SESSIONS]

    assert step.statement.startswith("UPDATE")


def test_a_table_tied_to_nothing_fails_the_plan() -> None:
    """A guard that cannot fail is not a guard."""
    metadata = sa.MetaData()
    sa.Table(_ORGANIZATIONS, metadata, sa.Column("id", sa.Uuid(), primary_key=True))
    sa.Table("orphan_things", metadata, sa.Column("id", sa.Uuid(), primary_key=True))

    with pytest.raises(UnscopedTableError):
        build_purge_plan(metadata)


def test_a_child_reaches_its_organization_through_its_parent() -> None:
    metadata = sa.MetaData()
    sa.Table(_ORGANIZATIONS, metadata, sa.Column("id", sa.Uuid(), primary_key=True))
    sa.Table(
        "things",
        metadata,
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("organization_id", sa.Uuid(), sa.ForeignKey(f"{_ORGANIZATIONS}.id")),
    )
    sa.Table(
        "thing_parts",
        metadata,
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("thing_id", sa.Uuid(), sa.ForeignKey("things.id")),
    )

    plan = build_purge_plan(metadata)

    assert [step.table for step in plan] == ["thing_parts", "things", _ORGANIZATIONS]
    assert _PARENT_SUBQUERY in plan[0].statement
