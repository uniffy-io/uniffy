"""PostgreSQL visibility predicates for tags and their assignments."""

from collections.abc import Collection, Sequence
from typing import cast as typing_cast
from uuid import UUID

from sqlalchemy import (
    ARRAY,
    ColumnElement,
    Select,
    Uuid,
    and_,
    any_,
    cast,
    exists,
    false,
    func,
    literal,
    literal_column,
    or_,
    select,
)
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.auth.permissions.checker import PermissionChecker
from uniffy.core.auth.permissions.queries import ContentAccessQuery, own_group_ids
from uniffy.core.content.registry import find_visibility_filter
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.permissions.domain_admin import DomainAdmin
from uniffy.core.models.tags.tag import Tag, TagAssignment
from uniffy.core.types import ContentType, DomainType

_TAGGABLE_ACCESS_MODE_TYPES: tuple[ContentType, ...] = (
    ContentType.NOTE,
    ContentType.FILE,
    ContentType.FOLDER,
    ContentType.CALENDAR_EVENT,
    ContentType.PROJECT,
    ContentType.AGENT,
    ContentType.ROOM,
)

# Filter builders only compare the actor id inside SQL, so this column can stand in for it and
# one statement asks the same question for every row of the ``viewer`` relation.
_VIEWER_ID = typing_cast(UUID, literal_column("viewer.user_id", Uuid()))


class _MemberAccessQuery(ContentAccessQuery):
    """Builds filters for actors the caller has already found to be active members."""

    async def is_active_member(self, user_id: UUID, organization_id: UUID) -> bool:
        return True

    @classmethod
    def names_own_group(cls, user_id: UUID, organization_id: UUID) -> ColumnElement[bool]:
        # Asked for a column of actors, PostgreSQL answers IN (subquery) by reading every group
        # grant once per actor. An array of one actor's few groups uses the subject index.
        groups = own_group_ids(user_id, organization_id).scalar_subquery()
        return ContentMember.subject_id == any_(func.array(groups))


def _content_columns(content_type: ContentType) -> tuple:
    """``(model, id, owner, access_mode, baseline, org_id)`` columns for ``content_type``."""
    if content_type == ContentType.NOTE:
        from uniffy.core.models.notes.note import Note

        return (
            Note,
            Note.id,
            Note.owner_id,
            Note.access_mode,
            Note.baseline_role,
            Note.organization_id,
        )
    if content_type == ContentType.FILE:
        from uniffy.core.models.files.file import File

        return (
            File,
            File.id,
            File.owner_id,
            File.access_mode,
            File.baseline_role,
            File.organization_id,
        )
    if content_type == ContentType.FOLDER:
        from uniffy.core.models.files.folder import Folder

        return (
            Folder,
            Folder.id,
            Folder.owner_id,
            Folder.access_mode,
            Folder.baseline_role,
            Folder.organization_id,
        )
    if content_type == ContentType.CALENDAR_EVENT:
        from uniffy.core.models.calendar.event import CalendarEvent

        return (
            CalendarEvent,
            CalendarEvent.id,
            CalendarEvent.owner_id,
            CalendarEvent.access_mode,
            CalendarEvent.baseline_role,
            CalendarEvent.organization_id,
        )
    if content_type == ContentType.PROJECT:
        from uniffy.core.models.projects.project import Project

        return (
            Project,
            Project.id,
            Project.owner_id,
            Project.access_mode,
            Project.baseline_role,
            Project.organization_id,
        )
    if content_type == ContentType.AGENT:
        from uniffy.core.models.agents.agent import Agent

        return (
            Agent,
            Agent.id,
            Agent.owner_id,
            Agent.access_mode,
            Agent.baseline_role,
            Agent.organization_id,
        )
    if content_type == ContentType.ROOM:
        from uniffy.core.models.rooms.room import Room

        return (
            Room,
            Room.id,
            Room.owner_id,
            Room.access_mode,
            Room.baseline_role,
            Room.organization_id,
        )
    raise ValueError(f"unsupported access-mode content type {content_type!r}")


async def compute_visible_tag_ids(
    session: AsyncSession,
    *,
    user_id: UUID,
    organization_id: UUID,
    candidate_tag_ids: Collection[UUID] | None = None,
) -> set[UUID]:
    """Tag ids the actor can see, limited to ``candidate_tag_ids`` when given."""
    candidate_ids = set(candidate_tag_ids or ())
    if candidate_tag_ids is not None and not candidate_ids:
        return set()
    predicate = await _tag_visibility(session, user_id, organization_id)
    if predicate is None:
        return set()
    stmt = select(Tag.id).where(Tag.organization_id == organization_id, predicate)
    if candidate_tag_ids is not None:
        stmt = stmt.where(Tag.id.in_(candidate_ids))
    return set((await session.execute(stmt)).scalars().all())


async def filter_tag_viewers(
    session: AsyncSession,
    *,
    organization_id: UUID,
    tag_id: UUID,
    member_ids: Collection[UUID],
) -> set[UUID]:
    """Which of these active members can see the tag, in as many statements for one as for all."""
    moderators = await _chat_moderators(session, organization_id, member_ids)
    viewers: set[UUID] = set()
    for moderator, actor_ids in ((True, moderators), (False, set(member_ids) - moderators)):
        if not actor_ids:
            continue
        branches = await _content_branches(
            _MemberAccessQuery(session), _VIEWER_ID, organization_id, moderator=moderator
        )
        viewer = (
            func
            .unnest(literal(list(actor_ids), ARRAY(Uuid())))
            .table_valued("user_id")
            .render_derived(name="viewer")
        )
        visible = (
            select(Tag.id)
            .where(
                Tag.id == tag_id,
                Tag.organization_id == organization_id,
                _tag_predicate(_VIEWER_ID, branches),
            )
            .exists()
        )
        viewers.update(
            (await session.execute(select(viewer.c.user_id).where(visible))).scalars().all()
        )
    return viewers


async def _chat_moderators(
    session: AsyncSession,
    organization_id: UUID,
    member_ids: Collection[UUID],
) -> set[UUID]:
    if not member_ids:
        return set()
    chat_admin = exists(
        select(DomainAdmin.id).where(
            DomainAdmin.organization_id == organization_id,
            DomainAdmin.user_id == OrganizationMember.user_id,
            DomainAdmin.domain == DomainType.CHAT,
        )
    )
    rows = await session.execute(
        select(OrganizationMember.user_id).where(
            OrganizationMember.organization_id == organization_id,
            OrganizationMember.user_id.in_(member_ids),
            or_(
                OrganizationMember.role.in_((OrganizationRole.OWNER, OrganizationRole.ADMIN)),
                chat_admin,
            ),
        )
    )
    return set(rows.scalars().all())


async def build_tag_visibility_predicate(
    session: AsyncSession,
    *,
    user_id: UUID,
    organization_id: UUID,
) -> ColumnElement[bool]:
    """Correlated on ``Tag``: the actor created it or can view something it is assigned to."""
    predicate = await _tag_visibility(session, user_id, organization_id)
    return false() if predicate is None else predicate


async def build_assignment_visibility_predicate(
    session: AsyncSession,
    *,
    user_id: UUID,
    organization_id: UUID,
) -> ColumnElement[bool]:
    """Correlated on ``TagAssignment``: the actor can view the assigned content."""
    branches = await _visible_content(session, user_id, organization_id)
    if branches is None:
        return false()
    return or_(
        *(
            # OFFSET 0 keeps Postgres from turning EXISTS into one hashed scan of every
            # visible row, so each assignment costs a single lookup of its content row.
            and_(TagAssignment.content_type == content_type, visible.offset(0).exists())
            for content_type, visible in branches
        )
    )


async def _tag_visibility(
    session: AsyncSession,
    user_id: UUID,
    organization_id: UUID,
) -> ColumnElement[bool] | None:
    branches = await _visible_content(session, user_id, organization_id)
    return None if branches is None else _tag_predicate(user_id, branches)


def _tag_predicate(
    user_id: UUID,
    branches: Sequence[tuple[str, Select]],
) -> ColumnElement[bool]:
    assigned = (
        select(TagAssignment.tag_id)
        .where(
            TagAssignment.tag_id == Tag.id,
            TagAssignment.content_type == content_type,
            visible.exists(),
        )
        .correlate(Tag)
        # OFFSET 0 keeps Postgres from turning EXISTS into one hashed scan of every
        # assignment, so each tag stops at its first visible assignment.
        .offset(0)
        .exists()
        for content_type, visible in branches
    )
    return or_(Tag.created_by == user_id, *assigned)


async def _visible_content(
    session: AsyncSession,
    user_id: UUID,
    organization_id: UUID,
) -> list[tuple[str, Select]] | None:
    """Per content type, the row a ``TagAssignment`` points at when the actor can view it.

    ``None`` when the actor is neither an active member nor inside a support session.
    """
    access_query = ContentAccessQuery(session)
    active_member = await access_query.is_active_member(user_id, organization_id)
    if not active_member:
        if not await access_query.has_support_access(user_id, organization_id):
            return None
        # A support session never reaches chat.
        return await _content_branches(access_query, user_id, organization_id, moderator=None)
    checker = PermissionChecker(session)
    moderator = await checker.is_org_admin(
        user_id, organization_id
    ) or await checker.is_domain_admin(user_id, organization_id, ContentType.CHAT)
    return await _content_branches(access_query, user_id, organization_id, moderator=moderator)


async def _content_branches(
    access_query: ContentAccessQuery,
    user_id: UUID,
    organization_id: UUID,
    *,
    moderator: bool | None,
) -> list[tuple[str, Select]]:
    """``moderator`` is None for an actor who cannot reach chat at all."""
    branches: list[tuple[str, Select]] = []
    for content_type in _TAGGABLE_ACCESS_MODE_TYPES:
        model, id_col, _owner_col, _am_col, _baseline_col, org_col = _content_columns(content_type)
        access_filter = await _type_access_filter(
            access_query, user_id, organization_id, content_type
        )
        branches.append((
            content_type.value,
            select(1)
            .select_from(model)
            .where(id_col == _assigned_content_id(), org_col == organization_id, access_filter),
        ))
    branches.append((
        ContentType.TASK.value,
        await _visible_task(access_query, user_id, organization_id),
    ))
    if moderator is not None:
        branches.append((
            ContentType.CHAT.value,
            _visible_channel(user_id, organization_id, moderator=moderator),
        ))
    return branches


async def _type_access_filter(
    access_query: ContentAccessQuery,
    user_id: UUID,
    organization_id: UUID,
    content_type: ContentType,
):
    builder = find_visibility_filter(content_type)
    if builder is not None:
        return await builder(access_query, user_id, organization_id)

    _model, id_col, owner_col, am_col, baseline_col, _org_col = _content_columns(content_type)
    return await access_query.build_accessible_filter(
        user_id=user_id,
        organization_id=organization_id,
        content_type=content_type,
        content_id_column=id_col,
        owner_id_column=owner_col,
        access_mode_column=am_col,
        baseline_role_column=baseline_col,
    )


def _assigned_content_id() -> ColumnElement:
    """The trailing UUID of ``urn:uniffy:content:TYPE:{uuid}`` as a PostgreSQL ``uuid``."""
    return cast(func.split_part(TagAssignment.content_urn, ":", 5), PGUUID(as_uuid=True))


async def _visible_task(
    access_query: ContentAccessQuery,
    user_id: UUID,
    organization_id: UUID,
) -> Select:
    """Tasks follow the access policy of their project."""
    from uniffy.core.models.projects.project import Project
    from uniffy.core.models.projects.task import Task

    project_filter = await access_query.build_accessible_filter(
        user_id=user_id,
        organization_id=organization_id,
        content_type=ContentType.PROJECT,
        content_id_column=Project.id,
        owner_id_column=Project.owner_id,
        access_mode_column=Project.access_mode,
        baseline_role_column=Project.baseline_role,
    )
    return (
        select(1)
        .select_from(Task)
        .join(Project, Project.id == Task.project_id)
        .where(
            Task.id == _assigned_content_id(),
            Task.organization_id == organization_id,
            Project.organization_id == organization_id,
            project_filter,
        )
    )


def _visible_channel(
    user_id: UUID,
    organization_id: UUID,
    *,
    moderator: bool,
) -> Select:
    """PUBLIC channels plus the actor's memberships; chat moderators reach every channel."""
    from uniffy.core.models.chat.channel import ChannelType, ChatChannel
    from uniffy.core.models.chat.channel_member import ChatChannelMember

    member_channels = select(ChatChannelMember.channel_id).where(
        ChatChannelMember.user_id == user_id,
    )
    if moderator:
        # Moderation never reaches someone else's self conversation.
        reach = or_(ChatChannel.is_self_dm == False, ChatChannel.id.in_(member_channels))  # noqa: E712
    else:
        reach = or_(
            ChatChannel.channel_type == ChannelType.PUBLIC,
            ChatChannel.id.in_(member_channels),
        )
    return (
        select(1)
        .select_from(ChatChannel)
        .where(
            ChatChannel.id == _assigned_content_id(),
            ChatChannel.organization_id == organization_id,
            ChatChannel.is_deleted == False,  # noqa: E712
            reach,
        )
    )
