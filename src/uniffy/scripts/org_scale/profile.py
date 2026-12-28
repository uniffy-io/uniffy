"""Count the SQL statements and database time behind each RPC, served in process one at a time.

Statements are counted with engine cursor events, so the asyncpg driver path that skips
SQLAlchemy (the token revocation read) is not in the count. A statement text repeated within
one request is reported, since repetition that grows with the page size is an N+1.
"""

import asyncio
import statistics
import time
from collections import Counter
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any
from uuid import UUID

import asyncpg
from sqlalchemy import event
from starlette.types import ASGIApp, Message

from uniffy.core.auth.tokens import create_access_token
from uniffy.core.json_codec import dumps_bytes
from uniffy.factory import create_app
from uniffy.infrastructure.database import session as database_session
from uniffy.infrastructure.database.session import get_database_url
from uniffy.scripts.org_scale.people import user_email

_RUNS = 3
_SETTINGS = "settings"
_RESPONSE_START = "http.response.start"
_RESPONSE_BODY = "http.response.body"
DASHBOARD_METRICS = (
    "TASK_METRIC_OVERDUE",
    "TASK_METRIC_BLOCKED",
    "TASK_METRIC_REVIEW_QUEUE",
    "TASK_METRIC_WORKLOAD",
    "TASK_METRIC_STATUS_BY_PROJECT",
    "TASK_METRIC_BUG_TREND",
    "TASK_METRIC_SPRINT_PROGRESS",
    "TASK_METRIC_DUE_GROUPS",
    "TASK_METRIC_RECENTLY_UPDATED",
    "TASK_METRIC_ACTIVITY",
)


@dataclass
class _Tally:
    statements: int = 0
    db_seconds: float = 0.0
    texts: Counter[str] = field(default_factory=Counter)
    started: dict[int, float] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class Case:
    label: str
    method: str
    body: dict[str, Any]


def _listen(tally: _Tally) -> None:
    engine = database_session._engine  # noqa: SLF001 - the profiler observes the live pool
    if engine is None:
        raise SystemExit("The app did not initialize the database")

    def before(conn: Any, cursor: Any, statement: str, *_: Any) -> None:
        tally.started[id(cursor)] = time.perf_counter()
        tally.statements += 1
        tally.texts[" ".join(statement.split())[:140]] += 1

    def after(conn: Any, cursor: Any, *_: Any) -> None:
        started = tally.started.pop(id(cursor), None)
        if started is not None:
            tally.db_seconds += time.perf_counter() - started

    event.listen(engine.sync_engine, "before_cursor_execute", before)
    event.listen(engine.sync_engine, "after_cursor_execute", after)


async def _lifespan(app: ASGIApp) -> tuple[asyncio.Queue[Message], asyncio.Task[None]]:
    inbox: asyncio.Queue[Message] = asyncio.Queue()
    ready = asyncio.Event()

    async def receive() -> Message:
        return await inbox.get()

    async def send(message: Message) -> None:
        if message["type"].startswith("lifespan.startup"):
            ready.set()

    task = asyncio.create_task(app({"type": "lifespan", "asgi": {"version": "3.0"}}, receive, send))
    await inbox.put({"type": "lifespan.startup"})
    await ready.wait()
    return inbox, task


async def _call(app: ASGIApp, token: str, method: str, body: dict[str, Any]) -> tuple[int, bytes]:
    payload = dumps_bytes(body)
    delivered = False
    status = 0
    chunks: list[bytes] = []
    path = f"/api/{method}"

    async def receive() -> Message:
        nonlocal delivered
        if not delivered:
            delivered = True
            return {"type": "http.request", "body": payload, "more_body": False}
        await asyncio.get_running_loop().create_future()
        raise AssertionError("unreachable")

    async def send(message: Message) -> None:
        nonlocal status
        if message["type"] == _RESPONSE_START:
            status = message["status"]
        elif message["type"] == _RESPONSE_BODY:
            chunks.append(message.get("body", b""))

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "root_path": "",
        "query_string": b"",
        "headers": [
            (b"host", b"localhost:8000"),
            (b"content-type", b"application/json"),
            (b"connect-protocol-version", b"1"),
            (b"authorization", f"Bearer {token}".encode()),
            (b"content-length", str(len(payload)).encode()),
        ],
        "client": ("127.0.0.1", 50000),
        "server": ("127.0.0.1", 8000),
        "extensions": {"http.response.trailers": {}},
    }
    await app(scope, receive, send)
    return status, b"".join(chunks)


async def _subject(conn: asyncpg.Connection, slug: str, member: int | None) -> dict[str, Any]:
    org = await conn.fetchval("SELECT id FROM login_organizations WHERE slug = $1", slug)
    if org is None:
        raise SystemExit(f"No organization {slug!r}; seed it first")
    if member is None:
        user = await conn.fetchrow(
            """
            SELECT u.id, u.token_version, u.full_name FROM login_organization_members m
            JOIN login_users u ON u.id = m.user_id
            WHERE m.organization_id = $1 AND m.role = 'OWNER'
            """,
            org,
        )
    else:
        user = await conn.fetchrow(
            "SELECT id, token_version, full_name FROM login_users WHERE email = $1",
            user_email(member),
        )
    session_id = await conn.fetchval(
        "SELECT id FROM login_user_sessions WHERE user_id = $1 AND NOT is_revoked "
        "ORDER BY created_at DESC LIMIT 1",
        user["id"],
    )
    return {"org": org, "user": user, "session_id": session_id}


async def _ids(conn: asyncpg.Connection, org: UUID, user_id: UUID) -> dict[str, Any]:
    async def one(sql: str) -> Any:
        return await conn.fetchval(sql, org, user_id)

    general = await one(
        "SELECT id FROM chat_channels WHERE organization_id = $1 AND is_default "
        "AND $2::uuid IS NOT NULL "
        "ORDER BY created_at LIMIT 1"
    )
    direct = await one(
        "SELECT c.id FROM chat_channels c JOIN chat_channel_members m ON m.channel_id = c.id "
        "WHERE c.organization_id = $1 AND m.user_id = $2 AND c.channel_type = 'DIRECT' LIMIT 1"
    )
    messages = await conn.fetch(
        "SELECT id FROM chat_messages WHERE channel_id = $1 AND root_id IS NULL "
        "ORDER BY created_at DESC LIMIT 50",
        general,
    )
    return {
        "general": str(general),
        "direct": str(direct) if direct else str(general),
        "messages": [str(row["id"]) for row in messages],
        "platform": str(
            await one(
                "SELECT id FROM projects_projects WHERE organization_id = $1 AND name = 'Platform' "
                "AND $2::uuid IS NOT NULL"
            )
        ),
        "small_project": str(
            await one(
                "SELECT id FROM projects_projects WHERE organization_id = $1 "
                "AND slug = 'scale-project-2' "
                "AND $2::uuid IS NOT NULL"
            )
        ),
        "note": str(
            await one(
                "SELECT id FROM notes_notes WHERE organization_id = $1 "
                "AND access_mode = 'OPEN_TO_ORG' "
                "AND $2::uuid IS NOT NULL LIMIT 1"
            )
        ),
        "tag": await one(
            "SELECT slug FROM tags WHERE organization_id = $1 AND $2::uuid IS NOT NULL "
            "ORDER BY slug LIMIT 1"
        ),
        "users": [
            str(row["user_id"])
            for row in await conn.fetch(
                "SELECT user_id FROM login_organization_members WHERE organization_id = $1 LIMIT 50",
                org,
            )
        ],
        "urns": [
            row["urn"]
            for row in await conn.fetch(
                "(SELECT 'urn:uniffy:content:NOTE:' || id AS urn FROM notes_notes "
                " WHERE organization_id = $1 LIMIT 10) UNION ALL "
                "(SELECT 'urn:uniffy:content:USER:' || user_id FROM login_organization_members "
                " WHERE organization_id = $1 LIMIT 10)",
                org,
            )
        ],
    }


def _cases(ids: dict[str, Any]) -> list[Case]:
    chat, notes = "chat.v1.ChatService", "notes.v1.NotesService"
    projects = "projects.v1.ProjectsService"
    scope = {
        "projects": "METRIC_PROJECT_SCOPE_ALL",
        "people": "METRIC_PEOPLE_SCOPE_ME",
        "sprint": "METRIC_SPRINT_SCOPE_ANY",
    }
    return [
        Case(_SETTINGS, "settings.v1.SettingsService/GetEffectiveSettings", {}),
        Case("channels 200", f"{chat}/ListChannels", {"pageSize": 200}),
        Case("chat unread", f"{chat}/GetUnreadCounts", {}),
        Case("threads inbox", f"{chat}/GetThreadsInbox", {"limit": 50}),
        Case(
            "messages general",
            f"{chat}/GetMessages",
            {"channelId": ids["general"], "limit": 50, "rootOnly": True},
        ),
        Case(
            "messages dm",
            f"{chat}/GetMessages",
            {"channelId": ids["direct"], "limit": 50, "rootOnly": True},
        ),
        Case(
            "attachments 50",
            "files.v1.FilesService/BatchListAttachments",
            {"contentType": "CONTENT_TYPE_CHAT_MESSAGE", "contentIds": ids["messages"]},
        ),
        Case(
            "mark read",
            f"{chat}/MarkChannelRead",
            {"channelId": ids["general"], "lastReadMessageId": ids["messages"][0]},
        ),
        Case("inbox count", "notifications.v1.NotificationsService/GetUnreadCount", {}),
        Case(
            "inbox page 20",
            "notifications.v1.NotificationsService/ListNotifications",
            {"page": 1, "pageSize": 20},
        ),
        Case(
            "presence set",
            "presence.v1.PresenceService/SetPresence",
            {"status": "PRESENCE_STATUS_ONLINE", "client": "web"},
        ),
        Case(
            "presence 50", "presence.v1.PresenceService/GetBulkPresence", {"userIds": ids["users"]}
        ),
        Case("active timer", f"{projects}/GetActiveTimer", {}),
        Case("call availability", "calls.v1.CallService/GetCallAvailability", {}),
        Case(
            "projects 200", f"{projects}/ListProjects", {"pagination": {"page": 1, "pageSize": 200}}
        ),
        Case(
            "tasks big 1000",
            f"{projects}/ListTasks",
            {"projectId": ids["platform"], "pagination": {"page": 1, "pageSize": 1000}},
        ),
        Case(
            "tasks big 50",
            f"{projects}/ListTasks",
            {"projectId": ids["platform"], "pagination": {"page": 1, "pageSize": 50}},
        ),
        Case(
            "tasks small 1000",
            f"{projects}/ListTasks",
            {"projectId": ids["small_project"], "pagination": {"page": 1, "pageSize": 1000}},
        ),
        *(
            Case(
                f"metric {metric[12:].lower()}",
                f"{projects}/GetTaskMetrics",
                {"queries": [{"metric": metric, "scope": scope, "limit": 10}]},
            )
            for metric in DASHBOARD_METRICS
        ),
        Case(
            "metrics of one dashboard",
            f"{projects}/GetTaskMetrics",
            {
                "queries": [
                    {"metric": metric, "scope": scope, "limit": 10} for metric in DASHBOARD_METRICS
                ]
            },
        ),
        *(
            Case(
                f"notes {section[13:].lower()} roots",
                f"{notes}/ListNotes",
                {"section": section, "parentId": "", "limit": 200},
            )
            for section in (
                "NOTE_SECTION_PERSONAL",
                "NOTE_SECTION_SHARED",
                "NOTE_SECTION_ORGANIZATION",
            )
        ),
        Case(
            "notes recent 50",
            f"{notes}/ListNotes",
            {"order": "NOTE_LIST_ORDER_RECENT", "limit": 50},
        ),
        Case("note", f"{notes}/GetNote", {"noteId": ids["note"]}),
        Case("tags 100", "tags.v1.TagsService/ListTags", {"query": "", "pageSize": 100}),
        Case(
            "tag content 100",
            "tags.v1.TagsService/ListContentByTag",
            {"tag": ids["tag"], "pageSize": 100},
        ),
        Case("search", "search.v1.SearchService/Search", {"query": "release", "limit": 20}),
        Case("resolve 20", "search.v1.SearchService/ResolveUrns", {"urns": ids["urns"]}),
        Case(
            "send dm", f"{chat}/SendMessage", {"channelId": ids["direct"], "content": "profile run"}
        ),
    ]


async def run_profile(slug: str, member: int | None) -> None:
    conn = await asyncpg.connect(
        get_database_url().replace("postgresql+asyncpg://", "postgresql://", 1)
    )
    try:
        subject = await _subject(conn, slug, member)
        ids = await _ids(conn, subject["org"], subject["user"]["id"])
    finally:
        await conn.close()
    user = subject["user"]
    token = create_access_token(
        user["id"],
        organization_id=subject["org"],
        token_version=user["token_version"],
        session_id=subject["session_id"],
        full_name=user["full_name"],
        expires_delta=timedelta(hours=1),
    )
    app = create_app()
    inbox, lifespan = await _lifespan(app)
    tally = _Tally()
    _listen(tally)
    org = str(subject["org"])
    print(f"{'case':<20} {'status':>6} {'stmts':>6} {'db_ms':>8} {'wall_ms':>8}  repeated")
    try:
        for case in _cases(ids):
            # Settings reads the caller's profile and refuses unknown fields.
            body = case.body if case.label == _SETTINGS else {"organizationId": org, **case.body}
            await _call(app, token, case.method, body)
            walls, counts, db = [], [], []
            for _ in range(_RUNS):
                tally.statements, tally.db_seconds = 0, 0.0
                tally.texts.clear()
                started = time.perf_counter()
                status, payload = await _call(app, token, case.method, body)
                walls.append(time.perf_counter() - started)
                counts.append(tally.statements)
                db.append(tally.db_seconds)
            repeated = [f"{n}x {text[:70]}" for text, n in tally.texts.most_common(2) if n >= 3]  # noqa: PLR2004
            detail = "; ".join(repeated) or (
                "" if status == 200 else payload[:120].decode(errors="replace")
            )  # noqa: PLR2004
            print(
                f"{case.label:<20} {status:>6} {statistics.median(counts):>6} "
                f"{statistics.median(db) * 1000:>8.1f} "
                f"{statistics.median(walls) * 1000:>8.1f}  {detail}"
            )
    finally:
        await inbox.put({"type": "lifespan.shutdown"})
        await asyncio.wait_for(lifespan, timeout=30)
