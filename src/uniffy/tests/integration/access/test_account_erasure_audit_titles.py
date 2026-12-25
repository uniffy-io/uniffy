"""Which titles the audit trail keeps after an erasure, on real rows."""

from uuid import UUID

import pytest
from sqlalchemy import select

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.models.audit.event import AuditEvent, AuditResourceType
from uniffy.core.models.chat.channel_member import ChannelRole
from uniffy.core.models.notes.note import Note
from uniffy.core.models.projects.project import Project
from uniffy.core.types import AccessMode, generate_id
from uniffy.core.users.erasure import ERASURE_AUDIT_REASON
from uniffy.domains.platform.audit.operations import PlatformAuditOperations
from uniffy.domains.users.erasure.titles import forget_destroyed_titles
from uniffy.tests.integration.access.account_erasures import accounts as accounts
from uniffy.tests.integration.access.account_erasures import domain_erasers as domain_erasers
from uniffy.tests.integration.access.account_erasures import erasure, schedule
from uniffy.tests.integration.access.test_account_erasure_chat import _channel

pytestmark = pytest.mark.asyncio(loop_scope="session")

_PRIVATE = "Resignation letter"
_SHARED = "Team handbook"


async def _record(
    session, access, kind: AuditResourceType, item_id: UUID, action: str, details: dict, actor: UUID
) -> None:
    await write_audit_event(
        session,
        organization_id=access.org_id,
        actor_user_id=actor,
        action=action,
        resource_type=kind,
        resource_id=item_id,
        details=details,
    )


async def _details(session, item_id: UUID, action: str) -> dict:
    return (
        await session.execute(
            select(AuditEvent.details)
            .where(AuditEvent.resource_id == item_id, AuditEvent.action == action)
            .execution_options(populate_existing=True)
        )
    ).scalar_one()


class TestDestroyedItems:
    async def test_private_titles_go_and_shared_ones_stay(self, session, access, accounts) -> None:
        for note_id, title in ((access.private_note_id, _PRIVATE), (access.shared_note_id, _SHARED)):
            await _record(
                session,
                access,
                AuditResourceType.NOTE,
                note_id,
                Action.NOTE_DELETED,
                {"title": title, "node_type": "NOTE"},
                access.member_id,
            )
        await session.commit()
        deletion = await schedule(session, access.member_id)

        await erasure(session).run(deletion.id)

        assert await session.get(Note, access.private_note_id, populate_existing=True) is None
        assert await _details(session, access.private_note_id, Action.NOTE_DELETED) == {
            "node_type": "NOTE"
        }
        shared = await _details(session, access.shared_note_id, Action.NOTE_DELETED)
        assert shared["title"] == _SHARED

    async def test_tasks_lose_their_titles_with_their_project(
        self, session, access, accounts
    ) -> None:
        project = Project(
            organization_id=access.org_id,
            owner_id=access.member_id,
            name=_PRIVATE,
            slug=f"p-{generate_id().hex[-8:]}",
            access_mode=AccessMode.OWNER_ONLY,
        )
        session.add(project)
        await session.flush()
        project_id, task_id, other_task_id = project.id, generate_id(), generate_id()
        for item_id, owner_project in ((task_id, project_id), (other_task_id, generate_id())):
            await _record(
                session,
                access,
                AuditResourceType.TASK,
                item_id,
                Action.TASK_DELETED,
                {"title": _PRIVATE, "project_id": str(owner_project)},
                access.member_id,
            )
        await session.commit()
        deletion = await schedule(session, access.member_id)

        await erasure(session).run(deletion.id)

        assert await session.get(Project, project_id, populate_existing=True) is None
        assert "title" not in await _details(session, task_id, Action.TASK_DELETED)
        assert (await _details(session, other_task_id, Action.TASK_DELETED))["title"] == _PRIVATE

    async def test_a_meeting_colleagues_were_told_about_keeps_its_title(
        self, session, access
    ) -> None:
        told, untold = generate_id(), generate_id()
        for event_id, attendees_told in ((told, True), (untold, False)):
            for action, details in (
                (Action.CALENDAR_EVENT_DELETED, {"title": _SHARED}),
                (
                    Action.CALENDAR_EVENT_PERMANENTLY_DELETED,
                    {"reason": ERASURE_AUDIT_REASON, "attendees_told": attendees_told},
                ),
            ):
                await _record(
                    session,
                    access,
                    AuditResourceType.CALENDAR_EVENT,
                    event_id,
                    action,
                    details,
                    access.member_id,
                )
        await session.commit()

        await forget_destroyed_titles(session, access.member_id)

        assert await _details(session, told, Action.CALENDAR_EVENT_DELETED) == {"title": _SHARED}
        assert await _details(session, untold, Action.CALENDAR_EVENT_DELETED) == {}


class TestThingsWithoutARecordOfTheirOwn:
    async def test_a_channel_only_the_person_was_in(self, session, access, accounts) -> None:
        channel = await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={access.member_id: ChannelRole.OWNER},
            name=_PRIVATE,
        )
        channel_id = channel.id
        await _record(
            session,
            access,
            AuditResourceType.CHAT,
            channel_id,
            Action.CHAT_CHANNEL_CREATED,
            {"name": _PRIVATE, "channel_type": "PRIVATE"},
            access.member_id,
        )
        await session.commit()
        deletion = await schedule(session, access.member_id)

        await erasure(session).run(deletion.id)

        assert await _details(session, channel_id, Action.CHAT_CHANNEL_CREATED) == {
            "channel_type": "PRIVATE"
        }

    async def test_a_file_that_vanished_and_one_somebody_deleted(self, session, access) -> None:
        vanished, deleted = generate_id(), generate_id()
        for file_id in (vanished, deleted):
            await _record(
                session,
                access,
                AuditResourceType.FILE,
                file_id,
                Action.FILE_UPLOADED,
                {"filename": "blood-test-results.pdf"},
                access.member_id,
            )
        await _record(
            session,
            access,
            AuditResourceType.FILE,
            deleted,
            Action.FILE_DELETED,
            {"filename": "blood-test-results.pdf"},
            access.peer_id,
        )
        await session.commit()

        await forget_destroyed_titles(session, access.member_id)

        assert await _details(session, vanished, Action.FILE_UPLOADED) == {}
        assert "filename" in await _details(session, deleted, Action.FILE_UPLOADED)


class TestOperatorFeed:
    async def test_an_organizations_own_copy_is_not_shown_to_operators(
        self, session, access, accounts, monkeypatch
    ) -> None:
        async def allowed(*_: object) -> None:
            return None

        monkeypatch.setattr(
            "uniffy.domains.platform.audit.operations.UserOperations.require_system_admin", allowed
        )
        await schedule(session, access.member_id)

        page = await PlatformAuditOperations(session).list_events(
            actor_user_id=access.admin_id,
            page=0,
            page_size=50,
            target_actor_user_id=access.member_id,
            actions=[Action.USER_DELETION_REQUESTED],
        )

        written = (
            await session.scalars(
                select(AuditEvent.organization_id).where(
                    AuditEvent.resource_id == access.member_id,
                    AuditEvent.action == Action.USER_DELETION_REQUESTED,
                )
            )
        ).all()
        assert sorted(written, key=str) == sorted([None, access.org_id], key=str)
        assert page.total_count == 1
