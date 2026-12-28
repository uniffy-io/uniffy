"""PostgreSQL's 64-bit transaction id, which SQLAlchemy has no type for."""

from typing import Any

from sqlalchemy.types import UserDefinedType


class Xid8(UserDefinedType[int]):
    cache_ok = True

    @property
    def python_type(self) -> type[int]:
        return int

    def get_col_spec(self, **_: Any) -> str:
        return "xid8"
