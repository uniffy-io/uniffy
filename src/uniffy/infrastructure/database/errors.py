"""Keep what people typed out of the text of database errors.

PostgreSQL and its driver quote what they refuse: the conflicting key, the whole failing row, the
value that did not parse. That text ends up in logs, job results and stored failures.
"""

import re

import asyncpg
from sqlalchemy.dialects.postgresql.asyncpg import AsyncAdapt_asyncpg_dbapi
from sqlalchemy.engine import ExceptionContext

# The message itself quotes the value only for data exceptions, and for query languages such as
# tsquery and jsonpath that report a syntax error. Everywhere else it names tables and constraints.
_VALUE_IN_MESSAGE = ("22", "42601")
_AFTER_COLON = re.compile(r":\s.*", re.DOTALL)
_QUOTED = re.compile(r'".*"', re.DOTALL)


def withhold_values(context: ExceptionContext) -> None:
    """The class, the SQLSTATE, the statement and the constraint stay, so the error can be traced."""
    refused = context.original_exception
    if not isinstance(refused, AsyncAdapt_asyncpg_dbapi.Error):
        return
    driver = refused.orig
    if not isinstance(driver, asyncpg.PostgresError | asyncpg.InterfaceError):
        return
    driver.detail = None
    refused.detail = None
    if not (refused.sqlstate or "").startswith(_VALUE_IN_MESSAGE):
        return
    quoting = str(refused)
    message = _QUOTED.sub('"..."', _AFTER_COLON.sub("", quoting))
    refused.args = (message,)
    driver.args = (message,)
    # The error of the Python type that rejected the value quotes it as well.
    driver.__cause__ = None
    driver.__context__ = None
    wrapped = context.sqlalchemy_exception
    if wrapped is not None:
        wrapped.args = (str(wrapped.args[0]).replace(quoting, message),)
