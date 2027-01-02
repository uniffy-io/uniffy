"""Thread replies: which rows count, who is recorded on them, and what reading them costs."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import pytest
from uniffy_proto.chat.v1.chat_pb import GetThreadMessagesRequest, GetThreadRequest

from uniffy.core.models.chat.message import ChatMessage, SenderType
from uniffy.core.models.chat.thread import ChatThread, ChatThreadStats
from uniffy.core.models.chat.thread_follow import ChatThreadFollow
from uniffy.core.types import generate_id
from uniffy.domains.chat.threads import handlers as thread_handlers
from uniffy.domains.chat.threads.operations import ChatThreadOperations
from uniffy.domains.chat.threads.replies import counts_as_thread_reply, record_thread_reply

CHANNEL = generate_id()
ROOT = generate_id()
AUTHOR = generate_id()
NOW = datetime.now(UTC)


def _message(sender_type: SenderType, *, kind: str | None = None, root_id=ROOT) -> ChatMessage:
    return ChatMessage(
        channel_id=CHANNEL,
        sender_id=generate_id(),
        sender_type=sender_type,
        content="",
        root_id=root_id,
        message_metadata={"kind": kind} if kind else None,
    )


def _session(*, thread: ChatThread | None) -> MagicMock:
    result = MagicMock()
    result.scalar_one_or_none = MagicMock(return_value=thread)
    session = MagicMock()
    session.execute = AsyncMock(return_value=result)
    session.flush = AsyncMock()
    session.add = MagicMock()
    return session


def _added(session: MagicMock, model_type: type) -> list:
    return [c.args[0] for c in session.add.call_args_list if isinstance(c.args[0], model_type)]


class TestCountsAsThreadReply:
    def test_channel_message_never_counts(self) -> None:
        assert not counts_as_thread_reply(_message(SenderType.USER, root_id=None))

    def test_user_reply_counts(self) -> None:
        assert counts_as_thread_reply(_message(SenderType.USER))

    def test_agent_answer_counts(self) -> None:
        assert counts_as_thread_reply(_message(SenderType.AGENT, kind="final"))

    def test_agent_error_and_skill_draft_count(self) -> None:
        assert counts_as_thread_reply(_message(SenderType.AGENT, kind="agent_error"))
        assert counts_as_thread_reply(_message(SenderType.AGENT, kind="skill_draft"))

    def test_agent_tool_steps_and_summaries_do_not_count(self) -> None:
        for kind in ("tool_call", "tool_result", "summary"):
            assert not counts_as_thread_reply(_message(SenderType.AGENT, kind=kind))

    def test_agent_row_without_a_kind_does_not_count(self) -> None:
        assert not counts_as_thread_reply(_message(SenderType.AGENT))


class TestRecordThreadReply:
    async def test_agent_reply_writes_no_follow(self) -> None:
        session = _session(
            thread=ChatThread(root_message_id=ROOT, channel_id=CHANNEL, root_sender_id=AUTHOR)
        )

        await record_thread_reply(
            session,
            root_message_id=ROOT,
            channel_id=CHANNEL,
            sender_type=SenderType.AGENT,
            sender_id=generate_id(),
            at=NOW,
        )

        # Thread lookup, counter bump, participant upsert - and no follow.
        assert session.execute.await_count == 3

    async def test_user_reply_follows_the_thread(self) -> None:
        session = _session(
            thread=ChatThread(root_message_id=ROOT, channel_id=CHANNEL, root_sender_id=AUTHOR)
        )

        await record_thread_reply(
            session,
            root_message_id=ROOT,
            channel_id=CHANNEL,
            sender_type=SenderType.USER,
            sender_id=generate_id(),
            at=NOW,
        )

        assert session.execute.await_count == 4

    async def test_first_reply_creates_the_thread_and_its_counter(self) -> None:
        session = _session(thread=None)
        session.execute.return_value.scalar_one.return_value = AUTHOR

        await record_thread_reply(
            session,
            root_message_id=ROOT,
            channel_id=CHANNEL,
            sender_type=SenderType.AGENT,
            sender_id=generate_id(),
            at=NOW,
        )

        # Agents reply without the root at hand, so its sender is read from the message.
        [thread] = _added(session, ChatThread)
        assert thread.root_sender_id == AUTHOR
        stats = _added(session, ChatThreadStats)
        assert [(s.reply_count, s.last_reply_at) for s in stats] == [(1, NOW)]

    async def test_root_author_auto_follows_only_on_a_human_root(self) -> None:
        agent_root = ChatMessage(
            channel_id=CHANNEL,
            sender_id=generate_id(),
            sender_type=SenderType.AGENT,
            content="",
        )
        session = _session(thread=None)

        await record_thread_reply(
            session,
            root_message_id=ROOT,
            channel_id=CHANNEL,
            sender_type=SenderType.USER,
            sender_id=generate_id(),
            at=NOW,
            root_message=agent_root,
        )

        assert _added(session, ChatThreadFollow) == []

    async def test_human_root_author_is_auto_followed(self) -> None:
        author = generate_id()
        human_root = ChatMessage(
            channel_id=CHANNEL,
            sender_id=author,
            sender_type=SenderType.USER,
            content="",
        )
        session = _session(thread=None)

        await record_thread_reply(
            session,
            root_message_id=ROOT,
            channel_id=CHANNEL,
            sender_type=SenderType.USER,
            sender_id=generate_id(),
            at=NOW,
            root_message=human_root,
        )

        assert [f.user_id for f in _added(session, ChatThreadFollow)] == [author]


class TestReadingAThread:
    """Reactions of everything a thread read returns come from one query."""

    @staticmethod
    def _reader(monkeypatch: pytest.MonkeyPatch, reacted: UUID, viewer: UUID) -> MagicMock:
        session = MagicMock()
        session.__aenter__ = AsyncMock(return_value=session)
        session.__aexit__ = AsyncMock(return_value=False)
        session.execute = AsyncMock(
            return_value=MagicMock(
                all=MagicMock(
                    return_value=[
                        SimpleNamespace(
                            message_id=reacted,
                            emoji="eyes",
                            count=2,
                            current_user_reacted=True,
                            user_ids=[viewer, AUTHOR],
                        )
                    ]
                )
            )
        )
        sender = SimpleNamespace(display_name="Ada", avatar_url="")
        senders = SimpleNamespace(
            resolve_one=AsyncMock(return_value=sender), resolve_many=AsyncMock(return_value={})
        )
        monkeypatch.setattr(thread_handlers, "open_session", lambda: session)
        monkeypatch.setattr(thread_handlers, "current_user_id", lambda: viewer)
        monkeypatch.setattr(thread_handlers, "resolve_organization_id", UUID)
        monkeypatch.setattr(thread_handlers, "SenderResolver", lambda _: senders)
        monkeypatch.setattr(
            thread_handlers, "read_response_skill_attributions", AsyncMock(return_value={})
        )
        return session

    @staticmethod
    def _assert_reacted(message, viewer: UUID) -> None:
        [group] = message.reactions
        assert (group.emoji, group.count, group.current_user_reacted) == ("eyes", 2, True)
        assert list(group.user_ids) == [str(viewer), str(AUTHOR)]

    async def test_a_page_of_replies_carries_reactions(self, monkeypatch) -> None:
        viewer = generate_id()
        replies = [_message(SenderType.USER) for _ in range(50)]
        session = self._reader(monkeypatch, replies[7].id, viewer)
        monkeypatch.setattr(
            ChatThreadOperations, "get_thread_messages", AsyncMock(return_value=(replies, False))
        )

        page = await thread_handlers.ThreadHandlers().get_thread_messages(
            GetThreadMessagesRequest(
                organization_id=str(generate_id()),
                channel_id=str(CHANNEL),
                root_message_id=str(ROOT),
            ),
            MagicMock(),
        )

        self._assert_reacted(page.messages[7], viewer)
        assert [message.id for message in page.messages if message.reactions] == [str(replies[7].id)]
        assert session.execute.await_count == 1

    async def test_the_root_message_carries_reactions(self, monkeypatch) -> None:
        viewer = generate_id()
        root = _message(SenderType.USER, root_id=None)
        session = self._reader(monkeypatch, root.id, viewer)
        monkeypatch.setattr(
            ChatThreadOperations,
            "get_thread",
            AsyncMock(return_value=(root, None, [], 0, False)),
        )

        thread = await thread_handlers.ThreadHandlers().get_thread(
            GetThreadRequest(
                organization_id=str(generate_id()),
                channel_id=str(CHANNEL),
                root_message_id=str(root.id),
            ),
            MagicMock(),
        )

        self._assert_reacted(thread.root_message, viewer)
        assert session.execute.await_count == 1
