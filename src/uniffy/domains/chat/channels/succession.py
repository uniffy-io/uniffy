"""Hand a departed owner's channel to someone who is already in it."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import ColumnElement, Select, and_, case, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.chat.channel import ChannelType, ChatChannel, ChatChannelStats
from uniffy.core.models.chat.channel_member import ChannelRole, ChatChannelMember
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.types import SubjectType
from uniffy.domains.permissions.succession import SUCCESSION_NOTE

_ROLE_RANK = case(
    (ChatChannelMember.role == ChannelRole.OWNER, 2),
    (ChatChannelMember.role == ChannelRole.ADMIN, 1),
    else_=0,
)


def _other_members(
    channel: ChatChannel, departed_id: UUID, *account: ColumnElement[bool]
) -> Select[tuple[UUID]]:
    """Other people in the channel who still belong to its organization."""
    return (
        select(ChatChannelMember.subject_id)
        .join(
            OrganizationMember,
            and_(
                OrganizationMember.user_id == ChatChannelMember.subject_id,
                OrganizationMember.organization_id == channel.organization_id,
                OrganizationMember.is_active.is_(True),
            ),
        )
        .join(User, and_(User.id == ChatChannelMember.subject_id, *account))
        .where(
            ChatChannelMember.channel_id == channel.id,
            ChatChannelMember.subject_type == SubjectType.USER,
            ChatChannelMember.subject_id != departed_id,
        )
    )


async def has_another_person(
    session: AsyncSession,
    channel: ChatChannel,
    departed_id: UUID,
) -> bool:
    """An inactive account can still be restored or reactivated and come back to the channel;
    an erased one, or a member removed from the organization, cannot.
    """
    remaining = _other_members(channel, departed_id, User.erased_at.is_(None)).limit(1)
    return (await session.execute(remaining)).first() is not None


async def pick_channel_successor(
    session: AsyncSession,
    channel: ChatChannel,
    departed_owner_id: UUID,
) -> UUID | None:
    """None means no active account is left to own the channel, not that nobody is in it."""
    member_id = (
        await session.execute(
            _other_members(channel, departed_owner_id, User.is_active.is_(True))
            .order_by(_ROLE_RANK.desc(), ChatChannelMember.joined_at, ChatChannelMember.subject_id)
            .limit(1)
        )
    ).scalar_one_or_none()
    if member_id is not None or channel.channel_type != ChannelType.PUBLIC:
        return member_id
    # A public channel is open to the organization, so its owner already reaches it.
    return (
        await session.execute(
            select(OrganizationMember.user_id)
            .join(User, and_(User.id == OrganizationMember.user_id, User.is_active.is_(True)))
            .where(
                OrganizationMember.organization_id == channel.organization_id,
                OrganizationMember.role == OrganizationRole.OWNER,
                OrganizationMember.is_active.is_(True),
                OrganizationMember.user_id != departed_owner_id,
            )
            .order_by(OrganizationMember.joined_at, OrganizationMember.id)
            .limit(1)
        )
    ).scalar_one_or_none()


async def stage_channel_succession(
    session: AsyncSession,
    channel: ChatChannel,
    *,
    departed_owner_id: UUID,
    successor_id: UUID,
) -> None:
    """Expects the channel row locked by the caller, and a successor from the picker above."""
    membership = (
        await session.execute(
            select(ChatChannelMember)
            .where(
                ChatChannelMember.channel_id == channel.id,
                ChatChannelMember.subject_type == SubjectType.USER,
                ChatChannelMember.subject_id == successor_id,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    previous_role = membership.role if membership is not None else None
    if membership is None:
        session.add(
            ChatChannelMember(
                channel_id=channel.id,
                subject_type=SubjectType.USER,
                subject_id=successor_id,
                user_id=successor_id,
                role=ChannelRole.OWNER,
            )
        )
        await session.execute(
            update(ChatChannelStats)
            .where(ChatChannelStats.channel_id == channel.id)
            .values(member_count=ChatChannelStats.member_count + 1)
        )
    else:
        membership.role = ChannelRole.OWNER

    channel.owner_id = successor_id
    channel.updated_at = datetime.now(UTC)
    await write_audit_event(
        session,
        organization_id=channel.organization_id,
        actor_user_id=departed_owner_id,
        action=Action.CHAT_CHANNEL_MEMBER_ROLE_CHANGED,
        resource_type=AuditResourceType.CHAT,
        resource_id=channel.id,
        details={
            "target_user_id": str(successor_id),
            "old_role": previous_role.value if previous_role is not None else None,
            "new_role": ChannelRole.OWNER.value,
            "previous_owner_id": str(departed_owner_id),
            "note": SUCCESSION_NOTE,
        },
    )
