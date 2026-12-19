"""The manifest-driven pass over every column that names the erased person."""

from uuid import UUID

from sqlalchemy import Uuid, bindparam, text
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.users.erasure import Disposition, columns_with
from uniffy.infrastructure.database.session import allow_long_statements

_USER_ID = "user_id"


def _user_param():
    return bindparam(_USER_ID, type_=Uuid())


async def stage_personal_row_erasure(session: AsyncSession, user_id: UUID) -> dict[str, int]:
    """Table and column names come from the code-owned manifest, never from input."""
    # Some of these columns have no index of their own, so a large table is read whole.
    await allow_long_statements(session)
    affected: dict[str, int] = {}
    for table, column in columns_with(Disposition.ERASE):
        result = await session.execute(
            text(f'DELETE FROM "{table}" WHERE "{column}" = :{_USER_ID}').bindparams(_user_param()),
            {_USER_ID: user_id},
        )
        affected[f"{table}.{column}"] = int(result.rowcount or 0)
    for table, column in columns_with(Disposition.NULLIFY):
        result = await session.execute(
            text(
                f'UPDATE "{table}" SET "{column}" = NULL WHERE "{column}" = :{_USER_ID}'
            ).bindparams(_user_param()),
            {_USER_ID: user_id},
        )
        affected[f"{table}.{column}"] = int(result.rowcount or 0)
    for table, column in columns_with(Disposition.STRIP):
        result = await session.execute(
            text(
                f'UPDATE "{table}" SET "{column}" = "{column}" - :member '
                f'WHERE "{column}" @> to_jsonb(CAST(:member AS text))'
            ),
            {"member": str(user_id)},
        )
        affected[f"{table}.{column}"] = int(result.rowcount or 0)
    return affected
