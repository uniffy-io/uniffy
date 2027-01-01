"""When a process may serve from the database, and how long `check-schema --wait` asks again."""

from collections.abc import Iterator

import pytest

from uniffy.infrastructure.database import schema
from uniffy.infrastructure.database.schema import SchemaNotReadyError, require_schema, wait_for_schema

State = tuple[frozenset[str], bool]

BEHIND: State = (frozenset({"002"}), True)
CURRENT: State = (frozenset({"003"}), True)


class Database:
    """Answers each check with the next state, and the last one from then on."""

    def __init__(self) -> None:
        self.states: list[State | Exception] = []
        self.checks = 0

    async def read(self) -> State:
        self.checks += 1
        state = self.states.pop(0) if len(self.states) > 1 else self.states[0]
        if isinstance(state, Exception):
            raise state
        return state


@pytest.fixture
def database(monkeypatch: pytest.MonkeyPatch) -> Database:
    answers = Database()
    monkeypatch.setattr(schema, "_read_state", answers.read)
    monkeypatch.setattr(
        schema, "_build_revisions", lambda: (frozenset({"001", "002", "003"}), frozenset({"003"}))
    )
    return answers


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Iterator[list[float]]:
    """Sleeping moves the clock, so a wait of minutes takes no time."""
    now = [0.0]

    async def sleep(seconds: float) -> None:
        now[0] += seconds

    monkeypatch.setattr(schema.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(schema.asyncio, "sleep", sleep)
    yield now


@pytest.fixture
def warnings() -> Iterator[list[str]]:
    lines: list[str] = []
    sink = schema.logger.add(lambda message: lines.append(message.record["message"]), level="WARNING")
    yield lines
    schema.logger.remove(sink)


async def test_the_newest_migration_with_a_key_is_ready(
    database: Database, warnings: list[str]
) -> None:
    database.states = [CURRENT]
    await require_schema()
    assert warnings == []


async def test_a_newer_schema_is_ready_with_a_warning(
    database: Database, warnings: list[str]
) -> None:
    database.states = [(frozenset({"004"}), True)]
    await require_schema()
    assert warnings == ["The database is at migration 004, which is newer than this build"]


@pytest.mark.parametrize(
    ("state", "reason"),
    [
        ((frozenset(), False), "no schema"),
        (BEHIND, "at migration 002 and this build needs 003"),
        ((frozenset({"003"}), False), "no deployment key"),
        ((frozenset({"004"}), False), "no deployment key"),
    ],
    ids=["empty", "behind", "no key", "newer without a key"],
)
async def test_an_unprepared_database_names_the_command(
    database: Database, state: State, reason: str
) -> None:
    database.states = [state]
    with pytest.raises(SchemaNotReadyError, match=reason) as refused:
        await require_schema()
    assert "`python -m uniffy migrate`" in str(refused.value)


async def test_an_unreachable_server_is_not_ready(database: Database) -> None:
    database.states = [ConnectionRefusedError("connect call failed")]
    with pytest.raises(SchemaNotReadyError, match="could not be checked. ConnectionRefusedError"):
        await require_schema()


async def test_waiting_ends_once_the_database_answers_and_is_ready(
    database: Database, clock: list[float]
) -> None:
    database.states = [ConnectionRefusedError("down"), TimeoutError(), BEHIND, CURRENT]
    await wait_for_schema(600)
    assert database.checks == 4
    assert clock[0] < 600


@pytest.mark.parametrize("seconds", [0, 5, 600])
async def test_waiting_gives_up_at_the_deadline(
    database: Database, clock: list[float], seconds: int
) -> None:
    database.states = [BEHIND]
    with pytest.raises(SchemaNotReadyError, match="002"):
        await wait_for_schema(seconds)
    assert clock[0] == seconds
    assert database.checks == 1 if seconds == 0 else database.checks > 1


def test_this_build_ships_one_newest_migration() -> None:
    known, heads = schema._build_revisions()
    assert len(heads) == 1
    assert heads < known
