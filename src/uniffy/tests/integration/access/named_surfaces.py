"""One organization in which every column that can name a person names the same one."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS
from uuid import UUID

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import SQLModel

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.models.agents.memory import MemoryScope, MemorySource
from uniffy.core.models.agents.message import AgentMessageRole
from uniffy.core.models.agents.session import AgentSessionKind
from uniffy.core.models.audit.event import AuditEvent, AuditResourceType
from uniffy.core.models.calendar.connection import ConnectionStatus
from uniffy.core.models.calls.call import CallType
from uniffy.core.models.chat.channel import ChannelType
from uniffy.core.models.chat.channel_member import ChannelRole, ChatChannelMember
from uniffy.core.models.chat.message import ChatMessageMetadataKind, SenderType
from uniffy.core.models.files.multipart_upload import UploadStatus
from uniffy.core.models.login.user import User
from uniffy.core.models.notifications.email_delivery import NotificationEmailStatus
from uniffy.core.realtime.storage import stage_seed
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import (
    AccessMode,
    ContentRole,
    ContentType,
    NotificationType,
    SubjectType,
    generate_id,
    slugify,
)
from uniffy.core.users.erasure_text import TextKind
from uniffy.domains.agents.tools.builtin.people import _person_summary, get_person, list_members
from uniffy.domains.agents.tools.registry import to_api_name
from uniffy.tests.integration.access.named_person import NamedPerson, named_row

_WRITTEN = {TextKind.MENTIONS, TextKind.OWNED}
_OWN = {TextKind.PERSONAL}


def person_facts(person: NamedPerson) -> dict:
    """What the people directory tells an agent about the person."""
    return {
        "user_id": str(person.user_id),
        "display_name": person.full_name,
        "job_title": "Head of Rockets",
        "department": "Orbit",
        "org_role": "MEMBER",
        "teams": [],
        "email": person.email,
    }


class NamedSurfaces:
    """Colleagues wrote everything here, except what belongs to the person's own account."""

    def __init__(self, session: AsyncSession, access: NS, person: NamedPerson) -> None:
        self._session = session
        self._person = person
        self._org = access.org_id
        self._owner = access.owner_id
        self._peer = access.peer_id
        self._ended = datetime.now(UTC) - timedelta(days=1)

    async def seed(self) -> None:
        await self._session.execute(
            update(User)
            .where(User.id == self._person.user_id)
            .values(
                full_name=self._person.full_name,
                username=self._person.username,
                email=self._person.email,
                pronouns=self._person.username,
            )
        )
        await self._agents()
        await self._chat()
        await self._content()
        await self._calendar()
        await self._notices()
        await self._account()
        await self._session.commit()

    async def _add(self, table: str, kinds: set[TextKind] = _WRITTEN, **given: object) -> UUID:
        row: SQLModel = named_row(table, self._person, kinds, **given)
        self._session.add(row)
        await self._session.flush()
        return getattr(row, "id", None) or generate_id()

    async def _agents(self) -> None:
        org, peer = self._org, self._peer
        agent = self._agent = await self._add(
            "agents_agents", organization_id=org, owner_id=self._owner
        )
        await self._add(
            "agents_cron_tasks",
            organization_id=org,
            owner_id=self._owner,
            execution_user_id=self._owner,
            agent_id=agent,
            is_enabled=False,
        )
        rule = await self._add("agents_rules", organization_id=org, source="organization")
        await self._add("agents_rule_versions", rule_id=rule)
        skill = await self._add("agents_skills", organization_id=org, source="user")
        version = await self._add("agents_skill_versions", skill_id=skill)
        await self._add("agents_skill_drafts", organization_id=org, owner_id=self._owner, kind="new")
        case = await self._add(
            "agents_skill_evaluation_cases",
            organization_id=org,
            owner_id=self._owner,
            skill_id=skill,
        )
        await self._add(
            "agents_skill_evaluation_runs",
            organization_id=org,
            owner_id=self._owner,
            request_id=generate_id(),
            case_id=case,
            agent_id=agent,
            skill_id=skill,
            skill_version_id=version,
            version_number=1,
            status="passed",
        )
        session = await self._add(
            "agents_sessions",
            organization_id=org,
            agent_id=agent,
            user_id=peer,
            kind=AgentSessionKind.DIRECT,
        )
        await self._add("agents_messages", session_id=session, role=AgentMessageRole.ASSISTANT)
        listed = _person_summary(person_facts(self._person))
        call = {"tool_name": to_api_name(list_members.name), "tool_call_id": "call-list"}
        await self._add(
            "agents_messages",
            set(),
            session_id=session,
            role=AgentMessageRole.ASSISTANT,
            tool_args={"query": self._person.full_name},
            **call,
        )
        await self._add(
            "agents_messages",
            set(),
            session_id=session,
            role=AgentMessageRole.TOOL,
            content=f"Found 1 people (showing 1):\n{listed}",
            tool_result=f"Found 1 people (showing 1):\n{listed}",
            **call,
        )
        await self._add(
            "agents_memories",
            organization_id=org,
            scope=MemoryScope.ORG,
            source=MemorySource.MANUAL,
            created_by_user_id=peer,
            importance=0.5,
            pinned=False,
        )
        await self._add(
            "agents_run_logs", organization_id=org, agent_id=agent, user_id=peer, session_id=session
        )

    async def _chat(self) -> None:
        org, peer, person = self._org, self._peer, self._person
        conversation = await self._add(
            "chat_channels",
            organization_id=org,
            owner_id=peer,
            channel_type=ChannelType.DIRECT,
            name=f"{person.full_name}, Peer Tester",
            slug=f"{slugify(person.full_name)}-peer",
        )
        self._conversation = conversation
        for user_id, role in ((peer, ChannelRole.OWNER), (person.user_id, ChannelRole.MEMBER)):
            self._session.add(
                ChatChannelMember(
                    channel_id=conversation,
                    subject_type=SubjectType.USER,
                    subject_id=user_id,
                    user_id=user_id,
                    role=role,
                )
            )
        await self._session.flush()
        urn = build_content_urn(ContentType.USER, person.user_id)
        message = await self._add(
            "chat_messages",
            {TextKind.OWNED},
            channel_id=conversation,
            sender_id=peer,
            message_metadata={"kind": "none"},
            mentioned_urns=[urn],
        )
        await self._add("chat_message_revisions", message_id=message, edited_by=peer)
        await self._add(
            "chat_messages",
            set(),
            channel_id=conversation,
            sender_id=self._agent,
            sender_type=SenderType.AGENT,
            content=f"Person: {person.mention}\nJob title: Head of Rockets\nEmail: {person.email}",
            message_metadata={
                "kind": ChatMessageMetadataKind.TOOL_RESULT,
                "tool_name": to_api_name(get_person.name),
                "tool_call_id": "call-person",
                "tool_result": f"Person: {person.mention}\nEmail: {person.email}",
                "thinking": [{"content": f"I should ask {person.mention}"}],
            },
            mentioned_urns=[urn],
        )
        await self._add("chat_drafts", channel_id=conversation, user_id=peer, organization_id=org)
        await self._add(
            "agents_channel_bindings",
            channel_id=conversation,
            agent_id=self._agent,
            created_by_user_id=peer,
        )
        await self._add(
            "agents_approval_audit",
            request_id=generate_id(),
            channel_id=conversation,
            message_id=message,
            agent_id=self._agent,
        )
        call = await self._add(
            "calls_calls",
            set(),
            organization_id=org,
            channel_id=conversation,
            call_type=CallType.DIRECT,
            initiator_user_id=peer,
            host_user_id=peer,
            title=f"{person.full_name}, Peer Tester",
            ended_at=self._ended,
            search_pending=False,
        )
        await self._add(
            "calls_participants",
            set(),
            call_id=call,
            organization_id=org,
            user_id=person.user_id,
            device_label=f"{person.full_name}'s phone",
            left_at=self._ended,
        )
        for action in (Action.CHAT_CHANNEL_CREATED, Action.CHAT_CHANNEL_ARCHIVED):
            await write_audit_event(
                self._session,
                organization_id=org,
                actor_user_id=peer,
                action=action,
                resource_type=AuditResourceType.CHAT,
                resource_id=conversation,
                details={"name": f"{person.full_name}, Peer Tester"},
            )

    async def _content(self) -> None:
        org, owner, peer, person = self._org, self._owner, self._peer, self._person
        urn = build_content_urn(ContentType.USER, person.user_id)
        shared = {"access_mode": AccessMode.OPEN_TO_ORG, "baseline_role": ContentRole.VIEWER}
        note = await self._add(
            "notes_notes",
            organization_id=org,
            owner_id=owner,
            outgoing_references=[urn],
            **shared,
        )
        # The realtime checkpoint holds the text a second time, as bytes.
        await stage_seed(self._session, (ContentType.NOTE, note), org)
        await self._add(
            "comments_comments",
            organization_id=org,
            content_type=ContentType.NOTE,
            content_id=note,
            author_id=peer,
        )
        project = await self._add(
            "projects_projects", organization_id=org, owner_id=owner, slug="NP"
        )
        await self._add("projects_sprints", organization_id=org, project_id=project)
        task = await self._add(
            "projects_tasks",
            organization_id=org,
            project_id=project,
            owner_id=owner,
            outgoing_references=[urn],
        )
        await self._add("projects_activities", task_id=task, actor_id=peer)
        await self._add("projects_timers", organization_id=org, task_id=task, user_id=peer)
        await self._add(
            "projects_worklogs",
            organization_id=org,
            task_id=task,
            user_id=peer,
            created_by_user_id=peer,
        )
        await self._add("projects_timesheets", organization_id=org, user_id=peer)
        await self._add("files_files", organization_id=org, owner_id=owner)
        await self._add("tags", organization_id=org)
        await self._add("login_groups", organization_id=org, created_by_user_id=owner)
        await self._add("people_profiles", organization_id=org, user_id=peer)
        await self._add(
            "permissions_content_access_requests",
            organization_id=org,
            requester_id=peer,
            original_content_type=ContentType.NOTE,
            original_content_id=note,
            canonical_content_type=ContentType.NOTE,
            canonical_content_id=note,
        )
        await self._add(
            "platform_support_sessions",
            organization_id=org,
            support_user_id=owner,
            requested_by_user_id=owner,
        )
        room = await self._add("rooms_rooms", organization_id=org, owner_id=owner)
        await self._add("rooms_bookings", organization_id=org, room_id=room, user_id=peer)

    async def _calendar(self) -> None:
        org, owner = self._org, self._owner
        calendar = await self._add("calendar_calendars", organization_id=org, owner_id=owner)
        event = await self._add(
            "calendar_events",
            organization_id=org,
            calendar_id=calendar,
            organizer_id=owner,
            outgoing_references=[build_content_urn(ContentType.USER, self._person.user_id)],
        )
        await self._add("calendar_activities", event_id=event, actor_id=self._peer)
        await self._add("calendar_event_templates", organization_id=org, created_by=owner)
        await self._add(
            "calendar_event_participants",
            organization_id=org,
            event_id=event,
            email=self._person.email,
            display_name=self._person.full_name,
        )

    async def _notices(self) -> None:
        for table, given in (
            ("notifications", {}),
            (
                "notification_email_deliveries",
                {"event_id": generate_id(), "status": NotificationEmailStatus.SENT},
            ),
        ):
            await self._add(
                table,
                organization_id=self._org,
                user_id=self._owner,
                actor_id=self._peer,
                notification_type=NotificationType.CHAT_MENTION,
                **given,
            )

    async def _account(self) -> None:
        org, user_id, person = self._org, self._person.user_id, self._person
        await self._add("people_profiles", _OWN, organization_id=org, user_id=user_id)
        await self._add("settings_profiles", _OWN, user_id=user_id)
        signed_in = await self._add(
            "login_user_sessions", _OWN, user_id=user_id, organization_id=org
        )
        await self._add("push_subscriptions", _OWN, user_id=user_id, session_id=signed_in)
        for table in ("files_saved_filters", "tags_saved_filters", "chat_agent_folders"):
            await self._add(table, _OWN, organization_id=org, user_id=user_id)
        await self._add(
            "files_user_storage_quota_overrides",
            _OWN,
            organization_id=org,
            user_id=user_id,
            created_by=self._owner,
        )
        await self._add(
            "files_multipart_uploads",
            _OWN,
            organization_id=org,
            user_id=user_id,
            status=UploadStatus.COMPLETED,
        )
        connection = await self._add(
            "calendar_connections",
            _OWN,
            organization_id=org,
            owner_id=user_id,
            status=ConnectionStatus.DISCONNECTED,
        )
        await self._add(
            "calendar_connected_calendars", _OWN, organization_id=org, connection_id=connection
        )
        source = await self._add("people_identity_sources", set(), organization_id=org)
        await self._add(
            "people_identity_links",
            _OWN,
            organization_id=org,
            source_id=source,
            subject_type=SubjectType.USER,
            subject_id=user_id,
        )
        await self._add(
            "platform_mfa_reset_requests",
            _OWN,
            requester_user_id=self._owner,
            target_user_id=user_id,
        )
        await self._add(
            "login_invitations",
            organization_id=org,
            email=person.email,
            invited_by_user_id=self._owner,
        )
        self._session.add(
            AuditEvent(
                organization_id=org,
                actor_user_id=user_id,
                action=Action.AUTH_LOGIN_SUCCESS,
                resource_type=AuditResourceType.USER,
                resource_id=user_id,
                details={"email": person.email},
                user_agent=f"{person.full_name}'s browser",
            )
        )
