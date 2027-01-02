from __future__ import annotations

from collections.abc import Collection
from typing import TYPE_CHECKING
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.auth.permissions.visible_sets import filter_tag_viewers
from uniffy.core.models.agents.cron_task import AgentCronTask
from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.chat.channel import ChatChannel
from uniffy.core.models.chat.message import ChatMessage
from uniffy.core.models.files.attachment import Attachment
from uniffy.core.models.projects.task import Task
from uniffy.core.types import ContentType
from uniffy.domains.calls.access import load_call_parents
from uniffy.domains.directory.access import live_directory_keys
from uniffy.domains.permissions.access.registry import (
    DIRECT_CONTENT_TYPES,
    DIRECTORY_CONTENT_TYPES,
)
from uniffy.domains.permissions.access.resolver import ResourceAccessResolver
from uniffy.domains.permissions.access.standard import load_direct_policy_rows
from uniffy.domains.permissions.access.types import ResourceAccessPurpose, ResourceKey

if TYPE_CHECKING:
    from uniffy.domains.permissions.access.audience import ResourceAudienceResolver


async def filter_resource_audience(
    resolver: ResourceAudienceResolver,
    *,
    organization_id: UUID,
    key: ResourceKey,
    candidate_user_ids: Collection[UUID],
    include_attachment_parent: bool = True,
) -> list[UUID]:
    candidate_user_ids = tuple(dict.fromkeys(candidate_user_ids))
    if not candidate_user_ids:
        return []

    if key.content_type in DIRECT_CONTENT_TYPES:
        row = (
            await load_direct_policy_rows(
                resolver.session,
                organization_id,
                {key.content_type: [key.content_id]},
            )
        ).get(key)
        if row is None or row.is_deleted:
            return []
        allowed = set(
            await resolver.filter_standard(
                organization_id=organization_id,
                content_type=key.content_type,
                content_id=key.content_id,
                owner_id=row.owner_id,
                access_mode=row.access_mode,
                baseline_role=row.baseline_role,
                candidate_user_ids=candidate_user_ids,
            )
        )
        if key.content_type == ContentType.FILE and include_attachment_parent:
            parents = (
                await resolver.session.execute(
                    select(Attachment.content_type, Attachment.content_id).where(
                        Attachment.organization_id == organization_id,
                        Attachment.file_id == key.content_id,
                    )
                )
            ).all()
            lifted: set[UUID] = set()
            for parent_type, parent_id in parents:
                lifted.update(
                    await filter_resource_audience(
                        resolver,
                        organization_id=organization_id,
                        key=ResourceKey(parent_type, parent_id),
                        candidate_user_ids=candidate_user_ids,
                        include_attachment_parent=False,
                    )
                )
            lifted -= allowed
            # An explicit BLOCKED grant on the file itself beats the parent-derived read.
            allowed.update(
                lifted
                - await resolver.blocked_users(
                    organization_id, ContentType.FILE, key.content_id, lifted
                )
            )
        return [user_id for user_id in candidate_user_ids if user_id in allowed]

    if key.content_type == ContentType.TASK:
        task = (
            await resolver.session.execute(
                select(Task.project_id, Task.is_deleted).where(
                    Task.id == key.content_id,
                    Task.organization_id == organization_id,
                )
            )
        ).one_or_none()
        if task is None or task.is_deleted:
            return []
        return await filter_resource_audience(
            resolver,
            organization_id=organization_id,
            key=ResourceKey(ContentType.PROJECT, task.project_id),
            candidate_user_ids=candidate_user_ids,
        )

    if key.content_type == ContentType.CALENDAR_EVENT:
        event = (
            await resolver.session.execute(
                select(CalendarEvent).where(
                    CalendarEvent.id == key.content_id,
                    CalendarEvent.organization_id == organization_id,
                )
            )
        ).scalar_one_or_none()
        if event is None or event.is_deleted:
            return []
        master = event
        if event.recurrence_id is not None:
            master = (
                await resolver.session.execute(
                    select(CalendarEvent).where(
                        CalendarEvent.id == event.recurrence_id,
                        CalendarEvent.organization_id == organization_id,
                    )
                )
            ).scalar_one_or_none()
        if master is None or master.is_deleted:
            return []
        active = set(await resolver.active_roles(organization_id, candidate_user_ids))
        # An edited day answers to its series, and to the grants, blocks and guests of its own.
        event_ids = {event.id, master.id}
        allowed = set(
            (
                await resolver.session.execute(
                    select(EventAttendee.user_id).where(
                        EventAttendee.event_id.in_(event_ids),
                        EventAttendee.user_id.in_(active),
                    )
                )
            ).scalars()
        )
        allowed.update(
            await filter_resource_audience(
                resolver,
                organization_id=organization_id,
                key=ResourceKey(ContentType.CALENDAR, master.calendar_id),
                candidate_user_ids=candidate_user_ids,
            )
        )
        for event_id in event_ids:
            allowed.update(
                await resolver.filter_standard(
                    organization_id=organization_id,
                    content_type=ContentType.CALENDAR_EVENT,
                    content_id=event_id,
                    owner_id=master.organizer_id,
                    access_mode=master.access_mode,
                    baseline_role=master.baseline_role,
                    candidate_user_ids=candidate_user_ids,
                )
            )
        for event_id in event_ids:
            allowed -= await resolver.blocked_users(
                organization_id, ContentType.CALENDAR_EVENT, event_id, allowed
            )
        return [user_id for user_id in candidate_user_ids if user_id in allowed]

    if key.content_type in (
        ContentType.CHAT,
        ContentType.AGENT_CHAT,
        ContentType.CHAT_MESSAGE,
    ):
        channel_id = key.content_id
        if key.content_type == ContentType.CHAT_MESSAGE:
            message = (
                await resolver.session.execute(
                    select(ChatMessage.channel_id, ChatMessage.is_deleted).where(
                        ChatMessage.id == key.content_id,
                    )
                )
            ).one_or_none()
            if message is None or message.is_deleted:
                return []
            channel_id = message.channel_id
        channel = (
            await resolver.session.execute(
                select(ChatChannel).where(
                    ChatChannel.id == channel_id,
                    ChatChannel.organization_id == organization_id,
                )
            )
        ).scalar_one_or_none()
        if channel is None or channel.is_deleted:
            return []
        if key.content_type == ContentType.CHAT and channel.is_agent_dm:
            return []
        if key.content_type == ContentType.AGENT_CHAT and not channel.is_agent_dm:
            return []
        return await resolver.filter_chat(
            organization_id=organization_id,
            channel=channel,
            candidate_user_ids=candidate_user_ids,
        )

    if key.content_type == ContentType.AGENT_CRON_TASK:
        task = (
            await resolver.session.execute(
                select(AgentCronTask).where(
                    AgentCronTask.id == key.content_id,
                    AgentCronTask.organization_id == organization_id,
                )
            )
        ).scalar_one_or_none()
        if task is None or task.is_deleted:
            return []
        return await resolver.filter_standard(
            organization_id=organization_id,
            content_type=ContentType.AGENT_CRON_TASK,
            content_id=task.id,
            owner_id=task.owner_id,
            access_mode=task.access_mode,
            baseline_role=task.baseline_role,
            candidate_user_ids=candidate_user_ids,
        )

    if key.content_type == ContentType.CALL:
        parents = await load_call_parents(resolver.session, organization_id, [key.content_id])
        if key.content_id not in parents:
            return []
        return await filter_resource_audience(
            resolver,
            organization_id=organization_id,
            key=parents[key.content_id],
            candidate_user_ids=candidate_user_ids,
        )

    active = await resolver.active_roles(organization_id, candidate_user_ids)
    members = [user_id for user_id in candidate_user_ids if user_id in active]
    if key.content_type in DIRECTORY_CONTENT_TYPES:
        live = await live_directory_keys(
            resolver.session, organization_id, {key.content_type: [key.content_id]}
        )
        return members if key in live else []

    if key.content_type == ContentType.TAG:
        viewers = await filter_tag_viewers(
            resolver.session,
            organization_id=organization_id,
            tag_id=key.content_id,
            member_ids=members,
        )
        return [user_id for user_id in members if user_id in viewers]

    # Every other type, one added later included, keeps the point resolver's own answer.
    return await point_viewers(
        resolver.session, organization_id=organization_id, key=key, user_ids=members
    )


async def point_viewers(
    session: AsyncSession,
    *,
    organization_id: UUID,
    key: ResourceKey,
    user_ids: Collection[UUID],
) -> list[UUID]:
    """Who the point resolver lets view ``key``, asked one user at a time on one connection."""
    resolver = ResourceAccessResolver(session)
    viewers: list[UUID] = []
    for user_id in user_ids:
        decisions = await resolver.resolve(
            actor_id=user_id,
            organization_id=organization_id,
            keys=[key],
            purpose=ResourceAccessPurpose.REFERENCE,
        )
        if decisions[key].can_view:
            viewers.append(user_id)
    return viewers
