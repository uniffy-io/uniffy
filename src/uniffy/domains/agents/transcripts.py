"""Take an erased person out of what agents were told about them in other people's sessions."""

import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, Text, and_, cast, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.content.references import MENTION_PATTERN
from uniffy.core.models.agents.agent import Agent
from uniffy.core.models.agents.memory import AgentMemory, MemoryScope
from uniffy.core.models.agents.message import AgentMessage, AgentMessageRole
from uniffy.core.models.agents.session import AgentSession
from uniffy.core.models.chat.message import ChatMessage, ChatMessageMetadataKind, SenderType
from uniffy.core.models.login.user import User
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType
from uniffy.core.users.erasure import ERASED_DISPLAY_NAME
from uniffy.core.users.relabel import relabel_text
from uniffy.domains.agents.cache import invalidate_memory_index
from uniffy.domains.agents.memories.scope import MemoryScopeRef
from uniffy.domains.agents.tools.builtin.calendar import find_time, get_free_busy
from uniffy.domains.agents.tools.builtin.people import get_person, list_members
from uniffy.domains.agents.tools.builtin.search import search_query
from uniffy.domains.agents.tools.registry import from_api_name
from uniffy.infrastructure.database.session import allow_long_statements

_BATCH_SIZE = 200
_DESCRIPTION_LENGTH = 255
# These answer with names alone, so only the user ids in the call say whose names they are.
_AVAILABILITY_TOOLS = frozenset({get_free_busy.name, find_time.name})
_LOOKUP_TOOLS = frozenset({list_members.name, get_person.name, search_query.name})

# A list entry or a profile that opens with a person's mention goes on with facts about them.
_ENTRY_START = re.compile(r"^\s*- (?:\[[A-Z_]+\] )?$")
_PROFILE_START = "Person: "


@dataclass(frozen=True, slots=True)
class ErasedPerson:
    user_id: UUID
    full_name: str
    username: str
    email: str

    @property
    def urn(self) -> str:
        return build_content_urn(ContentType.USER, self.user_id)

    def written(self, text: str) -> str:
        """Text a person or a model wrote: the mention labels and the exact address."""
        return _replace_whole(relabel_text(text, self.urn), [self.email])

    def answered(self, text: str, *, names_them: bool = False) -> str:
        """What a tool answered. ``names_them`` says the call asked for this person by id and
        the answer repeats bare names.
        """
        lines = self.written(text).split("\n")
        profile = _opening_mention(lines[0], self.urn)
        if profile is not None and lines[0][: profile.start()] == _PROFILE_START:
            return lines[0][: profile.end()]
        for index, line in enumerate(lines):
            entry = _opening_mention(line, self.urn)
            if entry is not None and _ENTRY_START.match(line[: entry.start()]):
                lines[index] = line[: entry.end()]
        answer = "\n".join(lines)
        return _replace_whole(answer, [self.full_name]) if names_them else answer

    def asked(self, value: Any, *, about_them: bool) -> Any:
        """The arguments of a call; a lookup that found the person was asked for them by name."""
        if isinstance(value, str):
            written = self.written(value)
            return (
                _replace_whole(written, [self.full_name, self.username]) if about_them else written
            )
        if isinstance(value, list):
            return [self.asked(item, about_them=about_them) for item in value]
        if isinstance(value, dict):
            return {key: self.asked(item, about_them=about_them) for key, item in value.items()}
        return value


def _opening_mention(line: str, urn: str) -> re.Match[str] | None:
    mention = MENTION_PATTERN.search(line)
    return mention if mention is not None and mention.group(2) == urn else None


def _replace_whole(text: str, known: Iterable[str]) -> str:
    """Not inside a longer word or address, whichever case it was typed in."""
    values = [re.escape(value) for value in known if value]
    if not values:
        return text
    return re.sub(
        rf"(?<![\w.+-])(?:{'|'.join(values)})(?![\w-]|\.\w)",
        ERASED_DISPLAY_NAME,
        text,
        flags=re.IGNORECASE,
    )


class TranscriptRedaction:
    """Commits per batch, and a repeated run changes nothing new."""

    def __init__(self, session: AsyncSession, organization_id: UUID, user_id: UUID) -> None:
        self._session = session
        self._organization_id = organization_id
        self._user_id = user_id

    async def run(self) -> None:
        account = await self._session.get(User, self._user_id)
        if account is None:
            return
        person = ErasedPerson(
            user_id=self._user_id,
            full_name=(account.full_name or "").strip(),
            username=account.username,
            email=account.email,
        )
        await self._redact_sessions(person)
        await self._redact_conversations(person)
        await self._redact_memories(person)

    async def _redact_sessions(self, person: ErasedPerson) -> None:
        after: UUID | None = None
        while True:
            page = select(AgentSession.id).where(
                AgentSession.organization_id == self._organization_id
            )
            if after is not None:
                page = page.where(AgentSession.id > after)
            session_ids = (
                await self._session.scalars(page.order_by(AgentSession.id).limit(_BATCH_SIZE))
            ).all()
            if not session_ids:
                return
            await self._redact_messages(person, session_ids)
            after = session_ids[-1]

    async def _redact_messages(self, person: ErasedPerson, session_ids: Sequence[UUID]) -> None:
        in_sessions = AgentMessage.session_id.in_(session_ids)
        mentions_them = _mentions(
            person,
            AgentMessage.content,
            AgentMessage.previous_content,
            AgentMessage.tool_result,
            cast(AgentMessage.tool_args, Text),
            cast(AgentMessage.thinking, Text),
        )
        after: UUID | None = None
        while True:
            await allow_long_statements(self._session)
            page = select(AgentMessage).where(in_sessions, mentions_them)
            if after is not None:
                page = page.where(AgentMessage.id > after)
            found = (
                await self._session.scalars(
                    page
                    .order_by(AgentMessage.id)
                    .limit(_BATCH_SIZE)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
            ).all()
            if not found:
                await self._session.commit()
                return
            after = found[-1].id
            about_them = {
                message.tool_call_id
                for message in found
                if message.tool_call_id and _names_people(message.tool_name)
            }
            # The call and its answer are two messages, and only one of them may name the person.
            calls = (
                await self._session.scalars(
                    select(AgentMessage)
                    .where(in_sessions, AgentMessage.tool_call_id.in_(about_them))
                    .with_for_update()
                )
            ).all()
            for message in {message.id: message for message in (*found, *calls)}.values():
                _redact_message(person, message, about_them=message.tool_call_id in about_them)
            await self._session.commit()

    async def _redact_conversations(self, person: ErasedPerson) -> None:
        """In chat an agent's tool calls live in the metadata of its own messages."""
        from_agents = and_(
            ChatMessage.sender_type == SenderType.AGENT,
            ChatMessage.sender_id.in_(
                select(Agent.id).where(Agent.organization_id == self._organization_id)
            ),
        )
        call_id = ChatMessage.message_metadata["tool_call_id"].astext
        mentions_them = _mentions(person, cast(ChatMessage.message_metadata, Text))
        after: UUID | None = None
        while True:
            await allow_long_statements(self._session)
            page = select(ChatMessage).where(from_agents, mentions_them)
            if after is not None:
                page = page.where(ChatMessage.id > after)
            found = (
                await self._session.scalars(
                    page
                    .order_by(ChatMessage.id)
                    .limit(_BATCH_SIZE)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
            ).all()
            if not found:
                await self._session.commit()
                return
            after = found[-1].id
            about_them = {
                metadata["tool_call_id"]
                for metadata in (message.message_metadata or {} for message in found)
                if metadata.get("tool_call_id") and _names_people(metadata.get("tool_name"))
            }
            calls = (
                await self._session.scalars(
                    select(ChatMessage)
                    .where(
                        ChatMessage.channel_id.in_({message.channel_id for message in found}),
                        from_agents,
                        call_id.in_(about_them),
                    )
                    .with_for_update()
                )
            ).all()
            for message in {message.id: message for message in (*found, *calls)}.values():
                _redact_chat_message(person, message, about_them)
            await self._session.commit()

    async def _redact_memories(self, person: ErasedPerson) -> None:
        after: UUID | None = None
        while True:
            page = select(AgentMemory).where(
                AgentMemory.organization_id == self._organization_id,
                _mentions(person, AgentMemory.description, AgentMemory.content),
            )
            if after is not None:
                page = page.where(AgentMemory.id > after)
            memories = (
                await self._session.scalars(
                    page
                    .order_by(AgentMemory.id)
                    .limit(_BATCH_SIZE)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
            ).all()
            if not memories:
                await self._session.commit()
                return
            after = memories[-1].id
            scopes = {_scope_of(memory) for memory in memories}
            for memory in memories:
                memory.description = person.written(memory.description)[:_DESCRIPTION_LENGTH]
                memory.content = person.written(memory.content)
            await self._session.commit()
            for scope in scopes:
                await invalidate_memory_index(self._organization_id, scope)


def _mentions(person: ErasedPerson, *columns: Any) -> ColumnElement[bool]:
    return or_(
        *(column.contains(str(person.user_id), autoescape=True) for column in columns),
        *(column.icontains(person.email, autoescape=True) for column in columns),
    )


def _names_people(tool_name: str | None) -> bool:
    return from_api_name(tool_name or "") in _AVAILABILITY_TOOLS | _LOOKUP_TOOLS


def _answers_with_names(tool_name: str | None) -> bool:
    return from_api_name(tool_name or "") in _AVAILABILITY_TOOLS


def _redact_message(person: ErasedPerson, message: AgentMessage, *, about_them: bool) -> None:
    names_them = about_them and _answers_with_names(message.tool_name)
    answered = message.role == AgentMessageRole.TOOL
    if message.content:
        message.content = (
            person.answered(message.content, names_them=names_them)
            if answered
            else person.written(message.content)
        )
    if message.previous_content:
        message.previous_content = person.written(message.previous_content)
    if message.tool_result:
        message.tool_result = person.answered(message.tool_result, names_them=names_them)
    if message.tool_args:
        message.tool_args = person.asked(message.tool_args, about_them=about_them)
    if message.thinking:
        message.thinking = person.asked(message.thinking, about_them=False)


def _redact_chat_message(
    person: ErasedPerson, message: ChatMessage, calls_about_them: set[str]
) -> None:
    metadata = message.message_metadata or {}
    about_them = metadata.get("tool_call_id") in calls_about_them
    names_them = about_them and _answers_with_names(metadata.get("tool_name"))
    redacted = {key: person.asked(value, about_them=False) for key, value in metadata.items()}
    if tool_args := metadata.get("tool_args"):
        redacted["tool_args"] = person.asked(tool_args, about_them=about_them)
    if isinstance(metadata.get("tool_result"), str):
        redacted["tool_result"] = person.answered(metadata["tool_result"], names_them=names_them)
    if redacted != metadata:
        message.message_metadata = redacted
    if metadata.get("kind") == ChatMessageMetadataKind.TOOL_RESULT and message.content:
        message.content = person.answered(message.content, names_them=names_them)


def _scope_of(memory: AgentMemory) -> MemoryScopeRef:
    subject_id = {
        MemoryScope.USER: memory.user_id,
        MemoryScope.CHANNEL: memory.channel_id,
        MemoryScope.SESSION: memory.session_id,
        MemoryScope.ORG: None,
    }[MemoryScope(memory.scope)]
    return MemoryScopeRef(MemoryScope(memory.scope), subject_id, memory.agent_id)
