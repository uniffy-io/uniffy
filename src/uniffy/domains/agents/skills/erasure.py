"""What erasing an account does to the skill drafts and evaluations the person owned."""

from collections.abc import Sequence
from uuid import UUID

from loguru import logger
from sqlalchemy import ColumnElement, delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.agents.skill_draft import AgentSkillDraft, AgentSkillDraftStatus
from uniffy.core.models.agents.skill_evaluation_case import AgentSkillEvaluationCase
from uniffy.core.models.agents.skill_evaluation_run import (
    OPEN_EVALUATION_STATUSES,
    AgentSkillEvaluationRun,
    SkillEvaluationError,
)
from uniffy.core.users.erasure import ErasureScope
from uniffy.domains.agents.skills.cards import publish_draft_card, stage_draft_card
from uniffy.domains.agents.skills.evaluations.lifecycle import finish_evaluation

logger = logger.bind(component="agents.skills.erasure")

_BATCH_SIZE = 100
# Requests only their author could act on; a builder never reviewed them.
_UNSUBMITTED_DRAFT_STATUSES = (
    AgentSkillDraftStatus.GENERATING,
    AgentSkillDraftStatus.GENERATION_FAILED,
    AgentSkillDraftStatus.DISCARDED,
)

type _OwnedSkillRecord = (
    type[AgentSkillDraft] | type[AgentSkillEvaluationCase] | type[AgentSkillEvaluationRun]
)


class SkillWorkErasure:
    def __init__(self, session: AsyncSession, scope: ErasureScope) -> None:
        self._session = session
        self._scope = scope

    async def settle(self, builder_id: UUID | None) -> None:
        """Drafts no builder reviewed go; the review inbox and the skills' evaluations pass to
        ``builder_id``.
        """
        await self._destroy_drafts(
            or_(
                AgentSkillDraft.is_deleted.is_(True),
                AgentSkillDraft.status.in_(_UNSUBMITTED_DRAFT_STATUSES),
            )
        )
        await self._settle_open_evaluations()
        if builder_id is None:
            logger.warning(
                "No builder can take over skill records",
                organization_id=str(self._scope.organization_id),
            )
            return
        for model in (AgentSkillDraft, AgentSkillEvaluationCase, AgentSkillEvaluationRun):
            await self._reassign(model, builder_id)

    async def destroy(self) -> None:
        await self._destroy_drafts()
        for model in (AgentSkillEvaluationRun, AgentSkillEvaluationCase):
            while True:
                row_ids = await self._owned_ids(model)
                if not row_ids:
                    break
                await self._session.execute(
                    delete(model)
                    .where(model.id.in_(row_ids))
                    .execution_options(synchronize_session=False)
                )
                await self._session.commit()

    async def _destroy_drafts(self, *conditions: ColumnElement[bool]) -> None:
        scope = self._scope
        while True:
            drafts = list(
                (
                    await self._session.scalars(
                        select(AgentSkillDraft)
                        .where(
                            AgentSkillDraft.organization_id == scope.organization_id,
                            AgentSkillDraft.owner_id == scope.user_id,
                            *conditions,
                        )
                        .order_by(AgentSkillDraft.id)
                        .limit(_BATCH_SIZE)
                        .execution_options(populate_existing=True)
                    )
                ).all()
            )
            if not drafts:
                return
            for draft in drafts:
                await self._destroy_draft(draft)

    async def _destroy_draft(self, draft: AgentSkillDraft) -> None:
        scope = self._scope
        draft_id = draft.id
        has_card = draft.origin_chat_message_id is not None
        if has_card and draft.status != AgentSkillDraftStatus.DISCARDED:
            # The card in the conversation outlives the row and must stop offering it.
            draft.status = AgentSkillDraftStatus.DISCARDED
            await stage_draft_card(self._session, draft)
        await self._session.execute(
            delete(AgentSkillEvaluationCase)
            .where(
                AgentSkillEvaluationCase.organization_id == scope.organization_id,
                AgentSkillEvaluationCase.draft_id == draft_id,
            )
            .execution_options(synchronize_session=False)
        )
        # Runs of an edit draft carry the skill they tested and stay in its history.
        await self._session.execute(
            delete(AgentSkillEvaluationRun)
            .where(
                AgentSkillEvaluationRun.organization_id == scope.organization_id,
                AgentSkillEvaluationRun.draft_id == draft_id,
                AgentSkillEvaluationRun.skill_id.is_(None),
            )
            .execution_options(synchronize_session=False)
        )
        await self._session.delete(draft)
        await self._session.commit()
        if has_card:
            await publish_draft_card(self._session, draft)

    async def _settle_open_evaluations(self) -> None:
        scope = self._scope
        open_run_ids = (
            await self._session.scalars(
                select(AgentSkillEvaluationRun.id).where(
                    AgentSkillEvaluationRun.organization_id == scope.organization_id,
                    AgentSkillEvaluationRun.owner_id == scope.user_id,
                    AgentSkillEvaluationRun.status.in_(OPEN_EVALUATION_STATUSES),
                )
            )
        ).all()
        # Ends the read transaction so the settlement below, on its own connection, cannot wait.
        await self._session.commit()
        for run_id in open_run_ids:
            # An open run would otherwise execute and bill under its new owner's name.
            await finish_evaluation(run_id, error=SkillEvaluationError.ACCESS_REVOKED)

    async def _reassign(self, model: _OwnedSkillRecord, builder_id: UUID) -> None:
        while True:
            row_ids = await self._owned_ids(model)
            if not row_ids:
                return
            await self._session.execute(
                update(model)
                .where(model.id.in_(row_ids))
                .values(owner_id=builder_id)
                .execution_options(synchronize_session=False)
            )
            await self._session.commit()

    async def _owned_ids(self, model: _OwnedSkillRecord) -> Sequence[UUID]:
        return (
            await self._session.scalars(
                select(model.id)
                .where(
                    model.organization_id == self._scope.organization_id,
                    model.owner_id == self._scope.user_id,
                )
                .order_by(model.id)
                .limit(_BATCH_SIZE)
            )
        ).all()
