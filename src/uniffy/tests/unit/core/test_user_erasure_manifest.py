"""Every column that names a person states what erasing an account does to it."""

import importlib
import pkgutil
import re

from sqlmodel import SQLModel

import uniffy.core.models as models_package
from uniffy.core.users.erasure import USER_COLUMNS, Disposition, columns_with

_USERS_TABLE = "login_users"
_USERS_PRIMARY_KEY = f"{_USERS_TABLE}.id"
# Columns that hold a user id without a foreign key are recognised by name.
_USER_ID_NAME = re.compile(
    r"(^|_)(user_id|owner_id|author_id|sender_id|actor_id|organizer_id)$"
    r"|_by$|_by_user_id$|_user_ids$|^assignee_ids$"
)
_ID_TYPES = ("CHAR(32)", "UUID", "JSON", "JSONB")


def _load_every_model() -> None:
    for module in pkgutil.walk_packages(models_package.__path__, f"{models_package.__name__}."):
        importlib.import_module(module.name)


def _columns_naming_a_user() -> set[tuple[str, str]]:
    _load_every_model()
    found: set[tuple[str, str]] = set()
    for table in SQLModel.metadata.tables.values():
        for column in table.columns:
            references_user = any(
                foreign_key.target_fullname == _USERS_PRIMARY_KEY
                for foreign_key in column.foreign_keys
            )
            holds_an_id = str(column.type).upper() in _ID_TYPES
            if references_user or (holds_an_id and _USER_ID_NAME.search(column.name)):
                found.add((table.name, column.name))
    return found


def _declared() -> set[tuple[str, str]]:
    return {(table, column) for table, columns in USER_COLUMNS.items() for column in columns}


def test_every_column_naming_a_user_has_a_disposition() -> None:
    unclassified = sorted(_columns_naming_a_user() - _declared())

    assert unclassified == [], (
        "Add these columns to USER_COLUMNS in core/users/erasure.py and say what "
        f"erasing an account does to them: {unclassified}"
    )


def test_the_manifest_names_only_columns_that_exist() -> None:
    _load_every_model()
    tables = SQLModel.metadata.tables
    stale = sorted(
        (table, column)
        for table, column in _declared()
        if table not in tables or column not in tables[table].columns
    )

    assert stale == []


def test_a_column_the_pass_deletes_by_can_never_be_the_users_own_row() -> None:
    assert all(table != _USERS_TABLE for table, _ in columns_with(Disposition.ERASE))


def test_the_scan_would_catch_an_unclassified_column() -> None:
    """A guard that cannot fail is not a guard."""
    assert ("notes_notes", "owner_id") in _columns_naming_a_user()
    assert ("chat_messages", "sender_id") in _columns_naming_a_user()
    assert ("projects_tasks", "assignee_ids") in _columns_naming_a_user()
