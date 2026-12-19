"""What account erasure does to the person's agents, automations, conversations and skill work."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select, update

from uniffy.core.audit.actions import Action
from uniffy.core.avatars import AVATAR_SIZES
from uniffy.core.errors import PermissionDeniedError
from uniffy.core.models.agents.agent import Agent
from uniffy.core.models.agents.cron_task import AgentCronTask
from uniffy.core.models.agents.memory import AgentMemory, MemoryScope, MemorySource
from uniffy.core.models.agents.memory_bridge import AgentMemoryBridgeOptIn
from uniffy.core.models.agents.message import AgentMessage, AgentMessageRole
from uniffy.core.models.agents.run_log import AgentRunLog, AgentRunStatus
from uniffy.core.models.agents.session import AgentSession, AgentSessionKind
from uniffy.core.models.agents.skill_draft import (
    AgentSkillDraft,
    AgentSkillDraftKind,
    AgentSkillDraftStatus,
)
from uniffy.core.models.agents.skill_evaluation_case import AgentSkillEvaluationCase
from uniffy.core.models.agents.skill_evaluation_run import (
    AgentSkillEvaluationRun,
    SkillEvaluationError,
    SkillEvaluationStatus,
)
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.bookmarks.bookmark import Bookmark
from uniffy.core.models.chat.channel import ChannelType, ChatChannel
from uniffy.core.models.chat.message import ChatMessage, ChatMessageMetadataKind, SenderType
from uniffy.core.models.login.user import User
from uniffy.core.models.permissions.content_access_request import ContentAccessRequest
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.permissions.domain_admin import DomainAdmin
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import (
    AccessMode,
    ContentRole,
    ContentType,
    DomainType,
    SubjectType,
    generate_id,
)
from uniffy.core.users.erasure import ErasureScope, ErasureServices
from uniffy.domains.agents.agents.operations import AgentOperations
from uniffy.domains.agents.cache import fetch_memory_index
from uniffy.domains.agents.cron.operations import CronTaskOperations
from uniffy.domains.agents.erasure import erase_agents_content
from uniffy.domains.agents.memories.bridge import is_personal_bridge_enabled
from uniffy.domains.agents.memories.scope import MemoryScopeRef
from uniffy.domains.permissions.succession import SUCCESSION_NOTE
from uniffy.tests.integration.access.recording_search import (
    RecordingSearchEngine,
    recording_indexer,
)
from uniffy.tests.integration.access.recording_storage import RecordingStorage

pytestmark = pytest.mark.asyncio(loop_scope="session")

_FAILURE_TEXT = "provider rejected: the quarterly numbers are confidential"


def _agent(access, owner_id: UUID, name: str, **fields) -> Agent:
    return Agent(organization_id=access.org_id, owner_id=owner_id, name=name, **fields)


def _cron_task(agent: Agent, owner_id: UUID, name: str, **fields) -> AgentCronTask:
    values = {
        "execution_user_id": owner_id,
        "access_mode": AccessMode.OWNER_ONLY,
        "next_run_at": datetime.now(UTC) + timedelta(hours=1),
        **fields,
    }
    return AgentCronTask(
        organization_id=agent.organization_id,
        owner_id=owner_id,
        agent_id=agent.id,
        name=name,
        prompt="Summarise my inbox",
        cron_expression="0 9 * * *",
        **values,
    )


def _grant(
    access, content_type: ContentType, content_id: UUID, subject_id: UUID, role: ContentRole
) -> ContentMember:
    return ContentMember(
        organization_id=access.org_id,
        content_type=content_type,
        content_id=content_id,
        subject_type=SubjectType.USER,
        subject_id=subject_id,
        role=role,
        added_by_user_id=access.member_id,
    )


def _draft(access, owner_id: UUID, status: AgentSkillDraftStatus, **fields) -> AgentSkillDraft:
    return AgentSkillDraft(
        organization_id=access.org_id,
        owner_id=owner_id,
        kind=AgentSkillDraftKind.CREATE,
        status=status,
        name=f"draft-{status.value}",
        **fields,
    )


def _evaluation_run(access, owner_id: UUID, agent_id: UUID, **fields) -> AgentSkillEvaluationRun:
    return AgentSkillEvaluationRun(
        organization_id=access.org_id,
        owner_id=owner_id,
        request_id=generate_id(),
        request_digest="0" * 64,
        case_id=generate_id(),
        agent_id=agent_id,
        target_digest="0" * 64,
        snapshot={},
        deadline_at=datetime.now(UTC) + timedelta(hours=1),
        **fields,
    )


def _run_log(access, agent_id: UUID, user_id: UUID) -> AgentRunLog:
    return AgentRunLog(
        organization_id=access.org_id,
        agent_id=agent_id,
        user_id=user_id,
        model="test-model",
        status=AgentRunStatus.ERROR,
        error=_FAILURE_TEXT,
        cost=Decimal("0.125000"),
        cost_currency="USD",
        input_tokens=40,
    )


async def _discard_agent_rows(session, org_id: UUID) -> None:
    sessions = select(AgentSession.id).where(AgentSession.organization_id == org_id)
    await session.execute(delete(AgentMessage).where(AgentMessage.session_id.in_(sessions)))
    for model in (
        AgentMemory,
        AgentCronTask,
        AgentSession,
        AgentRunLog,
        AgentSkillEvaluationRun,
        AgentSkillEvaluationCase,
        AgentSkillDraft,
        AgentMemoryBridgeOptIn,
        Agent,
    ):
        await session.execute(delete(model).where(model.organization_id == org_id))


@pytest_asyncio.fixture(loop_scope="session")
async def world(session, access) -> AsyncIterator[NS]:
    """The member's agents in every sharing state, with automations, conversations and skill work."""
    engine = RecordingSearchEngine()
    storage = RecordingStorage()
    member, peer, owner = access.member_id, access.peer_id, access.owner_id

    shared = _agent(access, member, "Shared", access_mode=AccessMode.EXPLICIT_MEMBERS)
    private = _agent(
        access,
        member,
        "Private",
        access_mode=AccessMode.OWNER_ONLY,
        avatar_key=f"agent-avatars/{generate_id()}/abc",
    )
    org_wide = _agent(
        access,
        member,
        "Org wide",
        access_mode=AccessMode.OPEN_TO_ORG,
        baseline_role=ContentRole.VIEWER,
    )
    owner_blocked = _agent(access, member, "Owner blocked", access_mode=AccessMode.OWNER_ONLY)
    retired = _agent(
        access,
        member,
        "Retired",
        access_mode=AccessMode.OWNER_ONLY,
        is_deleted=True,
        deleted_at=datetime.now(UTC),
    )
    peers = _agent(
        access,
        peer,
        "Peer owned",
        access_mode=AccessMode.OPEN_TO_ORG,
        baseline_role=ContentRole.VIEWER,
    )
    session.add_all([shared, private, org_wide, owner_blocked, retired, peers])
    await session.flush()

    member_session = AgentSession(
        organization_id=access.org_id,
        agent_id=shared.id,
        user_id=member,
        kind=AgentSessionKind.DIRECT,
    )
    peer_session = AgentSession(
        organization_id=access.org_id,
        agent_id=shared.id,
        user_id=peer,
        kind=AgentSessionKind.DIRECT,
    )
    session.add_all([member_session, peer_session])
    await session.flush()

    shared_task = _cron_task(shared, member, "On the shared agent", session_id=member_session.id)
    peer_agent_task = _cron_task(peers, member, "On the peer's agent")
    private_task = _cron_task(private, member, "On the private agent")
    trashed_task = _cron_task(
        shared, member, "Trashed", is_deleted=True, is_enabled=False, next_run_at=None
    )
    borrowed_identity = _cron_task(peers, peer, "Runs as the member", execution_user_id=member)

    skill_id, skill_version_id = generate_id(), generate_id()
    drafts = NS(
        generating=_draft(access, member, AgentSkillDraftStatus.GENERATING),
        failed=_draft(access, member, AgentSkillDraftStatus.GENERATION_FAILED),
        discarded=_draft(
            access,
            member,
            AgentSkillDraftStatus.DISCARDED,
            is_deleted=True,
            deleted_at=datetime.now(UTC),
        ),
        pending=_draft(access, member, AgentSkillDraftStatus.PENDING),
        saved=_draft(access, member, AgentSkillDraftStatus.SAVED),
        peers=_draft(access, peer, AgentSkillDraftStatus.GENERATING),
    )
    session.add_all([
        shared_task,
        peer_agent_task,
        private_task,
        trashed_task,
        borrowed_identity,
        *vars(drafts).values(),
    ])
    await session.flush()

    cases = NS(
        of_skill=AgentSkillEvaluationCase(
            organization_id=access.org_id, owner_id=member, skill_id=skill_id, fields={}
        ),
        of_discarded_draft=AgentSkillEvaluationCase(
            organization_id=access.org_id,
            owner_id=peer,
            draft_id=drafts.discarded.id,
            fields={},
        ),
    )
    runs = NS(
        of_skill=_evaluation_run(
            access,
            member,
            shared.id,
            skill_id=skill_id,
            skill_version_id=skill_version_id,
            version_number=1,
            status=SkillEvaluationStatus.PASSED,
        ),
        queued=_evaluation_run(
            access,
            member,
            shared.id,
            skill_id=skill_id,
            skill_version_id=skill_version_id,
            version_number=1,
            status=SkillEvaluationStatus.QUEUED,
        ),
        of_discarded_draft=_evaluation_run(
            access,
            member,
            shared.id,
            draft_id=drafts.discarded.id,
            status=SkillEvaluationStatus.FAILED,
        ),
    )
    member_log = _run_log(access, shared.id, member)
    peer_log = _run_log(access, shared.id, peer)
    session.add_all([
        *vars(cases).values(),
        *vars(runs).values(),
        member_log,
        peer_log,
        AgentMessage(session_id=member_session.id, role=AgentMessageRole.USER, content="Hello"),
        AgentMessage(session_id=member_session.id, role=AgentMessageRole.ASSISTANT, content="Hi"),
        AgentMessage(session_id=peer_session.id, role=AgentMessageRole.USER, content="Peer's"),
        AgentMemory(
            organization_id=access.org_id,
            scope=MemoryScope.SESSION,
            session_id=member_session.id,
            created_by_user_id=member,
            key="session-fact",
            description="A fact",
            content="Remembered in the session",
            source=MemorySource.MANUAL,
            importance=0.5,
            pinned=False,
        ),
        _grant(access, ContentType.AGENT, shared.id, peer, ContentRole.VIEWER),
        _grant(access, ContentType.AGENT, owner_blocked.id, owner, ContentRole.BLOCKED),
    ])
    # An erased account is inactive long before its content is settled.
    await session.execute(update(User).where(User.id == member).values(is_active=False))
    await session.commit()

    indexer = recording_indexer(engine)
    agent_ops = AgentOperations(session, indexer)
    for agent in (shared, private, org_wide, owner_blocked, peers):
        await agent_ops._index_for_search(agent)
    cron_ops = CronTaskOperations(session, indexer)
    for task in (shared_task, peer_agent_task, private_task, borrowed_identity):
        await cron_ops._index_for_search(task)
    await session.commit()

    try:
        yield NS(
            engine=engine,
            storage=storage,
            avatar_key=private.avatar_key,
            shared=shared.id,
            private=private.id,
            org_wide=org_wide.id,
            owner_blocked=owner_blocked.id,
            retired=retired.id,
            peers=peers.id,
            member_session=member_session.id,
            peer_session=peer_session.id,
            shared_task=shared_task.id,
            peer_agent_task=peer_agent_task.id,
            private_task=private_task.id,
            trashed_task=trashed_task.id,
            borrowed_identity=borrowed_identity.id,
            drafts=NS(**{name: draft.id for name, draft in vars(drafts).items()}),
            cases=NS(**{name: case.id for name, case in vars(cases).items()}),
            runs=NS(**{name: run.id for name, run in vars(runs).items()}),
            member_log=member_log.id,
            peer_log=peer_log.id,
        )
    finally:
        await session.rollback()
        await _discard_agent_rows(session, access.org_id)
        await session.commit()


async def _erase(session, access, world, *, organization_continues: bool = True) -> None:
    await erase_agents_content(
        session,
        ErasureScope(
            user_id=access.member_id,
            organization_id=access.org_id,
            organization_continues=organization_continues,
            delete_authored_content=False,
        ),
        ErasureServices(search_indexer=recording_indexer(world.engine), storage=world.storage),
    )


async def _row(session, model, row_id: UUID):
    return (
        await session.execute(
            select(model).where(model.id == row_id).execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


async def _count(session, model, *conditions) -> int:
    return (
        await session.execute(select(func.count()).select_from(model).where(*conditions))
    ).scalar_one()


def _references(access, content_type: ContentType, content_id: UUID) -> list:
    """The peer's bookmark on the content and their request for access to it."""
    urn = build_content_urn(content_type, content_id)
    return [
        Bookmark(
            user_id=access.peer_id,
            organization_id=access.org_id,
            urn=urn,
            content_type=content_type,
        ),
        ContentAccessRequest(
            organization_id=access.org_id,
            requester_id=access.peer_id,
            requested_urn=urn,
            original_content_type=content_type,
            original_content_id=content_id,
            canonical_content_type=content_type,
            canonical_content_id=content_id,
        ),
    ]


async def _reference_urns(session, access) -> tuple[list[str], list[str]]:
    bookmarks = await session.scalars(
        select(Bookmark.urn).where(Bookmark.organization_id == access.org_id).order_by(Bookmark.urn)
    )
    requests = await session.scalars(
        select(ContentAccessRequest.requested_urn)
        .where(ContentAccessRequest.organization_id == access.org_id)
        .order_by(ContentAccessRequest.requested_urn)
    )
    return bookmarks.all(), requests.all()


async def _transfers(session, access, content_id: UUID) -> list[dict]:
    events = (
        await session.execute(
            select(AuditEvent).where(
                AuditEvent.organization_id == access.org_id,
                AuditEvent.resource_id == content_id,
                AuditEvent.action == Action.PERMISSIONS_OWNERSHIP_TRANSFERRED,
            )
        )
    ).scalars()
    return [event.details for event in events]


class TestAgents:
    async def test_a_shared_agent_passes_to_the_member_who_already_had_access(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        agent = await _row(session, Agent, world.shared)
        assert agent.owner_id == access.peer_id
        assert agent.is_deleted is False

    async def test_an_organization_wide_agent_passes_to_the_organization_owner(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        assert (await _row(session, Agent, world.org_wide)).owner_id == access.owner_id

    async def test_an_agent_nobody_was_granted_passes_to_a_builder_and_is_audited(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        agent = await _row(session, Agent, world.private)
        assert agent.owner_id == access.owner_id
        assert agent.is_deleted is False
        assert world.engine.indexed(ContentType.AGENT, world.private) is not None
        assert await _transfers(session, access, world.private) == [
            {
                "subject_type": SubjectType.USER.value,
                "subject_id": str(access.owner_id),
                "previous_owner_id": str(access.member_id),
                "new_owner_id": str(access.owner_id),
                "note": SUCCESSION_NOTE,
            }
        ]

    async def test_a_builder_the_agent_blocks_is_passed_over(self, session, access, world) -> None:
        await _erase(session, access, world)

        assert (await _row(session, Agent, world.owner_blocked)).owner_id == access.admin_id

    async def test_an_agents_domain_admin_is_a_builder_of_last_resort(
        self, session, access, world
    ) -> None:
        session.add_all([
            DomainAdmin(
                user_id=access.peer_id,
                organization_id=access.org_id,
                domain=DomainType.AGENTS,
                granted_by=access.owner_id,
            ),
            _grant(
                access, ContentType.AGENT, world.owner_blocked, access.admin_id, ContentRole.BLOCKED
            ),
        ])
        await session.commit()

        await _erase(session, access, world)

        assert (await _row(session, Agent, world.owner_blocked)).owner_id == access.peer_id

    async def test_a_retired_agent_changes_hands_and_stays_retired(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        agent = await _row(session, Agent, world.retired)
        assert agent.owner_id == access.owner_id
        assert agent.is_deleted is True
        assert world.engine.indexed(ContentType.AGENT, world.retired) is None

    async def test_other_peoples_agents_are_untouched(self, session, access, world) -> None:
        await _erase(session, access, world)

        assert (await _row(session, Agent, world.peers)).owner_id == access.peer_id


class TestCronTasks:
    async def test_a_task_follows_its_agent_and_arrives_disabled(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        task = await _row(session, AgentCronTask, world.shared_task)
        assert (task.owner_id, task.execution_user_id) == (access.peer_id, access.peer_id)
        assert task.is_enabled is False
        # The person's cron conversation is gone, so the successor starts a fresh one.
        assert task.session_id is None

    async def test_a_task_on_a_builder_owned_agent_goes_to_that_builder(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        task = await _row(session, AgentCronTask, world.private_task)
        assert (task.owner_id, task.execution_user_id) == (access.owner_id, access.owner_id)
        assert task.is_enabled is False

    async def test_a_task_on_someone_elses_agent_goes_to_the_agents_owner(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        task = await _row(session, AgentCronTask, world.peer_agent_task)
        assert (task.owner_id, task.execution_user_id) == (access.peer_id, access.peer_id)
        assert task.is_enabled is False

    async def test_a_task_that_only_ran_as_the_person_stops_running_as_them(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        task = await _row(session, AgentCronTask, world.borrowed_identity)
        assert (task.owner_id, task.execution_user_id) == (access.peer_id, access.peer_id)
        assert task.is_enabled is False

    async def test_a_handed_over_task_stays_off_until_its_new_owner_turns_it_on(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)
        cron = CronTaskOperations(session, recording_indexer(world.engine))
        switch_on = {
            "organization_id": access.org_id,
            "task_id": world.private_task,
            "is_enabled": True,
        }

        # A builder, but the task was never shared with them: managing agents is not enough.
        with pytest.raises(PermissionDeniedError):
            await cron.update_cron_task(user_id=access.admin_id, **switch_on)
        await session.rollback()
        assert (await _row(session, AgentCronTask, world.private_task)).is_enabled is False

        # Nor is an edit grant: the task would run as its new owner, who wrote none of it.
        session.add(
            _grant(
                access,
                ContentType.AGENT_CRON_TASK,
                world.private_task,
                access.admin_id,
                ContentRole.EDITOR,
            )
        )
        await session.commit()
        with pytest.raises(PermissionDeniedError):
            await cron.update_cron_task(user_id=access.admin_id, **switch_on)
        await session.rollback()
        assert (await _row(session, AgentCronTask, world.private_task)).is_enabled is False

        await cron.update_cron_task(user_id=access.owner_id, **switch_on)

        task = await _row(session, AgentCronTask, world.private_task)
        assert (task.is_enabled, task.execution_user_id) == (True, access.owner_id)

    async def test_a_trashed_task_is_destroyed_with_what_pointed_at_it(
        self, session, access, world
    ) -> None:
        session.add_all(_references(access, ContentType.AGENT_CRON_TASK, world.trashed_task))
        await session.commit()

        await _erase(session, access, world)

        assert await _row(session, AgentCronTask, world.trashed_task) is None
        assert await _reference_urns(session, access) == ([], [])

    async def test_no_task_names_the_person_afterwards(self, session, access, world) -> None:
        await _erase(session, access, world)

        assert (
            await _count(
                session,
                AgentCronTask,
                AgentCronTask.organization_id == access.org_id,
                (AgentCronTask.owner_id == access.member_id)
                | (AgentCronTask.execution_user_id == access.member_id),
            )
            == 0
        )


class TestConversations:
    async def test_the_persons_sessions_and_messages_are_destroyed(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        remaining = {
            "sessions": await _count(session, AgentSession, AgentSession.id == world.member_session),
            "messages": await _count(
                session, AgentMessage, AgentMessage.session_id == world.member_session
            ),
            "memories": await _count(
                session, AgentMemory, AgentMemory.session_id == world.member_session
            ),
        }
        assert remaining == dict.fromkeys(remaining, 0)

    async def test_a_shared_session_stays_only_while_a_colleague_who_used_it_may_return(
        self, session, access, world
    ) -> None:
        def shared_session() -> AgentSession:
            return AgentSession(
                organization_id=access.org_id,
                agent_id=world.shared,
                user_id=access.member_id,
                kind=AgentSessionKind.GLOBAL,
            )

        def turn(agent_session: AgentSession, user_id: UUID, content: str) -> list:
            """A message carries no author; the run its send records does."""
            run = _run_log(access, world.shared, user_id)
            run.session_id = agent_session.id
            message = AgentMessage(
                session_id=agent_session.id, role=AgentMessageRole.USER, content=content
            )
            return [message, run]

        joined, noted, unused, abandoned = (shared_session() for _ in range(4))
        session.add_all([joined, noted, unused, abandoned])
        await session.flush()
        session.add_all([
            *turn(joined, access.member_id, "Member's"),
            *turn(joined, access.peer_id, "Peer's"),
            AgentMemory(
                organization_id=access.org_id,
                scope=MemoryScope.SESSION,
                session_id=noted.id,
                created_by_user_id=access.peer_id,
                key="peer-fact",
                description="A fact",
                content="Remembered by the peer",
                source=MemorySource.MANUAL,
                importance=0.5,
                pinned=False,
            ),
            *turn(unused, access.member_id, "Only the member's"),
            # The ghost was removed from the organization and cannot come back to it.
            *turn(abandoned, access.ghost_id, "Ghost's"),
        ])
        await session.commit()
        ids = NS(joined=joined.id, noted=noted.id, unused=unused.id, abandoned=abandoned.id)

        await _erase(session, access, world)

        kept = await _row(session, AgentSession, ids.joined)
        # A session cannot be without a user, so it stays with the anonymous placeholder.
        assert kept.user_id == access.member_id
        assert await _count(session, AgentMessage, AgentMessage.session_id == ids.joined) == 2
        assert await _row(session, AgentSession, ids.noted) is not None
        assert await _count(session, AgentMemory, AgentMemory.session_id == ids.noted) == 1
        for destroyed in (ids.unused, ids.abandoned, world.member_session):
            assert await _row(session, AgentSession, destroyed) is None
            assert await _count(session, AgentMessage, AgentMessage.session_id == destroyed) == 0

        await _erase(session, access, world)

        assert await _row(session, AgentSession, ids.joined) is not None

    async def test_a_shared_session_goes_with_an_organization_that_ends(
        self, session, access, world
    ) -> None:
        shared_session = AgentSession(
            organization_id=access.org_id,
            agent_id=world.peers,
            user_id=access.member_id,
            kind=AgentSessionKind.GLOBAL,
        )
        session.add(shared_session)
        await session.flush()
        run = _run_log(access, world.peers, access.peer_id)
        run.session_id = shared_session.id
        session.add(run)
        await session.commit()
        session_id = shared_session.id

        await _erase(session, access, world, organization_continues=False)

        assert await _row(session, AgentSession, session_id) is None

    async def test_other_peoples_sessions_stay(self, session, access, world) -> None:
        await _erase(session, access, world)

        assert await _row(session, AgentSession, world.peer_session) is not None
        assert (
            await _count(session, AgentMessage, AgentMessage.session_id == world.peer_session) == 1
        )

    async def test_run_history_keeps_its_spend_and_loses_its_failure_text(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        mine = await _row(session, AgentRunLog, world.member_log)
        theirs = await _row(session, AgentRunLog, world.peer_log)
        assert mine.error is None
        assert (mine.cost, mine.cost_currency, mine.input_tokens) == (
            Decimal("0.125000"),
            "USD",
            40,
        )
        assert mine.status == AgentRunStatus.ERROR
        assert theirs.error == _FAILURE_TEXT

    async def test_cached_personal_memory_is_dropped(self, session, access, world) -> None:
        personal = MemoryScopeRef.user(access.member_id)
        await fetch_memory_index(session, organization_id=access.org_id, scope_ref=personal)
        await is_personal_bridge_enabled(
            session, user_id=access.member_id, organization_id=access.org_id
        )
        session.add_all([
            AgentMemory(
                organization_id=access.org_id,
                scope=MemoryScope.USER,
                user_id=access.member_id,
                created_by_user_id=access.member_id,
                key="personal-fact",
                description="A fact",
                content="Remembered for the member",
                source=MemorySource.MANUAL,
                importance=0.5,
                pinned=False,
            ),
            AgentMemoryBridgeOptIn(user_id=access.member_id, organization_id=access.org_id),
        ])
        await session.commit()

        await _erase(session, access, world)

        # Both reads would still answer from the entries cached before the rows existed.
        index = await fetch_memory_index(session, organization_id=access.org_id, scope_ref=personal)
        assert index["total"] == 1
        assert await is_personal_bridge_enabled(
            session, user_id=access.member_id, organization_id=access.org_id
        )


class TestSkillWork:
    async def test_drafts_no_builder_reviewed_are_destroyed(self, session, access, world) -> None:
        await _erase(session, access, world)

        gone = (world.drafts.generating, world.drafts.failed, world.drafts.discarded)
        assert await _count(session, AgentSkillDraft, AgentSkillDraft.id.in_(gone)) == 0
        assert await _row(session, AgentSkillEvaluationCase, world.cases.of_discarded_draft) is None
        assert await _row(session, AgentSkillEvaluationRun, world.runs.of_discarded_draft) is None
        assert await _row(session, AgentSkillDraft, world.drafts.peers) is not None

    async def test_a_destroyed_drafts_card_stops_offering_it(self, session, access, world) -> None:
        suffix = generate_id().hex[-10:]
        channel = ChatChannel(
            organization_id=access.org_id,
            owner_id=access.peer_id,
            name=f"erasure-{suffix}",
            slug=f"erasure-{suffix}",
            channel_type=ChannelType.PRIVATE,
        )
        session.add(channel)
        await session.flush()
        card = ChatMessage(
            channel_id=channel.id,
            sender_id=world.shared,
            sender_type=SenderType.AGENT,
            content="Skill draft",
            message_metadata={
                "kind": ChatMessageMetadataKind.SKILL_DRAFT,
                "draft_id": str(world.drafts.generating),
                "draft_status": AgentSkillDraftStatus.GENERATING,
            },
        )
        session.add(card)
        await session.execute(
            update(AgentSkillDraft)
            .where(AgentSkillDraft.id == world.drafts.generating)
            .values(
                channel_id=channel.id,
                proposed_by_agent_id=world.shared,
                origin_chat_message_id=card.id,
            )
        )
        await session.commit()
        channel_id, card_id = channel.id, card.id
        try:
            await _erase(session, access, world)

            assert await _row(session, AgentSkillDraft, world.drafts.generating) is None
            shown = await _row(session, ChatMessage, card_id)
            assert shown.message_metadata["draft_status"] == AgentSkillDraftStatus.DISCARDED
        finally:
            await session.rollback()
            await session.execute(delete(ChatMessage).where(ChatMessage.channel_id == channel_id))
            await session.commit()

    async def test_drafts_in_the_builders_inbox_pass_to_a_builder(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        pending = await _row(session, AgentSkillDraft, world.drafts.pending)
        saved = await _row(session, AgentSkillDraft, world.drafts.saved)
        assert (pending.owner_id, saved.owner_id) == (access.owner_id, access.owner_id)
        assert pending.status == AgentSkillDraftStatus.PENDING

    async def test_evaluations_of_an_organization_skill_pass_to_a_builder(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        case = await _row(session, AgentSkillEvaluationCase, world.cases.of_skill)
        run = await _row(session, AgentSkillEvaluationRun, world.runs.of_skill)
        assert (case.owner_id, run.owner_id) == (access.owner_id, access.owner_id)
        assert run.status == SkillEvaluationStatus.PASSED

    async def test_a_queued_evaluation_is_settled_instead_of_running_for_the_successor(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        run = await _row(session, AgentSkillEvaluationRun, world.runs.queued)
        assert run.owner_id == access.owner_id
        assert run.status == SkillEvaluationStatus.ERROR
        assert run.error == SkillEvaluationError.ACCESS_REVOKED


class TestEndedOrganization:
    async def test_everything_the_person_owned_is_destroyed(self, session, access, world) -> None:
        await _erase(session, access, world, organization_continues=False)

        org, member = access.org_id, access.member_id
        remaining = {
            "agents": await _count(
                session, Agent, Agent.organization_id == org, Agent.owner_id == member
            ),
            "cron tasks": await _count(
                session,
                AgentCronTask,
                AgentCronTask.organization_id == org,
                (AgentCronTask.owner_id == member) | (AgentCronTask.execution_user_id == member),
            ),
            "sessions": await _count(
                session,
                AgentSession,
                AgentSession.organization_id == org,
                AgentSession.user_id == member,
            ),
            "sessions with a destroyed agent": await _count(
                session, AgentSession, AgentSession.id == world.peer_session
            ),
            "drafts": await _count(
                session,
                AgentSkillDraft,
                AgentSkillDraft.organization_id == org,
                AgentSkillDraft.owner_id == member,
            ),
            "cases": await _count(
                session,
                AgentSkillEvaluationCase,
                AgentSkillEvaluationCase.organization_id == org,
                AgentSkillEvaluationCase.owner_id == member,
            ),
            "runs": await _count(
                session,
                AgentSkillEvaluationRun,
                AgentSkillEvaluationRun.organization_id == org,
                AgentSkillEvaluationRun.owner_id == member,
            ),
        }
        assert remaining == dict.fromkeys(remaining, 0)
        assert (await _row(session, Agent, world.peers)).owner_id == access.peer_id

    async def test_their_copies_outside_the_database_are_removed(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world, organization_continues=False)

        assert sorted(world.storage.deleted) == sorted(
            f"{world.avatar_key}/{size}.webp" for size in AVATAR_SIZES
        )
        for agent_id in (world.shared, world.private, world.org_wide, world.owner_blocked):
            assert world.engine.indexed(ContentType.AGENT, agent_id) is None
        for task_id in (world.shared_task, world.private_task, world.peer_agent_task):
            assert world.engine.indexed(ContentType.AGENT_CRON_TASK, task_id) is None
        assert world.engine.indexed(ContentType.AGENT, world.peers) is not None

    async def test_what_other_people_pointed_at_their_agents_and_tasks_goes_too(
        self, session, access, world
    ) -> None:
        session.add_all([
            *_references(access, ContentType.AGENT, world.private),
            *_references(access, ContentType.AGENT_CRON_TASK, world.private_task),
            *_references(access, ContentType.AGENT_CRON_TASK, world.peer_agent_task),
            *_references(access, ContentType.AGENT, world.peers),
        ])
        await session.commit()
        kept = [build_content_urn(ContentType.AGENT, world.peers)]

        await _erase(session, access, world, organization_continues=False)

        assert await _reference_urns(session, access) == (kept, kept)

    async def test_a_failed_removal_outside_the_database_does_not_skip_the_ones_after_it(
        self, session, access, world, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(
            world.storage, "delete_objects", AsyncMock(side_effect=OSError("storage is down"))
        )

        await _erase(session, access, world, organization_continues=False)

        assert await _row(session, Agent, world.private) is None
        world.storage.delete_objects.assert_awaited_once()
        assert world.engine.indexed(ContentType.AGENT, world.private) is None
        assert world.engine.indexed(ContentType.AGENT_CRON_TASK, world.private_task) is None


class TestRepeatedRuns:
    async def test_a_second_run_changes_nothing(self, session, access, world) -> None:
        async def state() -> dict[str, object]:
            org = access.org_id
            agents = await session.execute(
                select(Agent.id, Agent.owner_id, Agent.is_deleted)
                .where(Agent.organization_id == org)
                .order_by(Agent.id)
            )
            tasks = await session.execute(
                select(
                    AgentCronTask.id,
                    AgentCronTask.owner_id,
                    AgentCronTask.execution_user_id,
                    AgentCronTask.is_enabled,
                )
                .where(AgentCronTask.organization_id == org)
                .order_by(AgentCronTask.id)
            )
            drafts = await session.execute(
                select(AgentSkillDraft.id, AgentSkillDraft.owner_id, AgentSkillDraft.status)
                .where(AgentSkillDraft.organization_id == org)
                .order_by(AgentSkillDraft.id)
            )
            runs = await session.execute(
                select(
                    AgentSkillEvaluationRun.id,
                    AgentSkillEvaluationRun.owner_id,
                    AgentSkillEvaluationRun.status,
                )
                .where(AgentSkillEvaluationRun.organization_id == org)
                .order_by(AgentSkillEvaluationRun.id)
            )
            return {
                "agents": [tuple(row) for row in agents.all()],
                "tasks": [tuple(row) for row in tasks.all()],
                "drafts": [tuple(row) for row in drafts.all()],
                "runs": [tuple(row) for row in runs.all()],
                "sessions": await _count(session, AgentSession, AgentSession.organization_id == org),
                "transfers": await _count(
                    session,
                    AuditEvent,
                    AuditEvent.organization_id == org,
                    AuditEvent.action == Action.PERMISSIONS_OWNERSHIP_TRANSFERRED,
                ),
                "documents": sorted(world.engine.documents),
            }

        await _erase(session, access, world)
        first = await state()

        await _erase(session, access, world)

        assert await state() == first
