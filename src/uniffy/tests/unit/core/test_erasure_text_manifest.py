"""Every column that can hold text states whether a person's name can end up in it."""

import importlib
import pkgutil

from sqlalchemy import Uuid
from sqlalchemy.dialects import postgresql
from sqlmodel import SQLModel

import uniffy.core.models as models_package
from uniffy.core.users.erasure_text import (
    MACHINE_COLUMNS,
    ORGANIZATION_THROUGH,
    TEXT_COLUMNS,
    TextKind,
    row_key,
    tables_with_mentions,
)

_DIALECT = postgresql.dialect()
_TEXT_TYPES = ("CHAR", "TEXT", "JSON")
_ORGANIZATION = "organization_id"


def _tables() -> dict:
    for module in pkgutil.walk_packages(models_package.__path__, f"{models_package.__name__}."):
        importlib.import_module(module.name)
    return dict(SQLModel.metadata.tables)


def _holds_text(column) -> bool:
    if getattr(column.type, "enums", None) is not None:
        return False
    return any(name in column.type.compile(_DIALECT).upper() for name in _TEXT_TYPES)


def _text_columns() -> set[tuple[str, str]]:
    return {
        (table.name, column.name)
        for table in _tables().values()
        for column in table.columns
        if _holds_text(column)
    }


def _declared() -> list[tuple[str, str]]:
    return [
        *((table, column) for table, columns in TEXT_COLUMNS.items() for column in columns),
        *((table, column) for table, columns in MACHINE_COLUMNS.items() for column in columns),
    ]


def test_every_text_column_says_whether_it_can_hold_a_name() -> None:
    undecided = sorted(_text_columns() - set(_declared()))

    assert undecided == [], (
        "Add these columns to TEXT_COLUMNS in core/users/erasure_text.py, or to MACHINE_COLUMNS "
        f"when no code path can put a person's name into them: {undecided}"
    )


def test_each_column_is_declared_once_and_exists() -> None:
    declared = _declared()

    assert len(declared) == len(set(declared))
    assert sorted(set(declared) - _text_columns()) == []


def test_every_relabelled_table_can_be_read_one_organization_at_a_time() -> None:
    tables = _tables()
    for name in tables_with_mentions():
        table = tables[name]
        assert isinstance(table.columns[row_key(name)].type, Uuid | postgresql.UUID), name
        assert [column.name for column in table.primary_key] == [row_key(name)], name
        if name in ORGANIZATION_THROUGH:
            reference, parent = ORGANIZATION_THROUGH[name]
            targets = {key.target_fullname for key in table.columns[reference].foreign_keys}
            assert targets == {f"{parent}.id"}, name
            assert _ORGANIZATION in tables[parent].columns, name
        else:
            assert _ORGANIZATION in table.columns, name


def test_the_guard_would_catch_an_undeclared_column() -> None:
    """A guard that cannot fail is not a guard."""
    found = _text_columns()

    assert ("projects_projects", "description") in found
    assert ("notifications", "notification_metadata") in found
    assert ("chat_messages", "mentioned_urns") in found
    assert TEXT_COLUMNS["projects_projects"]["description"] is TextKind.MENTIONS
