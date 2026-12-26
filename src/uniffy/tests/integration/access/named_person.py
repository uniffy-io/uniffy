"""Write one person's name into every column that can hold it, and find where it is left.

Which columns those are comes from the text manifest, so a column added there is written to
here without anyone listing it, and one on a new table fails until this module can build a row.
"""

from __future__ import annotations

import importlib
import pkgutil
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Any, get_args, get_origin
from uuid import UUID

from sqlalchemy import Date, DateTime, Integer, Numeric, String, Uuid, bindparam, inspect, text
from sqlalchemy import Enum as SAEnum
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import AutoString, SQLModel

import uniffy.core.models as models_package
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType, generate_id, slugify
from uniffy.core.users.erasure_text import TEXT_COLUMNS, TextKind
from uniffy.domains.organizations.purge import _scope_predicates

# No row of the product, only of the migration tool.
_FOREIGN_TABLES = frozenset({"alembic_version"})
_DIRECT_PREDICATE = '"organization_id" = :organization_id'


@dataclass(frozen=True, slots=True)
class NamedPerson:
    user_id: UUID
    full_name: str
    username: str
    email: str

    @classmethod
    def unmistakable(cls, user_id: UUID) -> NamedPerson:
        mark = generate_id().hex[-10:]
        return cls(
            user_id=user_id,
            full_name=f"Quillon Zephyrine {mark}",
            username=f"qzephyrine-{mark}",
            email=f"quillon.{mark}@zephyrine.test",
        )

    @property
    def mention(self) -> str:
        return f"[[[{self.full_name}|{build_content_urn(ContentType.USER, self.user_id)}]]]"

    @property
    def traces(self) -> list[str]:
        """Every spelling that gives the person away, in lower case."""
        spellings = (self.full_name, self.username, self.email, slugify(self.full_name))
        return sorted({spelling.lower() for spelling in spellings})


def models_by_table() -> dict[str, type[SQLModel]]:
    for module in pkgutil.walk_packages(models_package.__path__, f"{models_package.__name__}."):
        importlib.import_module(module.name)
    return {
        mapper.local_table.name: mapper.class_
        for mapper in SQLModel._sa_registry.mappers
        if mapper.local_table is not None
    }


def named_row(table: str, person: NamedPerson, kinds: set[TextKind], **given: Any) -> SQLModel:
    """A row of ``table`` whose columns of ``kinds`` all name the person.

    ``given`` carries what the schema cannot tell: references, and values a check constrains.
    """
    model = models_by_table()[table]
    values = dict(given)
    for attribute in inspect(model).column_attrs:
        name, column = attribute.key, attribute.columns[0]
        if name in values:
            continue
        kind = TEXT_COLUMNS.get(table, {}).get(column.name)
        annotation = model.model_fields[name].annotation
        if kind in kinds:
            values[name] = _naming(person, annotation, kind)
        elif model.model_fields[name].is_required():
            values[name] = _plausible(f"{table}.{column.name}", column.type)
    return model(**values)


def _naming(person: NamedPerson, annotation: Any, kind: TextKind) -> Any:
    words = person.full_name if kind is TextKind.PERSONAL else f"ask {person.mention} about it"
    outer = {get_origin(item) or item for item in (get_args(annotation) or (annotation,))}
    if dict in outer or get_origin(annotation) is dict:
        return {"nested": [{"text": words}]}
    if list in outer or get_origin(annotation) is list:
        return [{"text": words}]
    return words


def _plausible(column: str, column_type: Any) -> Any:
    if isinstance(column_type, SAEnum):
        values = column_type.enum_class or column_type.enums
        return next(iter(values))
    if isinstance(column_type, (String, AutoString)):
        return generate_id().hex[: min(column_type.length or 32, 32)]
    if isinstance(column_type, DateTime):
        return datetime.now(UTC)
    if isinstance(column_type, Date):
        return date(2026, 1, 5)
    if isinstance(column_type, (Integer, Numeric)):
        return 1
    if isinstance(column_type, Uuid):
        raise LookupError(f"Say what {column} refers to")
    return {}


_CATALOG = text(
    """
    SELECT relation.relname, attribute.attname, type.typname = 'bytea'
    FROM pg_attribute AS attribute
    JOIN pg_class AS relation ON relation.oid = attribute.attrelid
    JOIN pg_type AS type ON type.oid = attribute.atttypid
    LEFT JOIN pg_type AS element ON element.oid = type.typelem AND type.typcategory = 'A'
    WHERE relation.relnamespace = 'public'::regnamespace
      AND relation.relkind IN ('r', 'p')
      AND NOT relation.relispartition
      AND attribute.attnum > 0
      AND NOT attribute.attisdropped
      AND coalesce(element.typname, type.typname)
          IN ('text', 'varchar', 'bpchar', 'json', 'jsonb', 'bytea')
    """
)


async def columns_naming(
    session: AsyncSession, person: NamedPerson, organization_ids: list[UUID]
) -> set[tuple[str, str]]:
    """Read from the database's own catalog, so a column no model declares counts too. Tenant
    tables are read for these organizations only, everything else is read whole.
    """
    tables: dict[str, dict[str, bool]] = {}
    for table, column, is_binary in (await session.execute(_CATALOG)).all():
        if table not in _FOREIGN_TABLES:
            tables.setdefault(table, {})[column] = is_binary
    models_by_table()
    predicates = _scope_predicates(SQLModel.metadata)
    found: set[tuple[str, str]] = set()
    for table, columns in tables.items():
        predicate = predicates.get(table, "true")
        if predicate == _DIRECT_PREDICATE:
            predicate = f"({predicate} OR organization_id IS NULL)"
        named = ", ".join(
            f"coalesce(bool_or(lower({_as_text(column, is_binary)}) LIKE ANY(:traces)), false)"
            for column, is_binary in columns.items()
        )
        statement = text(f'SELECT {named} FROM "{table}" WHERE {predicate}').bindparams(
            bindparam("traces", type_=ARRAY(String()))
        )
        values: dict[str, Any] = {"traces": [f"%{trace}%" for trace in person.traces]}
        scoped = table in predicates
        if scoped:
            statement = statement.bindparams(bindparam("organization_id", type_=Uuid()))
        for organization_id in organization_ids if scoped else [None]:
            row = (
                await session.execute(
                    statement, values | ({"organization_id": organization_id} if scoped else {})
                )
            ).one()
            found |= {(table, column) for column, holds in zip(columns, row, strict=True) if holds}
    await session.commit()
    return found


def _as_text(column: str, is_binary: bool) -> str:
    return f"encode(\"{column}\", 'escape')" if is_binary else f'"{column}"::text'
