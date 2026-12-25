"""What erasing an account does to the agents, automations, conversations and skill work the
person owned.
"""

from collections.abc import Awaitable, Sequence
from datetime import UTC, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import ColumnElement, Select, and_, case, delete, exists, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.auth.permissions.checker import PermissionChecker
from uniffy.core.avatars import delete_avatar
from uniffy.core.models.agents.agent import Agent
from uniffy.core.models.agents.cron_task import AgentCronTask
from uniffy.core.models.agents.memory import AgentMemory
from uniffy.core.models.agents.message import AgentMessage
from uniffy.core.models.agents.run_log import AgentRunLog
from uniffy.core.models.agents.session import AgentSession, AgentSessionKind
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.models.permissions.domain_admin import DomainAdmin
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentRole, ContentType, DomainType
from uniffy.core.users.cache import invalidate_agent_profile
from uniffy.core.users.erasure import (
    ERASURE_AUDIT_REASON,
    ErasureScope,
    ErasureServices,
    register_organization_eraser,
)
from uniffy.domains.agents.access import is_agents_builder
from uniffy.domains.agents.cache import (
    invalidate_cached_agent,
    invalidate_cached_agent_skills,
    invalidate_memory_index,
)
from uniffy.domains.agents.memories.bridge import invalidate_personal_bridge
from uniffy.domains.agents.memories.scope import MemoryScopeRef
from uniffy.domains.agents.relabel import relabel_agent_content
from uniffy.domains.agents.skills.erasure import SkillWorkErasure
from uniffy.domains.agents.transcripts import TranscriptRedaction
from uniffy.domains.bookmarks.purge import stage_bookmark_purge
from uniffy.domains.permissions.purge import stage_grant_purge
from uniffy.domains.permissions.requests.purge import stage_access_request_purge
from uniffy.domains.permissions.succession import OwnershipSuccession
from uniffy.domains.tags.operations import TagOperations

logger = logger.bind(component="agents.erasure")

_BATCH_SIZE = 100
_RUN_LOG_BATCH_SIZE = 1000


async def erase_agents_content(
    session: AsyncSession, scope: ErasureScope, services: ErasureServices
) -> None:
    await _AgentsErasure(session, scope, services).run()


def register_agents_erasure() -> None:
    register_organization_eraser("agents", erase_agents_content)


class _AgentsErasure:
    def __init__(
        self, session: AsyncSession, scope: ErasureScope, services: ErasureServices
    ) -> None:
        self._session = session
        self._scope = scope
        self._storage = services.storage
        self._search_indexer = services.search_indexer
        self._builder_ids: list[UUID] | None = None

    async def run(self) -> None:
        # Conversations go first: a session row holds its agent in place.
        await self._destroy_sessions()
        skill_work = SkillWorkErasure(self._session, self._scope)
        if self._scope.organization_continues or self._scope.membership_ended:
            await self._hand_over_agents()
            await self._settle_cron_tasks()
            builders = await self._builders()
            await skill_work.settle(builders[0] if builders else None)
        else:
            await self._destroy_cron_tasks(self._cron_task_names_person())
            await skill_work.destroy()
            await self._destroy_agents()
        await self._blank_run_logs()
        await TranscriptRedaction(
            self._session, self._scope.organization_id, self._scope.user_id
        ).run()
        await relabel_agent_content(
            self._session,
            self._scope.organization_id,
            self._scope.user_id,
            self._search_indexer,
        )
        await invalidate_memory_index(
            self._scope.organization_id, MemoryScopeRef.user(self._scope.user_id)
        )
        await invalidate_personal_bridge(self._scope.organization_id, self._scope.user_id)

    async def _destroy_sessions(self) -> None:
        scope = self._scope
        mine = [
            AgentSession.organization_id == scope.organization_id,
            AgentSession.user_id == scope.user_id,
        ]
        if scope.membership_ended:
            # The rest came out of the organization's agents and automations.
            mine.append(AgentSession.kind == AgentSessionKind.DIRECT)
        elif scope.organization_continues:
            mine.append(~self._holds_a_colleagues_work())
        while True:
            session_ids = await self._ids(select(AgentSession.id).where(*mine), AgentSession.id)
            if not session_ids:
                return
            await self._stage_session_removal(AgentSession.id.in_(session_ids))
            await self._session.commit()
            for session_id in session_ids:
                await invalidate_memory_index(
                    scope.organization_id, MemoryScopeRef.session(session_id)
                )

    def _holds_a_colleagues_work(self) -> ColumnElement[bool]:
        """Any member may read and continue a global session, so one that a colleague who may
        still return ran or left a memory in stays, under the placeholder the account becomes.
        """
        scope = self._scope
        colleagues = (
            select(OrganizationMember.user_id)
            .join(User, User.id == OrganizationMember.user_id)
            .where(
                OrganizationMember.organization_id == scope.organization_id,
                OrganizationMember.user_id != scope.user_id,
                OrganizationMember.is_active.is_(True),
                User.erased_at.is_(None),
            )
        )
        # Messages carry no author; the run each send records names who wrote in the session.
        # Run logs are indexed by agent, which is why the agent narrows the lookup.
        ran = exists(
            select(AgentRunLog.id).where(
                AgentRunLog.organization_id == scope.organization_id,
                AgentRunLog.agent_id == AgentSession.agent_id,
                AgentRunLog.session_id == AgentSession.id,
                AgentRunLog.user_id.in_(colleagues),
            )
        )
        remembered = exists(
            select(AgentMemory.id).where(
                AgentMemory.session_id == AgentSession.id,
                AgentMemory.created_by_user_id.in_(colleagues),
            )
        )
        return and_(AgentSession.kind == AgentSessionKind.GLOBAL, or_(ran, remembered))

    async def _stage_session_removal(self, sessions: ColumnElement[bool]) -> None:
        """Session memories, cron and comment links leave through their foreign keys."""
        await self._session.execute(
            delete(AgentMessage)
            .where(AgentMessage.session_id.in_(select(AgentSession.id).where(sessions)))
            .execution_options(synchronize_session=False)
        )
        await self._session.execute(
            delete(AgentSession).where(sessions).execution_options(synchronize_session=False)
        )

    async def _hand_over_agents(self) -> None:
        scope = self._scope
        after: UUID | None = None
        while True:
            query = select(Agent.id).where(
                Agent.organization_id == scope.organization_id,
                Agent.owner_id == scope.user_id,
            )
            if after is not None:
                query = query.where(Agent.id > after)
            agent_ids = await self._ids(query, Agent.id)
            if not agent_ids:
                return
            for agent_id in agent_ids:
                await self._hand_over_agent(agent_id)
            after = agent_ids[-1]

    async def _hand_over_agent(self, agent_id: UUID) -> None:
        scope = self._scope
        succession = OwnershipSuccession(self._session, self._search_indexer)
        successor_id = await succession.succeed_departed_owner(
            scope.organization_id, ContentType.AGENT, agent_id, departed_owner_id=scope.user_id
        )
        if successor_id is None:
            successor_id = await self._hand_to_builder(ContentType.AGENT, agent_id)
        if successor_id is None:
            logger.warning("No builder can take over an agent", agent_id=str(agent_id))
            return
        await invalidate_cached_agent(agent_id)
        retired = await self._session.scalar(select(Agent.is_deleted).where(Agent.id == agent_id))
        if retired:
            # Succession patches the search document, which a retired agent must not regain.
            await self._search_indexer.remove(
                build_content_urn(ContentType.AGENT, agent_id), scope.organization_id
            )

    async def _hand_to_builder(self, content_type: ContentType, content_id: UUID) -> UUID | None:
        content = await self._load(content_type, content_id)
        if content is None:
            return None
        for builder_id in await self._builders():
            if await self._would_own(builder_id, content_type, content):
                return await self._hand_to(builder_id, content_type, content_id)
        return None

    async def _hand_to(
        self, successor_id: UUID, content_type: ContentType, content_id: UUID
    ) -> UUID | None:
        return await OwnershipSuccession(self._session, self._search_indexer).succeed_departed_owner(
            self._scope.organization_id,
            content_type,
            content_id,
            departed_owner_id=self._scope.user_id,
            named_successor_id=successor_id,
        )

    async def _load(
        self, content_type: ContentType, content_id: UUID
    ) -> Agent | AgentCronTask | None:
        model = Agent if content_type is ContentType.AGENT else AgentCronTask
        return (
            await self._session.execute(
                select(model)
                .where(
                    model.id == content_id,
                    model.organization_id == self._scope.organization_id,
                )
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()

    async def _would_own(
        self, user_id: UUID, content_type: ContentType, content: Agent | AgentCronTask
    ) -> bool:
        """False for an inactive member and for someone the content blocks, owner or not."""
        role = await PermissionChecker(self._session).effective_role(
            user_id,
            self._scope.organization_id,
            content_type,
            content.id,
            owner_id=user_id,
            access_mode=content.access_mode,
            baseline_role=content.baseline_role,
        )
        return role is ContentRole.OWNER

    async def _builders(self) -> list[UUID]:
        """Active agents builders, the organization owner first."""
        if self._builder_ids is not None:
            return self._builder_ids
        scope = self._scope
        admins = (
            await self._session.scalars(
                select(OrganizationMember.user_id)
                .where(
                    OrganizationMember.organization_id == scope.organization_id,
                    OrganizationMember.role.in_((OrganizationRole.OWNER, OrganizationRole.ADMIN)),
                    OrganizationMember.user_id != scope.user_id,
                )
                .order_by(
                    case((OrganizationMember.role == OrganizationRole.OWNER, 0), else_=1),
                    OrganizationMember.joined_at,
                    OrganizationMember.user_id,
                )
            )
        ).all()
        domain_admins = (
            await self._session.scalars(
                select(DomainAdmin.user_id)
                .where(
                    DomainAdmin.organization_id == scope.organization_id,
                    DomainAdmin.domain == DomainType.AGENTS,
                    DomainAdmin.user_id != scope.user_id,
                )
                .order_by(DomainAdmin.granted_at, DomainAdmin.user_id)
            )
        ).all()
        self._builder_ids = [
            candidate_id
            for candidate_id in dict.fromkeys([*admins, *domain_admins])
            if await is_agents_builder(self._session, candidate_id, scope.organization_id)
        ]
        return self._builder_ids

    async def _settle_cron_tasks(self) -> None:
        scope = self._scope
        if not scope.membership_ended:
            await self._destroy_cron_tasks(
                AgentCronTask.owner_id == scope.user_id, AgentCronTask.is_deleted.is_(True)
            )
        after: UUID | None = None
        while True:
            query = select(AgentCronTask.id).where(
                AgentCronTask.organization_id == scope.organization_id,
                AgentCronTask.is_deleted.is_(False),
                self._cron_task_names_person(),
            )
            if after is not None:
                query = query.where(AgentCronTask.id > after)
            task_ids = await self._ids(query, AgentCronTask.id)
            if not task_ids:
                return
            for task_id in task_ids:
                await self._hand_over_cron_task(task_id)
            after = task_ids[-1]

    def _cron_task_names_person(self) -> ColumnElement[bool]:
        return or_(
            AgentCronTask.owner_id == self._scope.user_id,
            AgentCronTask.execution_user_id == self._scope.user_id,
        )

    async def _hand_over_cron_task(self, task_id: UUID) -> None:
        scope = self._scope
        task = await self._load(ContentType.AGENT_CRON_TASK, task_id)
        if not isinstance(task, AgentCronTask):
            return
        # Switched off and committed before the identity moves, so the schedule cannot fire as
        # the successor on its own. Only the successor can switch it back on.
        if task.is_enabled:
            task.is_enabled = False
            task.updated_at = datetime.now(UTC)
        await self._session.commit()

        if task.owner_id != scope.user_id:
            # Only the execution identity named the person; it rejoins the task's owner.
            task.execution_user_id = task.owner_id
            task.updated_at = datetime.now(UTC)
            await self._session.commit()
            return
        agent_owner_id = await self._session.scalar(
            select(Agent.owner_id).where(Agent.id == task.agent_id)
        )
        successor_id = None
        if (
            agent_owner_id is not None
            and agent_owner_id != scope.user_id
            and await self._would_own(agent_owner_id, ContentType.AGENT_CRON_TASK, task)
        ):
            successor_id = await self._hand_to(agent_owner_id, ContentType.AGENT_CRON_TASK, task_id)
        if successor_id is None:
            successor_id = await self._hand_to_builder(ContentType.AGENT_CRON_TASK, task_id)
        if successor_id is None:
            logger.warning("No builder can take over a cron task", task_id=str(task_id))

    async def _destroy_cron_tasks(self, *conditions: ColumnElement[bool]) -> None:
        scope = self._scope
        mine = (AgentCronTask.organization_id == scope.organization_id, *conditions)
        while True:
            task_ids = await self._ids(select(AgentCronTask.id).where(*mine), AgentCronTask.id)
            if not task_ids:
                return
            await self._stage_reference_purge(ContentType.AGENT_CRON_TASK, task_ids)
            await self._session.execute(
                delete(AgentCronTask)
                .where(AgentCronTask.id.in_(task_ids))
                .execution_options(synchronize_session=False)
            )
            await self._session.commit()
            await self._leave_search(ContentType.AGENT_CRON_TASK, task_ids)

    async def _stage_reference_purge(self, kind: ContentType, ids: Sequence[UUID]) -> None:
        """Other people's bookmarks and access requests have nothing left to point at."""
        for stage_purge in (stage_bookmark_purge, stage_access_request_purge, stage_grant_purge):
            await stage_purge(
                self._session,
                organization_id=self._scope.organization_id,
                content_type=kind,
                content_ids=ids,
            )

    async def _leave_search(self, content_type: ContentType, content_ids: Sequence[UUID]) -> None:
        for content_id in content_ids:
            urn = build_content_urn(content_type, content_id)
            await self._attempt(
                self._search_indexer.remove(urn, self._scope.organization_id),
                "Destroyed content stayed in search",
                urn=urn,
            )

    async def _attempt(self, effect: Awaitable[object], failure: str, **fields: str) -> None:
        """The row is already gone, so no later run repeats an effect that a failure here skips."""
        try:
            await effect
        except Exception:
            logger.opt(exception=True).warning(
                "Effect after an agent erasure failed", failure=failure, **fields
            )

    async def _destroy_agents(self) -> None:
        scope = self._scope
        while True:
            agents = list(
                (
                    await self._session.scalars(
                        select(Agent)
                        .where(
                            Agent.organization_id == scope.organization_id,
                            Agent.owner_id == scope.user_id,
                        )
                        .order_by(Agent.id)
                        .limit(_BATCH_SIZE)
                        .execution_options(populate_existing=True)
                    )
                ).all()
            )
            if not agents:
                return
            for agent in agents:
                await self._destroy_agent(agent)

    async def _destroy_agent(self, agent: Agent) -> None:
        """Only for an organization that ends with the account; a retired row is history
        everywhere else.
        """
        scope = self._scope
        agent_id, avatar_key = agent.id, agent.avatar_key
        cron_task_ids = (
            await self._session.scalars(
                select(AgentCronTask.id).where(AgentCronTask.agent_id == agent_id)
            )
        ).all()
        await self._stage_session_removal(AgentSession.agent_id == agent_id)
        await self._session.execute(
            delete(AgentMemory)
            .where(
                AgentMemory.organization_id == scope.organization_id,
                AgentMemory.agent_id == agent_id,
            )
            .execution_options(synchronize_session=False)
        )
        tag_ops = TagOperations(self._session, self._search_indexer)
        staged_tags = await tag_ops.stage_unassign_all_for_urn(
            actor_id=scope.user_id,
            organization_id=scope.organization_id,
            content_urn=build_content_urn(ContentType.AGENT, agent_id),
        )
        await self._stage_reference_purge(ContentType.AGENT, [agent_id])
        await self._stage_reference_purge(ContentType.AGENT_CRON_TASK, cron_task_ids)
        # Cron tasks, channel bindings and approval records leave through their foreign keys.
        await self._session.delete(agent)
        await write_audit_event(
            self._session,
            organization_id=scope.organization_id,
            actor_user_id=scope.user_id,
            action=Action.AGENT_DELETED,
            resource_type=AuditResourceType.AGENT,
            resource_id=agent_id,
            details={"reason": ERASURE_AUDIT_REASON, "permanent": True},
        )
        await self._session.commit()

        await self._attempt(
            tag_ops.finish_unassign_all_after_commit(staged_tags),
            "Destroyed agent kept its tag projection",
            agent_id=str(agent_id),
        )
        if avatar_key:
            await self._attempt(
                delete_avatar(self._storage, avatar_key),
                "Destroyed agent kept its avatar",
                agent_id=str(agent_id),
            )
        await self._leave_search(ContentType.AGENT, [agent_id])
        await self._leave_search(ContentType.AGENT_CRON_TASK, cron_task_ids)
        await invalidate_agent_profile(agent_id)
        await invalidate_cached_agent(agent_id)
        await invalidate_cached_agent_skills(agent_id)
        await invalidate_memory_index(scope.organization_id, MemoryScopeRef.org(agent_id))

    async def _blank_run_logs(self) -> None:
        """Spend history stays; the failure text can quote what the person or the model wrote."""
        scope = self._scope
        while True:
            run_ids = await self._ids(
                select(AgentRunLog.id).where(
                    AgentRunLog.organization_id == scope.organization_id,
                    AgentRunLog.user_id == scope.user_id,
                    AgentRunLog.error.is_not(None),
                ),
                AgentRunLog.id,
                limit=_RUN_LOG_BATCH_SIZE,
            )
            if not run_ids:
                return
            await self._session.execute(
                update(AgentRunLog)
                .where(AgentRunLog.id.in_(run_ids))
                .values(error=None)
                .execution_options(synchronize_session=False)
            )
            await self._session.commit()

    async def _ids(
        self,
        query: Select[tuple[UUID]],
        id_column: InstrumentedAttribute[UUID],
        *,
        limit: int = _BATCH_SIZE,
    ) -> Sequence[UUID]:
        return (await self._session.scalars(query.order_by(id_column).limit(limit))).all()
