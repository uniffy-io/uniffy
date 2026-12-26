"""What an erasure finds by mail address, and whose rows it leaves alone, on real rows."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import select, update

from uniffy.core.audit import audit_ip_var, email_hash, write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.mail.sender import MailSender
from uniffy.core.models.audit.event import AuditEvent, AuditResourceType
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.calendar.participant import CalendarEventParticipant
from uniffy.core.models.login.account_deletion import AccountDeletion
from uniffy.core.models.login.invitation import Invitation
from uniffy.core.models.login.user import User
from uniffy.core.types import generate_id
from uniffy.domains.scheduling.calendar.queries import provide_default_calendar
from uniffy.domains.users.deletion.holds import hold_account_deletion, release_account_deletion
from uniffy.tests.integration.access.account_erasures import (
    GRACE_ENV,
    MAIL_MARKER_PREFIX,
    erasure,
    load_user,
    mail_events,
    schedule,
)
from uniffy.tests.integration.access.account_erasures import accounts as accounts
from uniffy.tests.integration.access.account_erasures import domain_erasers as domain_erasers

pytestmark = pytest.mark.asyncio(loop_scope="session")

_MEMBER_ADDRESS = "203.0.113.7"
_ADMIN_ADDRESS = "198.51.100.9"
_CASE = "Court case Member Tester vs Acme"


class TestAuditTrail:
    async def test_the_audit_trail_keeps_the_events_without_the_identity(
        self, session, access, accounts
    ) -> None:
        old_email = (await load_user(session, access.member_id)).email
        await write_audit_event(
            session,
            organization_id=None,
            actor_user_id=access.member_id,
            action=Action.AUTH_LOGIN_SUCCESS,
            resource_type=AuditResourceType.USER,
            resource_id=access.member_id,
            details={"email": old_email, "session_id": "kept"},
        )
        await session.commit()
        deletion = await schedule(session, access.member_id)

        await erasure(session).run(deletion.id)

        events = (
            (
                await session.execute(
                    select(AuditEvent)
                    .where(AuditEvent.resource_id == access.member_id)
                    .execution_options(populate_existing=True)
                )
            )
            .scalars()
            .all()
        )
        actions = {event.action for event in events}
        assert {Action.AUTH_LOGIN_SUCCESS, Action.USER_DELETED} <= actions
        assert all(old_email not in str(event.details) for event in events)
        assert all(event.ip_address is None for event in events)
        login = next(event for event in events if event.action == Action.AUTH_LOGIN_SUCCESS)
        assert login.details == {"session_id": "kept"}

    async def test_redaction_leaves_what_belongs_to_other_people(
        self, session, access, accounts
    ) -> None:
        old_email = (await load_user(session, access.member_id)).email
        invited = "someone.else@example.com"
        # The member invited an outsider: the outsider's address is not the member's to erase.
        address = audit_ip_var.set(_MEMBER_ADDRESS)
        await write_audit_event(
            session,
            organization_id=None,
            actor_user_id=access.member_id,
            action=Action.MAIL_SENT,
            resource_type=AuditResourceType.EMAIL,
            details={"target_email": invited, "template": MAIL_MARKER_PREFIX + "invite"},
        )
        # An admin changed the member's account from the admin's own address.
        audit_ip_var.set(_ADMIN_ADDRESS)
        await write_audit_event(
            session,
            organization_id=None,
            actor_user_id=access.admin_id,
            action=Action.USER_UPDATED,
            resource_type=AuditResourceType.USER,
            resource_id=access.member_id,
            details={
                "previous_email_hash": email_hash("older@example.com"),
                "new_email_hash": email_hash(old_email),
                "username": "the-member",
                "reason": f"asked from {old_email}",
            },
        )
        audit_ip_var.reset(address)
        await session.commit()
        deletion = await schedule(session, access.member_id)

        await erasure(session).run(deletion.id)

        (invite,) = await mail_events(session, MAIL_MARKER_PREFIX + "invite")
        assert invite.details["target_email"] == invited
        assert invite.ip_address is None
        update_event = (
            await session.execute(
                select(AuditEvent)
                .where(
                    AuditEvent.resource_id == access.member_id,
                    AuditEvent.action == Action.USER_UPDATED,
                )
                .execution_options(populate_existing=True)
            )
        ).scalar_one()
        assert update_event.details == {}
        assert str(update_event.ip_address) == _ADMIN_ADDRESS

    async def test_mail_records_lose_the_address_and_other_peoples_mail_is_untouched(
        self, session, access, accounts
    ) -> None:
        old_email = (await load_user(session, access.member_id)).email
        other_email = (await load_user(session, access.peer_id)).email
        marker = f"{MAIL_MARKER_PREFIX}{generate_id()}"
        for actor_id, recipient in (
            (access.member_id, old_email),
            # An invitation mailed before the account existed names the address and nobody else.
            (None, old_email.upper()),
            (access.peer_id, other_email),
        ):
            await write_audit_event(
                session,
                organization_id=None,
                actor_user_id=actor_id,
                action=Action.MAIL_SENT,
                resource_type=AuditResourceType.EMAIL,
                details={"recipient": recipient, "template": marker},
            )
        await session.commit()
        deletion = await schedule(session, access.member_id)

        await erasure(session).run(deletion.id)

        rows = await mail_events(session, marker)
        assert sorted(event.details.get("recipient", "") for event in rows) == [
            "",
            "",
            other_email,
        ]

    async def test_an_address_the_account_used_before_is_found_by_its_hash(
        self, session, access, accounts
    ) -> None:
        current_email = (await load_user(session, access.member_id)).email
        earlier_email = f"earlier-{generate_id()}@example.com"
        other_email = (await load_user(session, access.peer_id)).email
        marker = f"{MAIL_MARKER_PREFIX}{generate_id()}"
        # An operator changed the address; the log keeps both sides only as hashes.
        await write_audit_event(
            session,
            organization_id=None,
            actor_user_id=access.admin_id,
            action=Action.USER_UPDATED,
            resource_type=AuditResourceType.USER,
            resource_id=access.member_id,
            details={
                "previous_email_hash": email_hash(earlier_email),
                "new_email_hash": email_hash(current_email),
            },
        )
        # Mail to the earlier address, and a failed sign-in with it, name no account at all.
        for details in (
            {"recipient": f" {earlier_email.upper()} ", "template": marker},
            {"email_hash": email_hash(earlier_email), "template": marker},
            {"recipient": other_email, "template": marker},
            {"email_hash": email_hash(other_email), "template": marker},
        ):
            await write_audit_event(
                session,
                organization_id=None,
                actor_user_id=None,
                action=Action.MAIL_SENT,
                resource_type=AuditResourceType.EMAIL,
                details=details,
            )
        await session.commit()
        deletion = await schedule(session, access.member_id)

        await erasure(session).run(deletion.id)

        rows = await mail_events(session, marker)
        assert sorted(
            (event.details.get("recipient", ""), event.details.get("email_hash", ""))
            for event in rows
        ) == sorted([("", ""), ("", ""), (other_email, ""), ("", email_hash(other_email))])

    async def test_mail_sent_after_the_erasure_is_logged_without_the_address(
        self, session, access, accounts
    ) -> None:
        old_email = (await load_user(session, access.member_id)).email
        deletion = await schedule(session, access.member_id)
        await erasure(session).run(deletion.id)
        marker = f"{MAIL_MARKER_PREFIX}{generate_id()}"

        refusal = "550 mailbox moved to someone@elsewhere.example"
        for user_id, recipient in ((access.member_id, old_email), (access.peer_id, "kept@x.io")):
            await MailSender._audit(
                session=session,
                action=Action.MAIL_SEND_FAILED,
                organization_id=None,
                user_id=user_id,
                template=marker,
                recipient=recipient,
                config_source="env",
                error=refusal,
            )
        await session.commit()

        rows = await mail_events(session, marker)
        assert sorted(
            (event.details.get("recipient", ""), event.details.get("error", "")) for event in rows
        ) == [("", ""), ("kept@x.io", refusal)]


async def _guest(session, organization_id: UUID, host_id: UUID, email: str) -> UUID:
    """The address as a provider lists it on an event of the host."""
    calendar = await provide_default_calendar(session, organization_id, host_id)
    event = CalendarEvent(
        organization_id=organization_id,
        organizer_id=host_id,
        calendar_id=calendar.id,
        title="Quarterly review",
        start_time=datetime.now(UTC) + timedelta(days=1),
        end_time=datetime.now(UTC) + timedelta(days=1, hours=1),
    )
    session.add(event)
    await session.flush()
    guest = CalendarEventParticipant(
        organization_id=organization_id, event_id=event.id, email=email.upper()
    )
    session.add(guest)
    await session.flush()
    return guest.id


async def _invitation(
    session, organization_id: UUID, inviter_id: UUID, email: str, *, accepted_by: UUID | None = None
) -> UUID:
    invitation = Invitation(
        organization_id=organization_id,
        email=email,
        token_hash=generate_id().hex,
        invited_by_user_id=inviter_id,
        expires_at=datetime.now(UTC) + timedelta(days=1),
        accepted_at=datetime.now(UTC) if accepted_by else None,
        accepted_by_user_id=accepted_by,
    )
    session.add(invitation)
    await session.flush()
    return invitation.id


async def _mailed(session, organization_id: UUID | None, email: str, marker: str) -> None:
    await write_audit_event(
        session,
        organization_id=organization_id,
        actor_user_id=None,
        action=Action.MAIL_SENT,
        resource_type=AuditResourceType.EMAIL,
        details={"recipient": email, "template": marker},
    )


async def _remaining(session, model, ids: list[UUID]) -> set[UUID]:
    return set((await session.execute(select(model.id).where(model.id.in_(ids)))).scalars())


async def _set_verified(session, user_id: UUID, *, verified: bool) -> None:
    await session.execute(update(User).where(User.id == user_id).values(email_verified=verified))


class TestReachOfAnAddress:
    async def _seed(self, session, access) -> tuple[str, dict[str, UUID]]:
        """The member's address in their own organization and in one they never belonged to."""
        email = (await load_user(session, access.member_id)).email
        marker = f"{MAIL_MARKER_PREFIX}{generate_id()}"
        ids = {
            "own_invitation": await _invitation(session, access.org_id, access.owner_id, email),
            "foreign_invitation": await _invitation(
                session, access.other_org_id, access.outsider_id, email
            ),
            "own_guest": await _guest(session, access.org_id, access.peer_id, email),
            "foreign_guest": await _guest(session, access.other_org_id, access.outsider_id, email),
        }
        for organization_id in (access.org_id, access.other_org_id, None):
            await _mailed(session, organization_id, email, marker)
        return marker, ids

    async def _erase(self, session, access) -> None:
        deletion = await schedule(session, access.member_id)
        assert await erasure(session).run(deletion.id) is True

    async def test_an_unverified_address_touches_no_organization_the_account_was_not_in(
        self, session, access, accounts
    ) -> None:
        await _set_verified(session, access.member_id, verified=False)
        email = (await load_user(session, access.member_id)).email
        marker, ids = await self._seed(session, access)
        await session.commit()

        await self._erase(session, access)

        invitations = [ids["own_invitation"], ids["foreign_invitation"]]
        assert await _remaining(session, Invitation, invitations) == {ids["foreign_invitation"]}
        guests = [ids["own_guest"], ids["foreign_guest"]]
        assert await _remaining(session, CalendarEventParticipant, guests) == {ids["foreign_guest"]}
        mailed = {
            event.organization_id: event.details.get("recipient")
            for event in await mail_events(session, marker)
        }
        assert mailed == {access.org_id: None, access.other_org_id: email, None: email}

    async def test_a_verified_address_leaves_only_the_guest_lists_of_other_tenants(
        self, session, access, accounts
    ) -> None:
        marker, ids = await self._seed(session, access)
        await session.commit()

        await self._erase(session, access)

        invitations = [ids["own_invitation"], ids["foreign_invitation"]]
        assert await _remaining(session, Invitation, invitations) == set()
        guests = [ids["own_guest"], ids["foreign_guest"]]
        assert await _remaining(session, CalendarEventParticipant, guests) == {ids["foreign_guest"]}
        assert [event.details.get("recipient") for event in await mail_events(session, marker)] == [
            None,
            None,
            None,
        ]

    async def test_an_account_that_was_in_no_organization_erases_nothing_of_anyone(
        self, session, access, accounts
    ) -> None:
        """Anyone can register an address that is not theirs and delete the account again."""
        squatter = User(
            email=f"cfo-{generate_id().hex}@bigcorp.example",
            username=f"squatter-{generate_id().hex}",
            hashed_password=(await load_user(session, access.member_id)).hashed_password,
        )
        session.add(squatter)
        await session.flush()
        access.user_ids.append(squatter.id)
        email, marker = squatter.email, f"{MAIL_MARKER_PREFIX}{generate_id()}"
        invitation = await _invitation(session, access.org_id, access.owner_id, email)
        guest = await _guest(session, access.org_id, access.peer_id, email)
        await _mailed(session, access.org_id, email, marker)
        await session.commit()
        deletion = await schedule(session, squatter.id)

        assert await erasure(session).run(deletion.id) is True

        assert await _remaining(session, Invitation, [invitation]) == {invitation}
        assert await _remaining(session, CalendarEventParticipant, [guest]) == {guest}
        (event,) = await mail_events(session, marker)
        assert event.details["recipient"] == email

    async def test_an_invitation_accepted_under_an_earlier_address_goes_too(
        self, session, access, accounts
    ) -> None:
        await _set_verified(session, access.member_id, verified=False)
        accepted = await _invitation(
            session,
            access.other_org_id,
            access.outsider_id,
            "earlier@example.com",
            accepted_by=access.member_id,
        )
        colleagues = await _invitation(
            session,
            access.org_id,
            access.owner_id,
            "peer@example.com",
            accepted_by=access.peer_id,
        )
        await session.commit()

        await self._erase(session, access)

        assert await _remaining(session, Invitation, [accepted, colleagues]) == {colleagues}


class TestRefusedRegistration:
    async def test_the_name_typed_next_to_the_address_goes_with_it(
        self, session, access, accounts
    ) -> None:
        account = await load_user(session, access.member_id)
        await session.execute(
            update(User).where(User.id == access.member_id).values(email_verified=True)
        )
        mine, other = generate_id(), generate_id()
        for marker, address in ((mine, account.email.upper()), (other, f"{other}@test.local")):
            await write_audit_event(
                session,
                organization_id=None,
                actor_user_id=None,
                action=Action.AUTH_REGISTER_REJECTED,
                resource_type=AuditResourceType.USER_SESSION,
                resource_id=marker,
                details={"email_attempted": address, "username_attempted": "typed-name"},
            )
        await session.commit()
        deletion = await schedule(session, access.member_id)

        await erasure(session).run(deletion.id)

        details = {
            row.resource_id: row.details
            for row in await session.execute(
                select(AuditEvent.resource_id, AuditEvent.details).where(
                    AuditEvent.resource_id.in_([mine, other])
                )
            )
        }
        assert details[mine] == {}
        assert details[other]["username_attempted"] == "typed-name"


class TestOperatorReasons:
    async def test_what_an_operator_wrote_about_the_deletion_goes(
        self, session, access, accounts, monkeypatch
    ) -> None:
        monkeypatch.setenv(GRACE_ENV, "7")
        deletion = await schedule(session, access.member_id)
        await hold_account_deletion(
            session, access.member_id, operator_user_id=access.admin_id, reason=_CASE
        )
        await release_account_deletion(
            session, access.member_id, operator_user_id=access.admin_id, reason=_CASE
        )
        await session.execute(
            update(AccountDeletion)
            .where(AccountDeletion.id == deletion.id)
            .values(scheduled_for=datetime.now(UTC))
        )
        await session.commit()

        await erasure(session).run(deletion.id)

        details = (
            await session.scalars(
                select(AuditEvent.details).where(
                    AuditEvent.resource_id == access.member_id,
                    AuditEvent.action.in_(
                        (Action.USER_DELETION_HELD, Action.USER_DELETION_RELEASED)
                    ),
                )
            )
        ).all()
        assert len(details) == 2
        assert all("reason" not in entry and entry["deletion_id"] for entry in details)


class TestEarlierAddress:
    async def test_one_nobody_verified_is_not_looked_for_in_other_tenants(
        self, session, access, accounts
    ) -> None:
        """Proving the current address says nothing about the one before it."""
        squatted = f"cfo-{generate_id()}@bigcorp.test"
        await _set_verified(session, access.member_id, verified=True)
        await write_audit_event(
            session,
            organization_id=None,
            actor_user_id=access.admin_id,
            action=Action.USER_EMAIL_CHANGED,
            resource_type=AuditResourceType.USER,
            resource_id=access.member_id,
            details={"previous_email_hash": email_hash(squatted)},
        )
        marker = f"{MAIL_MARKER_PREFIX}{generate_id()}"
        for organization_id in (access.org_id, access.other_org_id):
            await _mailed(session, organization_id, squatted, marker)
        await session.commit()
        deletion = await schedule(session, access.member_id)

        await erasure(session).run(deletion.id)

        mailed = {
            event.organization_id: event.details.get("recipient")
            for event in await mail_events(session, marker)
        }
        assert mailed == {access.org_id: None, access.other_org_id: squatted}
