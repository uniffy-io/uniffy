"""One simulated member: the web client's boot, idle polling, streams and page visits.

Request shapes and cadence follow the web app: an idle tab polls the notification count and
the presence heartbeat every 60 seconds and holds the notification and chat streams; every
other call is a page load or a click, and later calls take their ids from earlier responses.
"""

import asyncio
import random
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from uniffy.scripts.org_scale.client import ConnectClient, Recorder, RpcError
from uniffy.scripts.stress.chat_stress import CHAT_MESSAGES

HEARTBEAT_SECONDS = 60
# The seeded project that holds a third of all tasks.
BIG_PROJECT = "Platform"
TASK_PAGE_SIZE = 1000
NOTE_PAGE_SIZE = 200
RECENT_NOTES = 50
NOTE_SECTIONS = (
    "NOTE_SECTION_PERSONAL",
    "NOTE_SECTION_SHARED",
    "NOTE_SECTION_ORGANIZATION",
)
SEARCH_WORDS = ["release", "billing", "plan", "notes", "review", "deploy", "budget", "team"]
_METRICS = ["TASK_METRIC_OVERDUE", "TASK_METRIC_WORKLOAD", "TASK_METRIC_STATUS_BY_PROJECT"]
_ACTIVITY_DAYS = 14
_EMOJI = ["+1", "eyes", "tada"]


@dataclass
class MemberState:
    channels: list[str] = field(default_factory=list)
    messages: dict[str, list[str]] = field(default_factory=dict)
    projects: list[str] = field(default_factory=list)
    big_project: str | None = None
    tasks: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    tags: list[str] = field(default_factory=list)


class Member:
    def __init__(
        self,
        client: ConnectClient,
        recorder: Recorder,
        *,
        user_id: UUID,
        organization_id: UUID,
        think_seconds: float,
        rng: random.Random,
    ) -> None:
        self._client = client
        self._recorder = recorder
        self._user_id = str(user_id)
        self._org = str(organization_id)
        self._think = think_seconds
        self._rng = rng
        self.state = MemberState()
        self._actions: list[tuple[Callable[[], Awaitable[None]], int]] = [
            (self.open_channel, 30),
            (self.send_message, 12),
            (self.react, 4),
            (self.open_project, 8),
            (self.update_task, 4),
            (self.open_notes, 4),
            (self.open_note, 10),
            (self.open_inbox, 6),
            (self.open_tags, 2),
            (self.open_dashboard, 8),
            (self.search, 8),
        ]

    async def _call(self, method: str, body: dict[str, Any]) -> dict[str, Any]:
        try:
            return await self._client.call(method, {"organizationId": self._org, **body})
        except RpcError:
            return {}

    async def run(self, streams: bool) -> None:
        held: list[asyncio.Task[None]] = []
        if streams:
            body = {"organizationId": self._org}
            held = [
                asyncio.create_task(self._client.hold_stream(method, body))
                for method in (
                    "notifications.v1.NotificationsService/StreamNotifications",
                    "chat.v1.ChatStreamService/StreamUserChatEvents",
                )
            ]
        try:
            await self._timed("boot", self.boot)
            await asyncio.gather(self._heartbeat(), self._browse())
        finally:
            for task in held:
                task.cancel()

    async def _timed(self, name: str, action: Callable[[], Awaitable[None]]) -> None:
        started = time.perf_counter()
        await action()
        self._recorder.record_action(name, time.perf_counter() - started)

    async def boot(self) -> None:
        await self._client.call("settings.v1.SettingsService/GetEffectiveSettings", {})
        await self._client.call("organizations.v1.OrganizationsService/ListMyOrganizations", {})
        listed = await self._call("chat.v1.ChatService/ListChannels", {"pageSize": 200})
        self.state.channels = [channel["id"] for channel in listed.get("channels", [])]
        await asyncio.gather(
            self._call("chat.v1.ChatService/GetUnreadCounts", {}),
            self._call("chat.v1.ChatService/GetThreadsInbox", {"unreadOnly": False, "limit": 50}),
            self._call("chat.v1.ChatService/ListDrafts", {}),
            self._call("notifications.v1.NotificationsService/GetUnreadCount", {}),
            self._presence(),
            self._call("presence.v1.PresenceService/GetBulkPresence", {"userIds": [self._user_id]}),
            self._call("projects.v1.ProjectsService/GetActiveTimer", {}),
            self._call("calls.v1.CallService/GetCallAvailability", {"checkMedia": False}),
        )
        await self.open_dashboard()

    async def _presence(self) -> None:
        await self._call(
            "presence.v1.PresenceService/SetPresence",
            {"status": "PRESENCE_STATUS_ONLINE", "client": "web"},
        )

    async def _heartbeat(self) -> None:
        await asyncio.sleep(self._rng.uniform(0, HEARTBEAT_SECONDS))
        while True:
            await asyncio.gather(
                self._call("notifications.v1.NotificationsService/GetUnreadCount", {}),
                self._presence(),
            )
            await asyncio.sleep(HEARTBEAT_SECONDS)

    async def _browse(self) -> None:
        actions, weights = zip(*self._actions, strict=True)
        while True:
            await asyncio.sleep(self._rng.expovariate(1 / self._think))
            action = self._rng.choices(actions, weights)[0]
            await self._timed(action.__name__, action)

    async def open_channel(self) -> None:
        if not self.state.channels:
            return
        channel = self._rng.choice(self.state.channels)
        page = await self._call(
            "chat.v1.ChatService/GetMessages", {"channelId": channel, "limit": 50, "rootOnly": True}
        )
        ids = [message["id"] for message in page.get("messages", [])]
        self.state.messages[channel] = ids
        if not ids:
            return
        await self._call(
            "files.v1.FilesService/BatchListAttachments",
            {"contentType": "CONTENT_TYPE_CHAT_MESSAGE", "contentIds": ids},
        )
        await self._call(
            "chat.v1.ChatService/MarkChannelRead",
            {"channelId": channel, "lastReadMessageId": max(ids)},
        )

    async def send_message(self) -> None:
        if not self.state.channels:
            return
        await self._call(
            "chat.v1.ChatService/SendMessage",
            {
                "channelId": self._rng.choice(self.state.channels),
                "content": self._rng.choice(CHAT_MESSAGES),
                "clientMessageId": str(uuid4()),
            },
        )

    async def react(self) -> None:
        opened = [(channel, ids) for channel, ids in self.state.messages.items() if ids]
        if not opened:
            return
        channel, ids = self._rng.choice(opened)
        await self._call(
            "chat.v1.ChatService/AddReaction",
            {"channelId": channel, "messageId": self._rng.choice(ids), "emoji": "eyes"},
        )

    async def _load_projects(self) -> None:
        listed = await self._call(
            "projects.v1.ProjectsService/ListProjects", {"pagination": {"page": 1, "pageSize": 200}}
        )
        projects = listed.get("projects", [])
        self.state.projects = [project["id"] for project in projects]
        self.state.big_project = next(
            (project["id"] for project in projects if project.get("name") == BIG_PROJECT), None
        )

    async def open_project(self) -> None:
        if not self.state.projects:
            await self._load_projects()
        if not self.state.projects:
            return
        big = self.state.big_project
        project = big if big and self._rng.random() < 0.2 else self._rng.choice(self.state.projects)
        # The board loads page one, then every other page at once, as fetchAllPages does.
        first = await self._tasks_page(project, 1)
        pages = first.get("pagination", {}).get("totalPages", 1)
        rest = await asyncio.gather(
            *(self._tasks_page(project, page) for page in range(2, pages + 1))
        )
        self.state.tasks = [task["id"] for page in (first, *rest) for task in page.get("tasks", [])]

    async def _tasks_page(self, project: str, page: int) -> dict[str, Any]:
        return await self._call(
            "projects.v1.ProjectsService/ListTasks",
            {"projectId": project, "pagination": {"page": page, "pageSize": TASK_PAGE_SIZE}},
        )

    async def update_task(self) -> None:
        if not self.state.tasks:
            return
        await self._call(
            "projects.v1.ProjectsService/UpdateTask",
            {
                "taskId": self._rng.choice(self.state.tasks),
                "status": self._rng.choice(["status_in_progress", "status_review"]),
            },
        )

    async def open_notes(self) -> None:
        # The sidebar lists the first page of roots per section; a folder loads when expanded.
        listed = await asyncio.gather(
            *(
                self._call(
                    "notes.v1.NotesService/ListNotes",
                    {"section": section, "parentId": "", "limit": NOTE_PAGE_SIZE},
                )
                for section in NOTE_SECTIONS
            )
        )
        self.state.notes = [note["id"] for page in listed for note in page.get("notes", [])]

    async def open_note(self) -> None:
        if not self.state.notes:
            await self.open_notes()
        if self.state.notes:
            await self._call(
                "notes.v1.NotesService/GetNote", {"noteId": self._rng.choice(self.state.notes)}
            )

    async def open_inbox(self) -> None:
        await self._call(
            "notifications.v1.NotificationsService/ListNotifications", {"page": 1, "pageSize": 20}
        )

    async def open_tags(self) -> None:
        listed = await self._call("tags.v1.TagsService/ListTags", {"query": "", "pageSize": 100})
        slugs = [tag["slug"] for tag in listed.get("tags", [])]
        if slugs:
            await self._call(
                "tags.v1.TagsService/ListContentByTag",
                {"tag": self._rng.choice(slugs), "pageSize": 100},
            )

    async def open_dashboard(self) -> None:
        """The web dashboard's task, note and file reads; it loads no task list."""
        mine = {
            "projects": "METRIC_PROJECT_SCOPE_ALL",
            "people": "METRIC_PEOPLE_SCOPE_ME",
            "sprint": "METRIC_SPRINT_SCOPE_ANY",
        }
        everyone = {**mine, "people": "METRIC_PEOPLE_SCOPE_EVERYONE"}
        today = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
        day_starts = [
            (today - timedelta(days=_ACTIVITY_DAYS - 1 - offset)).isoformat().replace("+00:00", "Z")
            for offset in range(_ACTIVITY_DAYS)
        ]
        await asyncio.gather(
            *(
                self._call(
                    "projects.v1.ProjectsService/GetTaskMetrics",
                    {"metric": metric, "scope": mine, "limit": 10},
                )
                for metric in _METRICS
            ),
            self._call(
                "projects.v1.ProjectsService/GetTaskMetrics",
                {"metric": "TASK_METRIC_DUE_GROUPS", "scope": mine, "limit": 8},
            ),
            self._call(
                "projects.v1.ProjectsService/GetTaskMetrics",
                {"metric": "TASK_METRIC_RECENTLY_UPDATED", "scope": everyone, "limit": 20},
            ),
            self._call(
                "projects.v1.ProjectsService/GetTaskMetrics",
                {"metric": "TASK_METRIC_ACTIVITY", "scope": mine},
            ),
            self._call(
                "notes.v1.NotesService/ListNotes",
                {"order": "NOTE_LIST_ORDER_RECENT", "limit": RECENT_NOTES},
            ),
            self._call("notes.v1.NotesService/GetNoteActivity", {"dayStarts": day_starts}),
            self._call("files.v1.FilesService/GetFileActivity", {"dayStarts": day_starts}),
        )

    async def search(self) -> None:
        await self._call(
            "search.v1.SearchService/Search",
            {"query": self._rng.choice(SEARCH_WORDS), "limit": 20},
        )
