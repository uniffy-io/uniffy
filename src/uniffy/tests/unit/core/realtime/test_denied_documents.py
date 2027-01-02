"""A connection that lost a document gets it back on the same socket once PostgreSQL allows it."""

import asyncio
import contextlib
import itertools
from collections.abc import AsyncGenerator, AsyncIterator, Collection, Iterable
from typing import Any, cast
from uuid import UUID

import pycrdt
import pytest
from fastapi import WebSocket, WebSocketDisconnect

from uniffy.core.realtime import access, hydration, publisher, session
from uniffy.core.realtime.auth import WS_CLOSE_FORBIDDEN
from uniffy.core.realtime.buffer import BufferUnavailable, UpdateBuffer
from uniffy.core.realtime.markdown import markdown_text
from uniffy.core.realtime.multiplex import encode_doc_frame, peek_var_string, write_var_string
from uniffy.core.realtime.publisher import publish_perm_change
from uniffy.core.realtime.reauth import Denial
from uniffy.core.realtime.state import (
    DocKey,
    TokenBucket,
    WSSession,
    YDocSession,
    doc_name_for,
    parse_doc_name,
)
from uniffy.core.realtime.wire import (
    MESSAGE_QUERY_AWARENESS,
    MESSAGE_SEED_CAPABILITY,
    MESSAGE_UPDATE,
    Y_MESSAGE_AUTH,
    YMessageType,
    YSyncMessageType,
    create_auth_denied_message,
    create_awareness_message,
    create_sync_message,
    create_update_message,
    handle_sync_message,
    peek_sync_sub_type,
)
from uniffy.core.realtime.ydoc_manager import YDocManager
from uniffy.core.types import ContentRole, ContentType, generate_id

TIMEOUT = 5.0
NO_VIEW = create_auth_denied_message("no view access", no_view=True)
REVOKED = create_auth_denied_message("access revoked", no_view=True)
READ_ONLY = create_auth_denied_message("read only")


class Postgres:
    """The roles PostgreSQL holds, whatever grants them, and every read of them."""

    def __init__(self) -> None:
        self.roles: dict[tuple[UUID, UUID], ContentRole] = {}
        self.reads: list[UUID] = []

    async def authorize(
        self, _db: Any, user_id: UUID, _organization_id: UUID, content_id: UUID, **_: Any
    ) -> ContentRole | None:
        self.reads.append(content_id)
        return self.roles.get((user_id, content_id))

    async def authorize_many(
        self, db: Any, user_ids: Collection[UUID], organization_id: UUID, content_id: UUID
    ) -> dict[UUID, ContentRole | None]:
        return {
            user_id: await self.authorize(db, user_id, organization_id, content_id)
            for user_id in user_ids
        }


class Socket:
    def __init__(self) -> None:
        self.inbound: asyncio.Queue[bytes | None] = asyncio.Queue()
        self.sent: list[bytes] = []
        self.closes: list[tuple[int, str]] = []

    async def receive_bytes(self) -> bytes:
        frame = await self.inbound.get()
        if frame is None:
            raise WebSocketDisconnect(1000)
        return frame

    async def send_bytes(self, frame: bytes) -> None:
        self.sent.append(frame)

    async def close(self, code: int, reason: str) -> None:
        self.closes.append((code, reason))
        self.inbound.put_nowait(None)


class Client:
    """One person's socket; ``received`` holds what it has not looked at yet."""

    def __init__(self, ws_session: WSSession, socket: Socket, task: asyncio.Task[None]) -> None:
        self.ws_session = ws_session
        self.socket = socket
        self._task = task
        self._seen = 0

    def send(self, key: DocKey, *payloads: bytes) -> None:
        for payload in payloads:
            self.socket.inbound.put_nowait(encode_doc_frame(doc_name_for(key), payload))

    def attach(self, key: DocKey) -> None:
        self.send(key, create_sync_message(pycrdt.Doc()))

    async def received(self, key: DocKey) -> list[bytes]:
        """What arrived for ``key`` since the last call, once the server has read every frame."""
        async with asyncio.timeout(TIMEOUT):
            while not self._task.done() and not self._idle():
                await asyncio.sleep(0)
        fresh = self.socket.sent[self._seen :]
        self._seen = len(self.socket.sent)
        split = [(frame, *peek_var_string(frame)) for frame in fresh]
        return [frame[offset:] for frame, name, offset in split if parse_doc_name(name) == key]

    def _idle(self) -> bool:
        queues = (self.socket.inbound, self.ws_session.outbound)
        return all(queue.empty() and queue._getters for queue in queues)

    async def leave(self) -> None:
        self._task.cancel()
        await asyncio.gather(self._task, return_exceptions=True)


class Server:
    """One backend process with its own resident documents."""

    def __init__(self, organization_id: UUID) -> None:
        self.manager = YDocManager(buffer=UpdateBuffer())
        self.manager.install()
        self.organization_id = organization_id
        self.clients: list[Client] = []
        self._conn_ids = itertools.count(1)

    def document(self, key: DocKey, text: str, policy_key: DocKey | None = None) -> None:
        resident = YDocSession(
            key=key,
            ydoc=pycrdt.Doc(),
            organization_id=self.organization_id,
            policy_key=policy_key,
        )
        markdown_text(resident.ydoc).insert(0, text)
        self.manager._sessions[key] = resident
        self.manager.realtime_router.register_doc_session(key, resident)

    def connect(self, user_id: UUID) -> Client:
        socket = Socket()
        ws_session = WSSession(
            user_id=user_id,
            organization_id=self.organization_id,
            token_version=1,
            conn_id=next(self._conn_ids),
            ws=cast(WebSocket, socket),
        )
        task = asyncio.create_task(
            session.run_multiplexed_session(ws_session.ws, ws_session, self.manager)
        )
        client = Client(ws_session, socket, task)
        self.clients.append(client)
        return client

    async def close(self) -> None:
        for client in self.clients:
            await client.leave()
        timers = [
            timer
            for resident in self.manager._sessions.values()
            for timer in (resident.eviction_task, resident.seed_task)
            if timer is not None
        ]
        for timer in timers:
            timer.cancel()
        await asyncio.gather(*timers, return_exceptions=True)


@contextlib.asynccontextmanager
async def _no_database() -> AsyncGenerator[None]:
    yield None


async def _allowed(_ws_session: WSSession) -> Denial | None:
    return None


async def _unreadable(*_: Any) -> None:
    raise BufferUnavailable("no buffer in this test")


@pytest.fixture
def postgres(monkeypatch: pytest.MonkeyPatch) -> Postgres:
    roles = Postgres()
    for module in (session, access):
        monkeypatch.setattr(module, "get_realtime_adapter", lambda _content_type: roles)
        monkeypatch.setattr(module, "open_session", _no_database)
    monkeypatch.setattr(session, "connection_denial", _allowed)
    monkeypatch.setattr(hydration, "read_latest", _unreadable)
    return roles


@pytest.fixture
async def servers(
    postgres: Postgres, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[list[Server]]:
    organization_id = generate_id()
    processes = [Server(organization_id), Server(organization_id)]

    async def publish(channel: str, payload: dict[str, Any]) -> None:
        for process in processes:
            await process.manager.realtime_router._handle_perm_message(channel, payload)

    monkeypatch.setattr(publisher, "publish_to_channel", publish)
    try:
        yield processes
    finally:
        for process in processes:
            await process.close()


def text_of(frames: Iterable[bytes]) -> str:
    doc = pycrdt.Doc()
    for frame in frames:
        if frame[0] == YMessageType.SYNC:
            handle_sync_message(frame[1:], doc)
    return str(markdown_text(doc))


def typed(text: str) -> bytes:
    doc = pycrdt.Doc()
    markdown_text(doc).insert(0, text)
    return doc.get_update()


def answers_sync(frames: Iterable[bytes]) -> bool:
    return any(peek_sync_sub_type(frame) == YSyncMessageType.SYNC_STEP2 for frame in frames)


@pytest.mark.parametrize(
    ("content_type", "parent_type", "names_the_person"),
    [
        pytest.param(ContentType.NOTE, None, True, id="person"),
        pytest.param(ContentType.NOTE, None, False, id="group-or-general-role"),
        pytest.param(ContentType.TASK, ContentType.PROJECT, True, id="person-on-project"),
        pytest.param(
            ContentType.CALENDAR_EVENT, ContentType.CALENDAR, False, id="calendar-general-role"
        ),
    ],
)
async def test_access_that_comes_back_opens_the_document_on_the_same_socket(
    servers: list[Server],
    postgres: Postgres,
    content_type: ContentType,
    parent_type: ContentType | None,
    names_the_person: bool,
) -> None:
    person = generate_id()
    key = (content_type, generate_id())
    policy = key if parent_type is None else (parent_type, generate_id())
    for server in servers:
        server.document(key, "plan", policy)
    postgres.roles[person, key[1]] = ContentRole.EDITOR
    clients = [server.connect(person) for server in servers]
    for client in clients:
        client.attach(key)
        assert text_of(await client.received(key)) == "plan"

    del postgres.roles[person, key[1]]
    await publish_perm_change(*policy, person if names_the_person else None, None)
    for client in clients:
        assert await client.received(key) == [REVOKED]

    postgres.roles[person, key[1]] = ContentRole.VIEWER
    await publish_perm_change(*policy, person if names_the_person else None, None)
    for client in clients:
        assert await client.received(key) == []
        client.attach(key)
        frames = await client.received(key)
        assert text_of(frames) == "plan"
        # The role is the one that came back, not the one that was lost.
        assert READ_ONLY in frames
        client.send(key, create_update_message(pycrdt.Doc().get_update()))
        assert await client.received(key) == [create_auth_denied_message("edit denied")]
        assert client.socket.closes == []


async def test_a_first_grant_opens_a_document_that_was_refused_before(
    servers: list[Server], postgres: Postgres
) -> None:
    person, key = generate_id(), (ContentType.NOTE, generate_id())
    server = servers[0]
    server.document(key, "plan")
    client = server.connect(person)
    client.attach(key)
    assert await client.received(key) == [NO_VIEW]

    postgres.roles[person, key[1]] = ContentRole.EDITOR
    client.attach(key)
    frames = await client.received(key)

    assert text_of(frames) == "plan"
    assert READ_ONLY not in frames


async def test_a_document_opened_again_on_the_same_socket_still_tells_a_viewer(
    servers: list[Server], postgres: Postgres
) -> None:
    person, key = generate_id(), (ContentType.NOTE, generate_id())
    server = servers[0]
    server.document(key, "plan")
    postgres.roles[person, key[1]] = ContentRole.VIEWER
    client = server.connect(person)
    for _ in range(2):
        client.attach(key)
        frames = await client.received(key)
        sync = next(at for at, frame in enumerate(frames) if frame[0] == YMessageType.SYNC)
        assert frames[:sync].count(READ_ONLY) == 1

    postgres.roles[person, key[1]] = ContentRole.EDITOR
    client.attach(key)
    assert READ_ONLY not in await client.received(key)


async def test_asking_again_without_access_is_answered_with_the_denial(
    servers: list[Server], postgres: Postgres
) -> None:
    person, key = generate_id(), (ContentType.NOTE, generate_id())
    server = servers[0]
    server.document(key, "plan")
    client = server.connect(person)
    for _ in range(3):
        client.attach(key)
        assert await client.received(key) == [NO_VIEW]
    assert server.manager.resident(key).clients == {}


async def test_only_a_new_attach_asks_postgresql_about_a_denied_document(
    servers: list[Server], postgres: Postgres
) -> None:
    person, key = generate_id(), (ContentType.NOTE, generate_id())
    server = servers[0]
    server.document(key, "plan")
    client = server.connect(person)
    client.attach(key)
    await client.received(key)
    postgres.roles[person, key[1]] = ContentRole.EDITOR
    reads = len(postgres.reads)

    update = typed("mine")
    client.send(
        key,
        bytes([MESSAGE_UPDATE]) + write_var_string("") + write_var_string("edit-1") + update,
        create_update_message(update),
        create_awareness_message(b"\x00"),
        bytes([MESSAGE_QUERY_AWARENESS]),
        bytes([MESSAGE_SEED_CAPABILITY, 1]),
        bytes([Y_MESSAGE_AUTH]),
    )

    assert await client.received(key) == []
    assert len(postgres.reads) == reads
    assert str(markdown_text(server.manager.resident(key).ydoc)) == "plan"


async def test_a_flood_of_attaches_without_access_runs_out_of_postgresql_reads(
    servers: list[Server], postgres: Postgres
) -> None:
    person, key = generate_id(), (ContentType.NOTE, generate_id())
    server = servers[0]
    server.document(key, "plan")
    client = server.connect(person)
    client.ws_session.resyncs = TokenBucket(capacity=2, per_second=0.001)
    for _ in range(20):
        client.attach(key)
    async with asyncio.timeout(TIMEOUT):
        while len(client.socket.sent) < 3:
            await asyncio.sleep(0)
    await asyncio.sleep(0.05)

    # Two reads take the budget, and the third refusal waits for the next token.
    assert postgres.reads == [key[1]] * 3
    assert len(client.socket.sent) == 3


async def test_a_lost_membership_closes_the_socket_that_asks_again(
    servers: list[Server], postgres: Postgres, monkeypatch: pytest.MonkeyPatch
) -> None:
    person, key = generate_id(), (ContentType.NOTE, generate_id())
    server = servers[0]
    server.document(key, "plan")
    postgres.roles[person, key[1]] = ContentRole.EDITOR
    client = server.connect(person)
    client.attach(key)
    await client.received(key)
    await server.manager.access.close_user_org_handles(person, server.organization_id)

    async def removed(_ws_session: WSSession) -> Denial:
        return Denial(WS_CLOSE_FORBIDDEN, "not a member", "membership_revoked")

    monkeypatch.setattr(session, "connection_denial", removed)
    reads = len(postgres.reads)
    client.attach(key)
    frames = await client.received(key)

    assert not answers_sync(frames)
    assert client.socket.closes[0] == (WS_CLOSE_FORBIDDEN, "not a member")
    assert len(postgres.reads) == reads
