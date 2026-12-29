"""Drive agent runs and publish their events into chat."""

from __future__ import annotations

import asyncio
from contextlib import aclosing
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING
from uuid import UUID

from loguru import logger
from sqlalchemy import select

from uniffy.core.database import SessionFactory
from uniffy.core.errors import NotFoundError, PermissionDeniedError, ValidationError
from uniffy.core.models.agents.agent import Agent
from uniffy.core.models.agents.approval_audit import AgentApprovalAudit, AgentApprovalStatus
from uniffy.core.models.chat.channel import ChatChannel
from uniffy.core.models.chat.channel_member import ChatChannelMember
from uniffy.core.models.chat.message import ChatMessage, SenderType
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.search import SearchIndexer
from uniffy.core.storage import ObjectStorage
from uniffy.core.types import ContentType, SubjectType, generate_id
from uniffy.domains.agents.bridge.runs import ChatRun, ChatTurn, RunEnd
from uniffy.domains.agents.invocation import parse_invoked_skill_id
from uniffy.domains.agents.runtime.approvals import get_approval_store
from uniffy.domains.agents.runtime.destinations import ChatDestination
from uniffy.domains.agents.runtime.files import FileContext, _safe_load_files
from uniffy.domains.agents.runtime.operations import RuntimeOperations
from uniffy.domains.agents.runtime.publishers import ChatStreamPublisher
from uniffy.domains.chat import agents as chat_evt
from uniffy.domains.chat.agents import (
    bump_channel_message_stats,
    publish_channel_event_to_members,
)
from uniffy.domains.chat.lifecycle import ChannelCallLifecycle
from uniffy.domains.files.attachments.operations import AttachmentOperations
from uniffy.domains.settings.preferences import get_user_timezone

logger = logger.bind(component="agents.bridge.operations")

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession


APPROVAL_TTL_SECONDS = 24 * 60 * 60


class AgentChatBridge:
    """Facade between chat messages and the agent runtime."""

    def __init__(
        self,
        session: AsyncSession,
        session_factory: SessionFactory,
    ) -> None:
        self._session = session
        self._session_factory = session_factory

    async def respond_to_chat_message(
        self,
        channel_id: UUID,
        trigger_message_id: UUID,
        agent_id: UUID,
        trigger_rule: str | None = None,
        *,
        storage: ObjectStorage,
        search_indexer: SearchIndexer,
        buffer: UpdateBuffer,
        call_lifecycle: ChannelCallLifecycle,
        run_id: UUID | None = None,
    ) -> None:
        """Invoke the agent in response to a user chat message.

        Drives ``RuntimeOperations.stream_send_message`` with a
        ``ChatDestination`` and forwards each event to a fresh
        :class:`ChatStreamPublisher` bound to the trigger's channel +
        member set.
        """
        run_id = run_id or generate_id()
        try:
            turn = await self._load_turn(channel_id, trigger_message_id, agent_id)
        except asyncio.CancelledError:
            # Cut off before the agent showed up. The question still says that no answer comes.
            await self._session.rollback()
            turn = await self._load_turn(channel_id, trigger_message_id, agent_id)
            if turn is not None:
                await ChatRun(
                    self._session, turn, run_id=run_id, search_indexer=search_indexer
                ).mark_ended(RunEnd.INTERRUPTED)
            raise
        if turn is None:
            return

        async def _stream(publisher: ChatStreamPublisher) -> None:
            files = await self._load_trigger_attachments(
                user_id=turn.user_id,
                organization_id=turn.organization_id,
                trigger_message_id=trigger_message_id,
            )
            runtime_ops = RuntimeOperations(
                self._session,
                storage,
                search_indexer,
                buffer,
                self._session_factory,
                call_lifecycle,
            )
            destination = ChatDestination(
                channel_id=channel_id,
                agent_id=agent_id,
                trigger_message_id=trigger_message_id,
                thread_root_id=turn.thread_root_id,
                trigger_rule=trigger_rule,
            )
            async with aclosing(
                runtime_ops.stream_send_message(
                    destination=destination,
                    user_id=turn.user_id,
                    organization_id=turn.organization_id,
                    content=turn.content,
                    files=files,
                    invoked_skill_id=parse_invoked_skill_id(turn.metadata),
                    run_id=run_id,
                    # Chat triggers carry no request timezone, so the stored preference stands in.
                    user_timezone=await get_user_timezone(self._session, turn.user_id),
                )
            ) as events:
                async for event in events:
                    await publisher.publish(event)

        run = ChatRun(self._session, turn, run_id=run_id, search_indexer=search_indexer)
        await run.drive(_stream)

    async def _load_turn(
        self, channel_id: UUID, trigger_message_id: UUID, agent_id: UUID
    ) -> ChatTurn | None:
        """The turn this message asks for, or None when no agent may answer it."""
        trigger = await self._session.get(ChatMessage, trigger_message_id)
        if trigger is None or trigger.channel_id != channel_id:
            logger.warning("Agent invocation skipped: trigger message missing or channel mismatch")
            return None
        if trigger.sender_type != SenderType.USER:
            return None

        channel = await self._session.get(ChatChannel, channel_id)
        if channel is None:
            logger.warning(f"Agent invocation skipped: channel {channel_id} not found")
            return None

        agent = await self._session.get(Agent, agent_id)
        if agent is None or agent.organization_id != channel.organization_id:
            logger.warning("Agent invocation skipped: agent missing or wrong org")
            return None
        # A deleted agent keeps its row so its past messages still render, but it
        # must never answer again - including via an explicit invoke.
        if agent.is_deleted:
            logger.info(f"Agent invocation skipped: agent {agent_id} is deleted")
            return None

        return ChatTurn(
            organization_id=channel.organization_id,
            channel_id=channel_id,
            member_ids=await self._load_user_member_ids(channel_id),
            agent_id=agent_id,
            agent_name=agent.name or "",
            user_id=trigger.sender_id,
            trigger_message_id=trigger_message_id,
            thread_root_id=trigger.root_id,
            content=trigger.content,
            metadata=dict(trigger.message_metadata or {}),
        )

    async def _load_user_member_ids(self, channel_id: UUID) -> list[UUID]:
        """Return the user-subject member ids for fan-out."""
        result = await self._session.execute(
            select(ChatChannelMember.subject_id).where(
                ChatChannelMember.channel_id == channel_id,
                ChatChannelMember.subject_type == SubjectType.USER,
            )
        )
        return [r[0] for r in result.all()]

    async def _load_trigger_attachments(
        self,
        *,
        user_id: UUID,
        organization_id: UUID,
        trigger_message_id: UUID,
    ) -> list[FileContext] | None:
        """Resolve the trigger chat message's attachments into FileContexts.

        Runs as the message sender so the canonical view check fires per
        file. Per-file permission errors are swallowed (the readable
        files still flow through) so a single revoked attachment cannot
        block the agent from responding to the rest of the message.
        Returns ``None`` when the trigger has no attachments.
        """
        try:
            attachment_ops = AttachmentOperations(self._session)
            tuples = await attachment_ops.list_attachments(
                user_id=user_id,
                organization_id=organization_id,
                content_type=ContentType.CHAT_MESSAGE,
                content_id=trigger_message_id,
            )
        except Exception:
            logger.exception(
                "Failed to list attachments for chat-triggered agent invocation",
            )
            return None

        file_ids = [str(att.file_id) for att, _file, _owner in tuples]
        if not file_ids:
            return None

        files = await _safe_load_files(
            self._session,
            user_id,
            organization_id,
            file_ids,
        )
        return files or None

    async def handle_confirmation_decision(
        self,
        request_id: UUID,
        channel_id: UUID,
        message_id: UUID,
        decision: str,
        decided_by: UUID,
        rationale: str | None = None,
    ) -> None:
        """Resolve a pending destructive-tool approval."""
        try:
            resolved_decision = AgentApprovalStatus(decision)
        except ValueError:
            raise ValidationError("decision", "must be 'approved' or 'denied'")
        if resolved_decision is AgentApprovalStatus.PENDING:
            raise ValidationError("decision", "must be 'approved' or 'denied'")

        store = get_approval_store()
        state = await store.get_state(channel_id, request_id)
        if state is None:
            raise NotFoundError("AgentApproval", str(request_id))

        existing_status = state.get("status")
        if existing_status in (AgentApprovalStatus.APPROVED, AgentApprovalStatus.DENIED):
            logger.info(
                f"Approval {request_id} already {existing_status}; "
                f"ignoring new {decision} from {decided_by}"
            )
            return

        actor_user_id_str = state.get("actor_user_id")
        if actor_user_id_str and str(decided_by) != actor_user_id_str:
            raise PermissionDeniedError("resolve", "agent confirmation")

        ok = await store.respond(
            channel_id,
            request_id,
            resolved_decision is AgentApprovalStatus.APPROVED,
            decided_by=decided_by,
            rationale=rationale,
        )
        if not ok:
            logger.warning(f"Approval respond returned no-op for request={request_id}")

        agent_id_str = state.get("agent_id") or ""
        agent_id: UUID | None = None
        try:
            if agent_id_str:
                agent_id = UUID(agent_id_str)
        except ValueError:
            agent_id = None

        tool_name = state.get("tool_name") or ""
        requested_at_raw = state.get("requested_at")
        try:
            requested_at = (
                datetime.fromisoformat(requested_at_raw) if requested_at_raw else datetime.now(UTC)
            )
        except TypeError, ValueError:
            requested_at = datetime.now(UTC)

        decided_at = datetime.now(UTC)
        expires_at = requested_at + timedelta(seconds=APPROVAL_TTL_SECONDS)

        if agent_id is not None:
            try:
                audit_row = AgentApprovalAudit(
                    request_id=request_id,
                    channel_id=channel_id,
                    message_id=message_id,
                    agent_id=agent_id,
                    tool_name=tool_name,
                    args_json=state.get("args_json") or {},
                    status=resolved_decision,
                    decided_by=decided_by,
                    decided_at=decided_at,
                    requested_at=requested_at,
                    expires_at=expires_at,
                )
                self._session.add(audit_row)
                await self._session.commit()
            except Exception:
                await self._session.rollback()
                logger.warning(f"Failed to write approval audit for {request_id}")

        if agent_id is not None:
            try:
                resolved_msg = ChatMessage(
                    channel_id=channel_id,
                    sender_id=agent_id,
                    sender_type=SenderType.AGENT,
                    content="",
                    reply_to_id=message_id,
                    message_metadata={
                        "kind": "confirmation_resolved",
                        "agent_id": str(agent_id),
                        "request_id": str(request_id),
                        "tool_name": tool_name,
                        "decision": decision,
                        "decided_by": str(decided_by),
                    },
                )
                self._session.add(resolved_msg)
                await bump_channel_message_stats(
                    self._session,
                    channel_id,
                    at=resolved_msg.created_at,
                    is_root=True,
                )
                await self._session.commit()
                await self._session.refresh(resolved_msg)
            except Exception:
                await self._session.rollback()
                logger.warning(f"Failed to persist confirmation_resolved message for {request_id}")

        member_ids = await self._load_user_member_ids(channel_id)
        await publish_channel_event_to_members(
            member_ids,
            chat_evt.AGENT_CONFIRMATION_RESOLVED,
            chat_evt.build_agent_confirmation_resolved_payload(
                message_id=message_id,
                request_id=request_id,
                decision=decision,
                decided_by_user_id=decided_by,
                decided_at=decided_at,
            ),
            channel_id=channel_id,
        )
