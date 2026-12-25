"""A conversation's title names its participants, and every copy of it outlives the account."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import delete, select, update

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.models.audit.event import AuditEvent, AuditResourceType
from uniffy.core.models.calls.call import Call, CallParticipant, CallType
from uniffy.core.models.chat.channel import ChannelType, ChatChannel
from uniffy.core.models.chat.channel_member import ChannelRole
from uniffy.core.models.login.user import User
from uniffy.core.models.notifications.email_delivery import (
    NotificationEmailDelivery,
    NotificationEmailStatus,
)
from uniffy.core.models.notifications.notification import Notification
from uniffy.core.search import SEARCH_INDEXER_CTX_KEY
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType, NotificationType, generate_id
from uniffy.core.users.erasure import ERASED_DISPLAY_NAME
from uniffy.domains.calls.jobs.history import flush_call_history
from uniffy.domains.chat.messages.operations import ChatMessageOperations
from uniffy.tests.integration.access.test_account_erasure_chat import (
    _MEMBER_NAME,
    _PEER_NAME,
    _channel,
    _erase,
    _message,
)
from uniffy.tests.integration.access.test_account_erasure_chat import chat as chat

pytestmark = pytest.mark.asyncio(loop_scope="session")

_OWNER_NAME = "Owner Tester"
_DIRECT_TITLE = f"{_MEMBER_NAME}, {_PEER_NAME}"
_GROUP_TITLE = f"{_MEMBER_NAME}, {_OWNER_NAME}, {_PEER_NAME}"
_REMAINING_TITLE = f"{_OWNER_NAME}, {_PEER_NAME}"


@pytest_asyncio.fixture(autouse=True, loop_scope="session")
async def no_deliveries_left(session, access) -> AsyncIterator[None]:
    yield
    await session.rollback()
    await session.execute(
        delete(NotificationEmailDelivery).where(
            NotificationEmailDelivery.organization_id.in_(access.org_ids)
        )
    )
    await session.commit()


async def _call(
    session, access, channel: ChatChannel, title: str, call_type: CallType = CallType.DIRECT
) -> UUID:
    """Ended and projected, so nothing but the erasure has a reason to touch it."""
    ended = datetime.now(UTC) - timedelta(days=1)
    call = Call(
        organization_id=access.org_id,
        channel_id=channel.id,
        call_type=call_type,
        initiator_user_id=access.peer_id,
        host_user_id=access.peer_id,
        livekit_room_name=f"erasure-{generate_id().hex}",
        title=title,
        ended_at=ended,
        search_pending=False,
    )
    session.add(call)
    await session.commit()
    return call.id


async def _notice(session, access, channel: ChatChannel, title: str, channel_type: str) -> UUID:
    """A colleague's mention of another colleague, in the app and by mail."""
    event_id = generate_id()
    shared = {
        "event_id": event_id,
        "organization_id": access.org_id,
        "user_id": access.owner_id,
        "actor_id": access.peer_id,
        "notification_type": NotificationType.CHAT_MENTION,
        "title": f"Mentioned you in #{title}",
        "source_urn": build_content_urn(ContentType.CHAT, channel.id),
        "notification_metadata": {
            "channel_id": str(channel.id),
            "channel_name": title,
            "channel_type": channel_type,
        },
    }
    session.add_all([
        Notification(**shared),
        NotificationEmailDelivery(
            **shared,
            frequency="instant",
            status=NotificationEmailStatus.SENT,
            scheduled_for=datetime.now(UTC),
        ),
    ])
    await session.commit()
    return event_id


async def _audited(session, access, channel: ChatChannel, action: Action, **details: str) -> UUID:
    event = await write_audit_event(
        session,
        organization_id=access.org_id,
        actor_user_id=access.peer_id,
        action=action,
        resource_type=AuditResourceType.CHAT,
        resource_id=channel.id,
        details=details,
    )
    await session.commit()
    assert event is not None
    return event.id


async def _call_title(session, call_id: UUID) -> tuple[str, bool]:
    row = (
        await session.execute(select(Call.title, Call.search_pending).where(Call.id == call_id))
    ).one()
    return row.title, row.search_pending


async def _notice_titles(session, event_id: UUID) -> set[tuple[str, str]]:
    """What the app and the mail show, and the conversation name their metadata carries."""
    found = set()
    for model in (Notification, NotificationEmailDelivery):
        row = (
            await session.execute(
                select(model.title, model.notification_metadata).where(model.event_id == event_id)
            )
        ).one()
        found.add((row.title, row.notification_metadata["channel_name"]))
    return found


async def _details(session, event_id: UUID) -> dict:
    return (
        await session.execute(select(AuditEvent.details).where(AuditEvent.id == event_id))
    ).scalar_one()


async def _direct(session, access) -> ChatChannel:
    return await _channel(
        session,
        access,
        owner_id=access.member_id,
        members={access.member_id: ChannelRole.OWNER, access.peer_id: ChannelRole.MEMBER},
        channel_type=ChannelType.DIRECT,
        name=_DIRECT_TITLE,
    )


class TestCopiedTitles:
    async def test_every_copy_takes_the_title_the_conversation_has_now(
        self, session, access, chat
    ) -> None:
        direct = await _direct(session, access)
        call = await _call(session, access, direct, _DIRECT_TITLE)
        notice = await _notice(session, access, direct, _DIRECT_TITLE, "DIRECT")
        created = await _audited(
            session,
            access,
            direct,
            Action.CHAT_CHANNEL_CREATED,
            name=_DIRECT_TITLE,
            channel_type="DIRECT",
        )
        archived = await _audited(
            session, access, direct, Action.CHAT_CHANNEL_ARCHIVED, name=_DIRECT_TITLE
        )

        await _erase(session, access, chat)

        title = f"{ERASED_DISPLAY_NAME}, {_PEER_NAME}"
        assert await _call_title(session, call) == (title, True)
        assert await _notice_titles(session, notice) == {(f"Mentioned you in #{title}", title)}
        assert await _details(session, created) == {"channel_type": "DIRECT"}
        assert await _details(session, archived) == {}

    async def test_a_group_the_person_left_long_ago_loses_the_name_too(
        self, session, access, chat
    ) -> None:
        """Leaving renamed the group and left no trace of them but the older copies."""
        group = await _channel(
            session,
            access,
            owner_id=access.owner_id,
            members={access.owner_id: ChannelRole.OWNER, access.peer_id: ChannelRole.MEMBER},
            channel_type=ChannelType.GROUP_DM,
            name=_REMAINING_TITLE,
        )
        call = await _call(session, access, group, _GROUP_TITLE, CallType.GROUP_DM)
        notice = await _notice(session, access, group, _GROUP_TITLE, "GROUP_DM")
        created = await _audited(
            session,
            access,
            group,
            Action.CHAT_CHANNEL_CREATED,
            name=_GROUP_TITLE,
            channel_type="GROUP_DM",
        )

        await _erase(session, access, chat)

        assert await _call_title(session, call) == (_REMAINING_TITLE, True)
        assert await _notice_titles(session, notice) == {
            (f"Mentioned you in #{_REMAINING_TITLE}", _REMAINING_TITLE)
        }
        assert await _details(session, created) == {"channel_type": "GROUP_DM"}

    async def test_a_name_the_person_no_longer_used_goes_with_the_rest(
        self, session, access, chat
    ) -> None:
        direct = await _direct(session, access)
        earlier = f"Earlier Surname, {_PEER_NAME}"
        call = await _call(session, access, direct, earlier)
        notice = await _notice(session, access, direct, earlier, "DIRECT")

        await _erase(session, access, chat)

        title = f"{ERASED_DISPLAY_NAME}, {_PEER_NAME}"
        assert await _call_title(session, call) == (title, True)
        assert await _notice_titles(session, notice) == {(f"Mentioned you in #{title}", title)}

    async def test_a_group_that_became_a_channel_keeps_its_own_name_to_itself(
        self, session, access, chat
    ) -> None:
        """Someone who left the group still reads the old notification."""
        converted = await _channel(
            session,
            access,
            owner_id=access.peer_id,
            members={access.peer_id: ChannelRole.OWNER, access.member_id: ChannelRole.MEMBER},
            name="Launch crew",
        )
        call = await _call(session, access, converted, _GROUP_TITLE, CallType.GROUP_DM)
        notice = await _notice(session, access, converted, _GROUP_TITLE, "GROUP_DM")
        created = await _audited(
            session,
            access,
            converted,
            Action.CHAT_CHANNEL_CREATED,
            name=_GROUP_TITLE,
            channel_type="GROUP_DM",
        )
        renamed = await _audited(
            session,
            access,
            converted,
            Action.CHAT_CHANNEL_UPDATED,
            name="Launch crew",
            channel_type="PRIVATE",
            converted_from="GROUP_DM",
        )

        await _erase(session, access, chat)

        title = _GROUP_TITLE.replace(_MEMBER_NAME, ERASED_DISPLAY_NAME)
        assert title != _GROUP_TITLE
        assert await _call_title(session, call) == (title, True)
        assert await _notice_titles(session, notice) == {(f"Mentioned you in #{title}", title)}
        assert await _details(session, created) == {"channel_type": "GROUP_DM"}
        assert (await _details(session, renamed))["name"] == "Launch crew"

    async def test_a_conversation_that_is_gone_leaves_no_title_behind(
        self, session, access, chat
    ) -> None:
        direct = await _direct(session, access)
        notice = await _notice(session, access, direct, _DIRECT_TITLE, "DIRECT")
        deleted = await _audited(
            session,
            access,
            direct,
            Action.CHAT_CHANNEL_DELETED,
            name=_DIRECT_TITLE,
            channel_type="DIRECT",
        )
        archived = await _audited(
            session, access, direct, Action.CHAT_CHANNEL_ARCHIVED, name=_DIRECT_TITLE
        )
        # The counterpart was erased before, so nobody is left to keep the conversation for.
        await session.execute(
            update(User).where(User.id == access.peer_id).values(erased_at=datetime.now(UTC))
        )
        await session.commit()

        await _erase(session, access, chat)

        assert (
            await session.execute(select(ChatChannel.id).where(ChatChannel.id == direct.id))
        ).first() is None
        assert await _notice_titles(session, notice) == {
            (f"Mentioned you in #{ERASED_DISPLAY_NAME}", ERASED_DISPLAY_NAME)
        }
        assert await _details(session, deleted) == {"channel_type": "DIRECT"}
        assert await _details(session, archived) == {}

    async def test_what_only_looks_like_the_name_stays(self, session, access, chat) -> None:
        """Somebody else of the same name, a title somebody typed, and a channel."""
        others = await _channel(
            session,
            access,
            owner_id=access.owner_id,
            members={access.owner_id: ChannelRole.OWNER, access.peer_id: ChannelRole.MEMBER},
            channel_type=ChannelType.GROUP_DM,
            name=_GROUP_TITLE,
        )
        call = await _call(session, access, others, _GROUP_TITLE, CallType.GROUP_DM)
        notice = await _notice(session, access, others, _GROUP_TITLE, "GROUP_DM")
        created = await _audited(
            session,
            access,
            others,
            Action.CHAT_CHANNEL_CREATED,
            name=_GROUP_TITLE,
            channel_type="GROUP_DM",
        )
        direct = await _direct(session, access)
        typed = await _call(session, access, direct, "Budget review, second try")
        channel = await _channel(
            session,
            access,
            owner_id=access.peer_id,
            members={access.peer_id: ChannelRole.OWNER, access.member_id: ChannelRole.MEMBER},
            name=_MEMBER_NAME,
        )
        in_channel = await _call(session, access, channel, _MEMBER_NAME, CallType.CHANNEL)

        await _erase(session, access, chat)

        assert await _call_title(session, call) == (_GROUP_TITLE, False)
        assert await _notice_titles(session, notice) == {
            (f"Mentioned you in #{_GROUP_TITLE}", _GROUP_TITLE)
        }
        assert (await _details(session, created))["name"] == _GROUP_TITLE
        assert await _call_title(session, typed) == ("Budget review, second try", False)
        assert await _call_title(session, in_channel) == (_MEMBER_NAME, False)


class TestCalls:
    async def test_the_calls_search_document_follows_its_new_title(
        self, session, access, chat
    ) -> None:
        direct = await _direct(session, access)
        call_id = await _call(session, access, direct, _DIRECT_TITLE)
        await _erase(session, access, chat)

        # The history schedule, as the worker runs it.
        await flush_call_history({SEARCH_INDEXER_CTX_KEY: chat.indexer})

        document = chat.engine.indexed(ContentType.CALL, call_id)
        assert _MEMBER_NAME not in str(document)
        assert document["title"] == f"{ERASED_DISPLAY_NAME}, {_PEER_NAME}"

    async def test_attendance_stays_without_the_name_of_the_device(
        self, session, access, chat
    ) -> None:
        direct = await _direct(session, access)
        call_id = await _call(session, access, direct, _DIRECT_TITLE)
        session.add_all([
            CallParticipant(
                call_id=call_id,
                organization_id=access.org_id,
                user_id=user_id,
                device_id="d",
                identity=f"{user_id}:d",
                device_label="somebody's phone",
                left_at=datetime.now(UTC),
            )
            for user_id in (access.member_id, access.peer_id)
        ])
        await session.commit()

        await _erase(session, access, chat)

        labels = await session.execute(
            select(CallParticipant.user_id, CallParticipant.device_label).where(
                CallParticipant.call_id == call_id
            )
        )
        assert dict(labels.all()) == {
            access.member_id: None,
            access.peer_id: "somebody's phone",
        }


class TestQuotedMessages:
    async def test_a_preview_cut_inside_the_mention_loses_the_name(
        self, session, access, chat, monkeypatch
    ) -> None:
        """The preview keeps the label and only a part of the URN that says whose it is."""
        urn = build_content_urn(ContentType.USER, access.member_id)
        channel = await _channel(
            session,
            access,
            owner_id=access.peer_id,
            members={access.peer_id: ChannelRole.OWNER, access.owner_id: ChannelRole.MEMBER},
        )
        message = await _message(
            session,
            channel,
            access.peer_id,
            f"{'x' * 170} [[[{_MEMBER_NAME}|{urn}]]] tomorrow",
            mentioned_urns=[urn],
        )
        emitted = []

        async def _record(event) -> None:
            emitted.append(event)

        monkeypatch.setattr("uniffy.domains.chat.messages.notifications.emit_notification", _record)
        await ChatMessageOperations(
            session, storage=chat.storage, search_indexer=chat.indexer
        )._prepare_send_notifications(
            message,
            channel,
            access.peer_id,
            None,
            _PEER_NAME,
            [access.owner_id],
            mentioned_user_ids={access.owner_id},
        )
        [event] = emitted
        assert _MEMBER_NAME in event.body
        assert urn not in event.body
        session.add(
            Notification(
                organization_id=access.org_id,
                user_id=access.owner_id,
                actor_id=access.peer_id,
                notification_type=event.notification_type,
                title=event.title,
                body=event.body,
                source_urn=event.source_urn,
                notification_metadata=event.metadata,
            )
        )
        await session.commit()

        await _erase(session, access, chat)

        body = await session.scalar(
            select(Notification.body).where(Notification.organization_id == access.org_id)
        )
        assert body.startswith(f"{'x' * 170} [[[{ERASED_DISPLAY_NAME}|")
        assert len(body) == len(event.body)
