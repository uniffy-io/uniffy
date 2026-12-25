"""Take an erased person's name out of the calls they were part of."""

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import and_, case, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.calls import Call, CallParticipant, CallType
from uniffy.core.models.chat.channel import ChatChannel
from uniffy.core.users.erasure import ERASED_DISPLAY_NAME
from uniffy.domains.chat.access import PERSONAL_CHANNEL_TYPES
from uniffy.domains.chat.channels.naming import NAME_SEPARATOR, lists_name, without_name
from uniffy.infrastructure.database.session import allow_long_statements

_BATCH_SIZE = 500


async def retitle_conversation_calls(
    session: AsyncSession, organization_id: UUID, *, name: str, conversation_ids: Sequence[UUID]
) -> None:
    """A call in a conversation is titled with the names of whoever was in it at the start; one
    that names the person takes the title the conversation has now. A title somebody typed shares
    no name with that list and stays. In a group that became a channel only the person's entry
    changes, because the channel's own name is not for everyone who was in the group. The history
    schedule projects every changed call again.
    """
    shares_a_name = func.string_to_array(Call.title, NAME_SEPARATOR).op("&&")(
        func.string_to_array(ChatChannel.name, NAME_SEPARATOR)
    )
    title = case(
        (ChatChannel.channel_type.in_(PERSONAL_CHANNEL_TYPES), ChatChannel.name),
        else_=without_name(Call.title, name, ERASED_DISPLAY_NAME),
    )
    outdated = (
        select(Call.id, title.label("title"))
        .join(ChatChannel, ChatChannel.id == Call.channel_id)
        .where(
            Call.organization_id == organization_id,
            Call.call_type.in_((CallType.DIRECT, CallType.GROUP_DM)),
            Call.title != title,
            or_(
                lists_name(Call.title, name),
                and_(Call.channel_id.in_(conversation_ids), shares_a_name),
            ),
        )
        .limit(_BATCH_SIZE)
        .cte("outdated")
    )
    retitle = (
        update(Call)
        .where(Call.id == outdated.c.id)
        .values(title=outdated.c.title, search_pending=True)
        .execution_options(synchronize_session=False)
    )
    while True:
        await allow_long_statements(session)
        changed = (await session.execute(retitle)).rowcount
        await session.commit()
        if not changed:
            return


async def forget_call_devices(session: AsyncSession, organization_id: UUID, user_id: UUID) -> None:
    """Attendance stays as history; what the person called their device does not."""
    await session.execute(
        update(CallParticipant)
        .where(
            CallParticipant.organization_id == organization_id,
            CallParticipant.user_id == user_id,
            CallParticipant.device_label.is_not(None),
        )
        .values(device_label=None)
        .execution_options(synchronize_session=False)
    )
    await session.commit()
