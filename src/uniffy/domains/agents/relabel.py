"""Take an erased person's name out of what the organization's agents are built from."""

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.agents.agent import Agent
from uniffy.core.models.agents.cron_task import AgentCronTask
from uniffy.core.models.agents.rule import AgentRule
from uniffy.core.models.agents.rule_version import AgentRuleVersion
from uniffy.core.models.agents.skill import AgentSkill
from uniffy.core.models.agents.skill_version import AgentSkillVersion
from uniffy.core.search import SearchIndexer
from uniffy.core.users.relabel import relabel_content
from uniffy.domains.agents.agents.operations import AgentOperations
from uniffy.domains.agents.cache import invalidate_agents_using_skill, invalidate_cached_agent
from uniffy.domains.agents.cron.operations import CronTaskOperations
from uniffy.domains.agents.rules.resolution import invalidate_rules


async def relabel_agent_content(
    session: AsyncSession, organization_id: UUID, user_id: UUID, search_indexer: SearchIndexer
) -> None:
    """Prompts, rules and skills reach a model from a cache, which keeps the name until renewed."""
    agents = AgentOperations(session, search_indexer)

    async def refresh_agent(agent: Agent) -> None:
        await invalidate_cached_agent(agent.id)
        await agents._index_for_search(agent)

    async def refresh_rules(_: AgentRule | AgentRuleVersion) -> None:
        await invalidate_rules(organization_id)

    async def refresh_skill(skill: AgentSkill) -> None:
        await invalidate_agents_using_skill(skill.id)

    async def refresh_skill_version(version: AgentSkillVersion) -> None:
        await invalidate_agents_using_skill(version.skill_id)

    scope = (session, organization_id, user_id)
    await relabel_content(*scope, Agent, refresh_agent)
    await relabel_content(
        *scope, AgentCronTask, CronTaskOperations(session, search_indexer)._index_for_search
    )
    await relabel_content(*scope, AgentRule, refresh_rules)
    await relabel_content(*scope, AgentRuleVersion, refresh_rules)
    await relabel_content(*scope, AgentSkill, refresh_skill)
    await relabel_content(*scope, AgentSkillVersion, refresh_skill_version)
