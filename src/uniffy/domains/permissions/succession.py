"""Hand a departed owner's shared content to someone who already has access to it."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import ColumnElement, exists, or_, select

from uniffy.core.auth.permissions.audit import record_ownership_transferred
from uniffy.core.auth.permissions.roles import ROLE_ORDINAL, role_can_edit
from uniffy.core.content.registry import find_ownership_transfer_hook, find_transfer_guard
from uniffy.core.errors import NotFoundError, ValidationError
from uniffy.core.models.login.group import Group
from uniffy.core.models.login.group_member import GroupMember
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.realtime.publisher import publish_perm_change
from uniffy.core.types import AccessMode, ContentRole, ContentType, SubjectType
from uniffy.domains.permissions.members import ContentMembersOperations

SUCCESSION_NOTE = "The previous owner deleted their account"


class OwnershipSuccession(ContentMembersOperations):
    """System path used only when an owner's account is erased; nobody chooses the target.

    The successor is always someone the content was already shared with, so succession never
    widens access. Without a successor the caller keeps what ``others_can_reach`` and destroys
    the rest.
    """

    async def succeed_departed_owner(
        self,
        organization_id: UUID,
        content_type: ContentType,
        content_id: UUID,
        *,
        departed_owner_id: UUID,
        named_successor_id: UUID | None = None,
    ) -> UUID | None:
        """``named_successor_id`` is for organization infrastructure that must not disappear with
        its owner: the caller names who takes it instead of the content going to nobody.
        """
        try:
            content = await self._load_content(organization_id, content_type, content_id)
        except NotFoundError:
            return None
        # A previous run already moved it.
        if content.owner_id != departed_owner_id:
            return content.owner_id

        successor_id = named_successor_id or await self._pick_successor(
            organization_id, content_type, content_id, content.access_mode, departed_owner_id
        )
        if successor_id is None:
            return None

        transfer_guard = find_transfer_guard(content_type)
        if transfer_guard is not None:
            try:
                await transfer_guard(self.session, organization_id, content, successor_id)
            except ValidationError:
                # Content that may not change hands, such as a default calendar, goes with its owner.
                return None

        existing = await self._get_existing_member(
            organization_id, content_type, content_id, SubjectType.USER, successor_id
        )
        if existing is not None:
            await self.session.delete(existing)
        content.owner_id = successor_id

        await record_ownership_transferred(
            self.session,
            organization_id=organization_id,
            content_type=content_type,
            content_id=content_id,
            previous_owner_id=departed_owner_id,
            new_owner_id=successor_id,
            actor_user_id=departed_owner_id,
            note=SUCCESSION_NOTE,
        )
        transfer_hook = find_ownership_transfer_hook(content_type)
        if transfer_hook is not None:
            await transfer_hook(self.session, organization_id, content_id, successor_id)

        await self._record_child_acl_refresh(organization_id, content_type, content_id)
        await self.session.commit()
        await self._enqueue_child_acl_refresh(content_type, content_id)
        await self.session.refresh(content)

        await self._sync_search_access_policy(
            organization_id=organization_id,
            content_type=content_type,
            content_id=content_id,
            owner_id=content.owner_id,
            access_mode=content.access_mode,
            baseline_role=content.baseline_role,
        )
        await self._sync_search_sharing(organization_id, content_type, content_id)
        await publish_perm_change(content_type, content_id, None, None)
        return successor_id

    async def _pick_successor(
        self,
        organization_id: UUID,
        content_type: ContentType,
        content_id: UUID,
        access_mode: AccessMode | None,
        departed_owner_id: UUID,
    ) -> UUID | None:
        grants = await self._unexpired_grants(organization_id, content_type, content_id)
        blocked_users = _subjects(grants, SubjectType.USER, blocked=True)
        blocked_groups = _subjects(grants, SubjectType.GROUP, blocked=True)
        # A grant with an end date was lent for a while; it never turns into ownership.
        lasting = sorted(
            (
                grant
                for grant in grants
                if grant.role != ContentRole.BLOCKED and grant.expires_at is None
            ),
            key=lambda grant: -ROLE_ORDINAL[grant.role],
        )

        async def eligible(user_id: UUID | None) -> bool:
            if user_id is None or user_id == departed_owner_id or user_id in blocked_users:
                return False
            if not await self._is_active_account_member(user_id, organization_id):
                return False
            return not await self._in_any_group(user_id, blocked_groups)

        async def first_eligible(candidates: list[ContentMember]) -> UUID | None:
            for grant in candidates:
                if grant.subject_type == SubjectType.USER:
                    holders = [grant.subject_id]
                else:
                    holders = await self._group_candidate_ids(grant.subject_id)
                for candidate_id in holders:
                    if await eligible(candidate_id):
                        return candidate_id
            return None

        # Someone who could already change the content comes before the organization's owner,
        # and the owner before a person or team that could only read it.
        successor_id = await first_eligible([g for g in lasting if role_can_edit(g.role)])
        if successor_id is not None:
            return successor_id

        mode = await self._resolve_effective_mode(organization_id, content_type, access_mode)
        if mode == AccessMode.OPEN_TO_ORG:
            for owner_id in await self._organization_owner_ids(organization_id):
                if await eligible(owner_id):
                    return owner_id

        return await first_eligible([g for g in lasting if not role_can_edit(g.role)])

    async def others_can_reach(
        self,
        organization_id: UUID,
        content_type: ContentType,
        content_id: UUID,
        *,
        access_mode: AccessMode | None,
        departed_owner_id: UUID,
    ) -> bool:
        """Wider than who may succeed: a locked account can still be restored or reactivated and
        come back to what it reaches, so only an erased account or an ended membership is gone.
        """
        grants = await self._unexpired_grants(organization_id, content_type, content_id)
        mode = await self._resolve_effective_mode(organization_id, content_type, access_mode)
        if mode == AccessMode.OPEN_TO_ORG:
            reaches: list[ColumnElement[bool]] = []
        else:
            granted_users = _subjects(grants, SubjectType.USER, blocked=False)
            granted_groups = _subjects(grants, SubjectType.GROUP, blocked=False)
            named = [
                *([OrganizationMember.user_id.in_(granted_users)] if granted_users else []),
                *([_in_groups(organization_id, granted_groups)] if granted_groups else []),
            ]
            if not named:
                return False
            reaches = [or_(*named)]

        blocked_users = _subjects(grants, SubjectType.USER, blocked=True)
        blocked_groups = _subjects(grants, SubjectType.GROUP, blocked=True)
        if blocked_users:
            reaches.append(OrganizationMember.user_id.not_in(blocked_users))
        if blocked_groups:
            reaches.append(~_in_groups(organization_id, blocked_groups))
        return (
            await self.session.execute(
                select(OrganizationMember.id)
                .join(User, User.id == OrganizationMember.user_id)
                .where(
                    OrganizationMember.organization_id == organization_id,
                    OrganizationMember.user_id != departed_owner_id,
                    OrganizationMember.is_active.is_(True),
                    User.erased_at.is_(None),
                    *reaches,
                )
                .limit(1)
            )
        ).first() is not None

    async def _unexpired_grants(
        self, organization_id: UUID, content_type: ContentType, content_id: UUID
    ) -> list[ContentMember]:
        return list(
            (
                await self.session.execute(
                    select(ContentMember)
                    .where(
                        ContentMember.organization_id == organization_id,
                        ContentMember.content_type == content_type,
                        ContentMember.content_id == content_id,
                        or_(
                            ContentMember.expires_at.is_(None),
                            ContentMember.expires_at > datetime.now(UTC),
                        ),
                    )
                    .order_by(ContentMember.added_at, ContentMember.id)
                )
            )
            .scalars()
            .all()
        )

    async def _is_active_account_member(self, user_id: UUID, organization_id: UUID) -> bool:
        return (
            await self.session.execute(
                select(OrganizationMember.id)
                .join(User, User.id == OrganizationMember.user_id)
                .where(
                    OrganizationMember.user_id == user_id,
                    OrganizationMember.organization_id == organization_id,
                    OrganizationMember.is_active.is_(True),
                    User.is_active.is_(True),
                )
            )
        ).scalar_one_or_none() is not None

    async def _in_any_group(self, user_id: UUID, group_ids: set[UUID]) -> bool:
        if not group_ids:
            return False
        return (
            await self.session.execute(
                select(GroupMember.id)
                .where(
                    GroupMember.user_id == user_id,
                    GroupMember.group_id.in_(group_ids),
                    GroupMember.is_active.is_(True),
                )
                .limit(1)
            )
        ).scalar_one_or_none() is not None

    async def _organization_owner_ids(self, organization_id: UUID) -> list[UUID]:
        return list(
            (
                await self.session.execute(
                    select(OrganizationMember.user_id)
                    .where(
                        OrganizationMember.organization_id == organization_id,
                        OrganizationMember.role == OrganizationRole.OWNER,
                        OrganizationMember.is_active.is_(True),
                    )
                    .order_by(OrganizationMember.joined_at)
                )
            )
            .scalars()
            .all()
        )

    async def _group_candidate_ids(self, group_id: UUID) -> list[UUID]:
        lead_id = (
            await self.session.execute(select(Group.lead_user_id).where(Group.id == group_id))
        ).scalar_one_or_none()
        member_ids = list(
            (
                await self.session.execute(
                    select(GroupMember.user_id)
                    .where(GroupMember.group_id == group_id, GroupMember.is_active.is_(True))
                    .order_by(GroupMember.joined_at)
                )
            )
            .scalars()
            .all()
        )
        ordered = ([lead_id] if lead_id is not None and lead_id in member_ids else []) + member_ids
        return list(dict.fromkeys(ordered))


def _subjects(grants: list[ContentMember], subject_type: SubjectType, *, blocked: bool) -> set[UUID]:
    return {
        grant.subject_id
        for grant in grants
        if grant.subject_type == subject_type and (grant.role == ContentRole.BLOCKED) == blocked
    }


def _in_groups(organization_id: UUID, group_ids: set[UUID]) -> ColumnElement[bool]:
    """Correlated on the organization member the enclosing query is judging."""
    return exists(
        select(GroupMember.id)
        .join(Group, Group.id == GroupMember.group_id)
        .where(
            GroupMember.user_id == OrganizationMember.user_id,
            GroupMember.group_id.in_(group_ids),
            GroupMember.is_active.is_(True),
            Group.organization_id == organization_id,
        )
    )
