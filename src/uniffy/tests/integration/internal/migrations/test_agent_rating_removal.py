from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID

from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from uniffy_proto.agents.v1.sessions_pb import ListMessagesRequest
from uniffy_proto.chat.v1.chat_pb import GetThreadMessagesRequest

import uniffy.core.models  # noqa: F401
from uniffy.core.json_codec import dumps_str
from uniffy.core.models.agents.message import AgentMessage, AgentMessageRole
from uniffy.core.models.agents.run_log import AgentRunLog
from uniffy.core.models.agents.session import AgentSession, AgentSessionKind
from uniffy.core.models.chat.channel import ChannelType
from uniffy.core.models.chat.message import ChatMessage, SenderType
from uniffy.core.models.chat.reaction import ChatReaction
from uniffy.core.models.login.organization_member import OrganizationRole
from uniffy.core.types import generate_id
from uniffy.domains.agents.sessions import handlers as sessions
from uniffy.domains.chat.access import ChatAccessChecker
from uniffy.domains.chat.messages import handlers as messages
from uniffy.domains.chat.threads import handlers as threads
from uniffy.infrastructure.database.schema import ALEMBIC_INI_PATH
from uniffy.infrastructure.database.session import get_database_url
from uniffy.tests.integration.internal.migrations.test_migration_run import (
    _insert_chat_channel,
    _insert_organization,
    _insert_organization_member,
    _insert_user,
    _migrate_to,
    _provision_to,
    _query,
    _run_alembic,
)


async def _insert_chat_message(
    session: AsyncSession,
    *,
    channel_id: UUID,
    sender_id: UUID,
    sender_type: SenderType,
    content: str,
    root_id: UUID | None = None,
) -> UUID:
    """Seed only columns present at the migration's starting revision."""
    message_id = generate_id()
    await session.execute(
        text(
            "INSERT INTO chat_messages "
            "(id, channel_id, sender_id, sender_type, content, root_id, "
            "is_deleted, is_pinned, created_at, updated_at) "
            "VALUES (:id, :channel, :sender, CAST(:type AS sendertype), :content, "
            ":root, false, false, now(), now())"
        ),
        {
            "id": message_id,
            "channel": channel_id,
            "sender": sender_id,
            "type": sender_type.value,
            "content": content,
            "root": root_id,
        },
    )
    return message_id


async def test_rating_removal_preserves_content_and_history(scratch_database, monkeypatch):
    await _provision_to(scratch_database, "097")
    engine = create_async_engine(get_database_url())
    try:
        async with AsyncSession(engine, expire_on_commit=False) as session:
            org_id = await _insert_organization(session, name="History", slug="history")
            user_id = await _insert_user(session, username="reader", email="reader@example.test")
            await session.flush()
            agent_id, skill_id, version_id = generate_id(), generate_id(), generate_id()
            await session.execute(
                text(
                    "INSERT INTO agents_agents (id, organization_id, owner_id, name) "
                    "VALUES (:id, :org, :owner, 'Assistant')"
                ),
                {"id": agent_id, "org": org_id, "owner": user_id},
            )
            await session.execute(
                text(
                    "INSERT INTO agents_skills "
                    "(id, organization_id, source, name, display_name, content, "
                    "active_version_id, created_at) "
                    "VALUES (:id, :org, 'organization', 'summary', 'Summary', "
                    "'Summarize the conversation.', :version, now())"
                ),
                {"id": skill_id, "org": org_id, "version": version_id},
            )
            await session.execute(
                text(
                    "INSERT INTO agents_skill_versions "
                    "(id, skill_id, version_number, name, display_name, content) "
                    "VALUES (:id, :skill, 1, 'summary', 'Summary', 'Summarize the conversation.')"
                ),
                {"id": version_id, "skill": skill_id},
            )
            channel_id = await _insert_chat_channel(
                session,
                organization_id=org_id,
                owner_id=user_id,
                name="History",
                channel_type=ChannelType.PUBLIC,
            )
            await _insert_organization_member(
                session, organization_id=org_id, user_id=user_id, role=OrganizationRole.ADMIN
            )
            await session.flush()
            conversation = AgentSession(
                organization_id=org_id,
                agent_id=agent_id,
                user_id=user_id,
                kind=AgentSessionKind.DIRECT,
            )
            root_id = await _insert_chat_message(
                session,
                channel_id=channel_id,
                sender_id=user_id,
                sender_type=SenderType.USER,
                content="Please summarize.",
            )
            session.add(conversation)
            await session.flush()
            reply = AgentMessage(
                session_id=conversation.id,
                role=AgentMessageRole.ASSISTANT,
                content="Session answer",
                thinking=[{"content": "Reasoning"}],
            )
            chat_reply_id = await _insert_chat_message(
                session,
                channel_id=channel_id,
                sender_id=agent_id,
                sender_type=SenderType.AGENT,
                root_id=root_id,
                content="Thread answer",
            )
            run = AgentRunLog(
                organization_id=org_id,
                agent_id=agent_id,
                user_id=user_id,
                session_id=conversation.id,
                model="fixture",
            )
            session.add_all([reply, run])
            await session.flush()
            session.add(ChatReaction(message_id=chat_reply_id, user_id=user_id, emoji="ack"))
            await session.execute(
                text(
                    "INSERT INTO agents_skill_drafts "
                    "(id, organization_id, owner_id, kind, target_skill_id, "
                    "content, evidence_message_ids) VALUES "
                    "(:id, :org, :user, 'edit', :skill, 'Draft body', CAST(:evidence AS jsonb))"
                ),
                {
                    "id": generate_id(),
                    "org": org_id,
                    "user": user_id,
                    "skill": skill_id,
                    "evidence": dumps_str([str(reply.id)]),
                },
            )
            for target, message_id in (
                ("agents_message_id", reply.id),
                ("chat_message_id", chat_reply_id),
            ):
                await session.execute(
                    text(
                        f"INSERT INTO agents_message_feedback (id, {target}, user_id, rating, "
                        "comment, created_at) VALUES (:id, :message, :user, 'down', :comment, now())"
                    ),
                    {
                        "id": generate_id(),
                        "message": message_id,
                        "user": user_id,
                        "comment": "A dedicated rating",
                    },
                )
            await session.commit()

            projections = {
                "agents_agents": "id, name, enabled_skills",
                "agents_sessions": "*",
                "agents_messages": "*",
                "agents_skills": "id, name, content, active_version_id, latest_version_number",
                "agents_skill_versions": "id, skill_id, content, version_number",
                "agents_skill_drafts": (
                    "id, target_skill_id, content, evidence_message_ids, status, is_deleted"
                ),
                "agents_run_logs": "*",
                "chat_channels": "*",
                "chat_messages": "*",
                "chat_reactions": "*",
            }
            before = {
                table: (await _query(f"SELECT {columns} FROM {table} ORDER BY 1"))
                for table, columns in projections.items()
            }
            assert (await _query("SELECT count(*) FROM agents_message_feedback")) == [(2,)]
            await _migrate_to("098")
            assert (await _query("SELECT to_regclass('agents_message_feedback')")) == [(None,)]
            assert {
                table: (await _query(f"SELECT {columns} FROM {table} ORDER BY 1"))
                for table, columns in projections.items()
            } == before
            assert (await _query("SELECT count(*) FROM agents_skill_invocations")) == [(0,)]

            config = Config(str(ALEMBIC_INI_PATH))
            config.attributes["configure_logger"] = False
            await _run_alembic(config, command.downgrade, "097")
            assert (await _query("SELECT count(*) FROM agents_message_feedback")) == [(0,)]
            assert {
                table: (await _query(f"SELECT {columns} FROM {table} ORDER BY 1"))
                for table, columns in projections.items()
            } == before
            await _migrate_to("098")
            assert (await _query("SELECT to_regclass('agents_message_feedback')")) == [(None,)]

            # The history readers are head code, so they read a head schema.
            await _migrate_to("head")

            @asynccontextmanager
            async def open_history():
                async with AsyncSession(engine) as history:
                    yield history

            for module in (sessions, threads):
                monkeypatch.setattr(module, "open_session", open_history)
                monkeypatch.setattr(module, "current_user_id", lambda: user_id)
                monkeypatch.setattr(module, "resolve_organization_id", lambda _: org_id)
            sender = SimpleNamespace(
                resolve_many=AsyncMock(
                    return_value={
                        agent_id: SimpleNamespace(display_name="Assistant", avatar_url=None)
                    }
                )
            )
            for module in (messages, threads):
                monkeypatch.setattr(module, "SenderResolver", lambda _: sender)

            history = await sessions.SessionsHandlers().list_messages(
                ListMessagesRequest(organization_id=str(org_id), session_id=str(conversation.id)),
                None,
            )
            assert [message.content for message in history.messages] == ["Session answer"]
            assert "Reasoning" in history.messages[0].thinking_json
            thread = await threads.ThreadHandlers().get_thread_messages(
                GetThreadMessagesRequest(
                    organization_id=str(org_id),
                    channel_id=str(channel_id),
                    root_message_id=str(root_id),
                ),
                None,
            )
            assert [message.content for message in thread.messages] == ["Thread answer"]
            chat_reply = await session.get(ChatMessage, chat_reply_id)
            assert chat_reply is not None
            enriched = await messages.MessageHandlers._enrich_messages(
                None,
                session,
                [chat_reply],
                user_id,
                org_id,
                ChatAccessChecker(session),
            )
            assert enriched[0].content == "Thread answer"
            assert enriched[0].reactions[0].emoji == "ack"
            assert enriched[0].reactions[0].count == 1
            assert enriched[0].reactions[0].current_user_reacted
            await session.rollback()
    finally:
        await engine.dispose()
