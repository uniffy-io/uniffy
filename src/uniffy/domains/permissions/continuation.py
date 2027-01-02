"""Grants and blocks go on when one content item continues another one."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select

from uniffy.core.auth.permissions.audit import record_member_added, record_member_role_changed
from uniffy.core.auth.permissions.roles import ROLE_ORDINAL
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.realtime.publisher import publish_perm_change
from uniffy.core.types import ContentRole, ContentType
from uniffy.domains.permissions.members import ContentMembersOperations


class ContentContinuation(ContentMembersOperations):
    """Ungated: the caller has checked the edit that makes one item out of the other. It gives
    nobody more than they have on the source, and it indexes the target after the commit."""

    async def stage_members(
        self,
        *,
        actor_user_id: UUID,
        organization_id: UUID,
        content_type: ContentType,
        source_id: UUID,
        target_id: UUID,
        note: str,
    ) -> bool:
        """Whether anybody's access to the target changed. A block there or here wins, and then
        the higher role."""
        now = datetime.now(UTC)
        rows = await self.session.scalars(
            select(ContentMember).where(
                ContentMember.organization_id == organization_id,
                ContentMember.content_type == content_type,
                ContentMember.content_id.in_((source_id, target_id)),
                ContentMember.role != ContentRole.OWNER,
            )
        )
        members = rows.all()
        held = {
            (member.subject_type, member.subject_id): member
            for member in members
            if member.content_id == target_id
        }
        changed = False
        for member in members:
            if member.content_id != source_id or _has_expired(member, now):
                continue
            current = held.get((member.subject_type, member.subject_id))
            if current is not None and not _outranks(member, current, now):
                continue
            changed = True
            audited = {
                "organization_id": organization_id,
                "content_type": content_type,
                "content_id": target_id,
                "subject_type": member.subject_type,
                "subject_id": member.subject_id,
                "new_role": member.role,
                "actor_user_id": actor_user_id,
                "note": note,
            }
            if current is None:
                self.session.add(
                    ContentMember(
                        organization_id=organization_id,
                        content_type=content_type,
                        content_id=target_id,
                        subject_type=member.subject_type,
                        subject_id=member.subject_id,
                        role=member.role,
                        added_by_user_id=member.added_by_user_id,
                        expires_at=member.expires_at,
                    )
                )
                await record_member_added(self.session, **audited)
            else:
                previous_role = current.role
                current.role, current.expires_at = member.role, member.expires_at
                await record_member_role_changed(
                    self.session, previous_role=previous_role, **audited
                )
        if changed:
            await self._record_child_acl_refresh(organization_id, content_type, target_id)
        return changed

    async def finish_members(self, content_type: ContentType, target_id: UUID) -> None:
        """After the commit: open documents of the target check their readers again."""
        await self._enqueue_child_acl_refresh(content_type, target_id)
        await publish_perm_change(content_type, target_id, None, None)


def _has_expired(member: ContentMember, now: datetime) -> bool:
    return member.expires_at is not None and member.expires_at <= now


def _outranks(member: ContentMember, current: ContentMember, now: datetime) -> bool:
    if _has_expired(current, now):
        return True
    if ContentRole.BLOCKED in (member.role, current.role):
        return current.role != ContentRole.BLOCKED
    return ROLE_ORDINAL[member.role] > ROLE_ORDINAL[current.role]
