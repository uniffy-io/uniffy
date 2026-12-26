"""Reconcile primitives: match order, global write-once, deprovision guards."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import ClassVar
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from uniffy.core.errors import MemberLimitReachedError, ValidationError
from uniffy.core.models.login.organization_member import (
    OrganizationMemberSource,
    OrganizationRole,
)
from uniffy.core.models.login.user import User
from uniffy.core.models.people.identity import IdentitySource, IdentitySourceKind
from uniffy.core.types import generate_id
from uniffy.domains.calls.lifecycle import CallEvictionReason
from uniffy.domains.directory.sync import reconcile, records
from uniffy.domains.directory.sync.base import (
    DirectorySyncProvider,
    LdapSourceConfig,
    LocalSourceConfig,
)
from uniffy.domains.directory.sync.local import LocalDirectoryProvider
from uniffy.domains.directory.sync.registry import (
    capabilities_for,
    has_provider,
    identity_managing_kinds,
    parse_source_config,
)
from uniffy.domains.directory.sync.types import (
    DirectoryGroup,
    DirectoryUser,
    ReconcileReport,
    SourceCapabilities,
)


def _source(kind: IdentitySourceKind = IdentitySourceKind.LDAP) -> IdentitySource:
    return IdentitySource(organization_id=generate_id(), kind=kind, name="Test")


def _result(scalar=None, scalars_first=None, rows=None):
    result = MagicMock()
    result.scalar_one_or_none = MagicMock(return_value=scalar)
    result.scalar = MagicMock(return_value=scalar)
    scalars = MagicMock()
    scalars.first = MagicMock(return_value=scalars_first)
    scalars.all = MagicMock(return_value=rows or [])
    result.scalars = MagicMock(return_value=scalars)
    result.all = MagicMock(return_value=rows or [])
    result.rowcount = 0
    return result


def _session(execute_results):
    session = MagicMock()
    session.execute = AsyncMock(side_effect=list(execute_results))
    session.add = MagicMock()
    session.delete = AsyncMock()
    session.flush = AsyncMock()
    session.commit = AsyncMock()
    session.refresh = AsyncMock()
    return session


def _record(**overrides) -> DirectoryUser:
    defaults = {
        "external_id": "ext-1",
        "user_name": "jane",
        "email": "Jane@Example.com",
        "display_name": "Jane Doe",
    }
    defaults.update(overrides)
    return DirectoryUser(**defaults)


class TestRegistry:
    def test_local_capabilities_all_false(self) -> None:
        capabilities = capabilities_for(IdentitySourceKind.LOCAL)
        assert not capabilities.supports_pull_users
        assert not capabilities.supports_push
        assert not capabilities.supports_login

    def test_oidc_is_jit_only(self) -> None:
        capabilities = capabilities_for(IdentitySourceKind.OIDC)
        assert capabilities.supports_jit_login
        assert capabilities.supports_login
        assert not capabilities.supports_pull_users

    def test_ldap_is_enumerable(self) -> None:
        assert capabilities_for(IdentitySourceKind.LDAP).supports_pull_users

    @pytest.mark.parametrize(
        "kind", [IdentitySourceKind.SCIM, IdentitySourceKind.LDAP, IdentitySourceKind.OIDC]
    )
    def test_an_external_kind_manages_the_accounts_it_holds(self, kind) -> None:
        assert capabilities_for(kind).manages_identity
        assert kind in identity_managing_kinds()

    def test_the_local_source_manages_no_one(self) -> None:
        assert not capabilities_for(IdentitySourceKind.LOCAL).manages_identity
        assert IdentitySourceKind.LOCAL not in identity_managing_kinds()

    def test_only_local_has_a_provider(self) -> None:
        assert has_provider(IdentitySourceKind.LOCAL)
        assert not has_provider(IdentitySourceKind.LDAP)

    def test_parse_config_rejects_unknown_keys(self) -> None:
        with pytest.raises(ValidationError, match="unknown config keys"):
            parse_source_config(IdentitySourceKind.LOCAL, {"surprise": 1})

    def test_parse_config_accepts_empty(self) -> None:
        for kind in IdentitySourceKind:
            assert parse_source_config(kind, {}) is not None


class TestRecordMapping:
    def test_profile_fields_skip_absent(self) -> None:
        record = _record(job_title="VP", department=None)
        fields = records.record_profile_fields(record)
        assert fields == {"job_title": "VP"}

    def test_display_name_fallbacks(self) -> None:
        assert records.record_display_name(_record()) == "Jane Doe"
        assert (
            records.record_display_name(
                _record(display_name=None, given_name="Jane", family_name="Doe")
            )
            == "Jane Doe"
        )
        assert records.record_display_name(_record(display_name=None)) == "jane"


class TestUpsertUser:
    async def test_creates_passwordless_user(self) -> None:
        source = _source()
        report = ReconcileReport()
        session = _session([
            _result(scalar=None),  # no link
            _result(scalar=None),  # no email match
            _result(scalar=None),  # username free
            _result(),  # profile upsert
        ])
        org_ops = MagicMock()
        org_ops.get_membership = AsyncMock(return_value=None)
        org_ops.stage_member = AsyncMock()
        staged_memberships = []
        with patch.object(records, "OrganizationOperations", return_value=org_ops):
            user_id = await records.upsert_user(
                session,
                source,
                _record(),
                report=report,
                staged_memberships=staged_memberships,
            )

        assert user_id is not None
        assert report.users_created == 1
        created = [a.args[0] for a in session.add.call_args_list if isinstance(a.args[0], User)]
        assert len(created) == 1
        assert created[0].hashed_password is None
        assert created[0].email == "jane@example.com"
        org_ops.stage_member.assert_awaited_once()
        assert org_ops.stage_member.await_args.kwargs["source"] is OrganizationMemberSource.SCIM
        assert staged_memberships == [org_ops.stage_member.return_value]

    @pytest.mark.parametrize(
        ("kind", "expected"),
        [
            (IdentitySourceKind.SCIM, OrganizationMemberSource.SCIM),
            (IdentitySourceKind.LDAP, OrganizationMemberSource.SCIM),
            (IdentitySourceKind.OIDC, OrganizationMemberSource.JIT),
        ],
    )
    async def test_inactive_membership_restaged_with_kind_source(
        self,
        kind: IdentitySourceKind,
        expected: OrganizationMemberSource,
    ) -> None:
        source = _source(kind)
        user = User(email="jane@example.com", username="jane", full_name="Jane Doe")
        link = MagicMock()
        link.subject_id = user.id
        membership = MagicMock()
        membership.is_active = False
        session = _session([_result(scalar=link), _result(scalar=user), _result()])
        org_ops = MagicMock()
        org_ops.get_membership = AsyncMock(return_value=membership)
        org_ops.stage_member = AsyncMock()
        with patch.object(records, "OrganizationOperations", return_value=org_ops):
            await records.upsert_user(
                session,
                source,
                _record(),
                report=ReconcileReport(),
                staged_memberships=[],
            )

        org_ops.stage_member.assert_awaited_once_with(
            user.id,
            source.organization_id,
            source=expected,
        )

    async def test_a_join_the_member_cap_refuses_counts_nothing(self) -> None:
        source = _source()
        report = ReconcileReport()
        session = _session([
            _result(scalar=None),  # no link
            _result(scalar=None),  # no email match
            _result(scalar=None),  # username free
        ])
        org_ops = MagicMock()
        org_ops.get_membership = AsyncMock(return_value=None)
        org_ops.stage_member = AsyncMock(side_effect=MemberLimitReachedError(10))
        staged_memberships: list = []
        with (
            patch.object(records, "OrganizationOperations", return_value=org_ops),
            pytest.raises(MemberLimitReachedError),
        ):
            await records.upsert_user(
                session,
                source,
                _record(),
                report=report,
                staged_memberships=staged_memberships,
            )

        assert report == ReconcileReport()
        assert staged_memberships == []

    async def test_linked_user_never_gets_global_writes(self) -> None:
        source = _source()
        report = ReconcileReport()
        user = User(email="old@example.com", username="jane", full_name="Jane Doe")
        link = MagicMock()
        link.subject_id = user.id
        membership = MagicMock()
        membership.is_active = True
        session = _session([_result(scalar=link), _result(scalar=user), _result()])
        org_ops = MagicMock()
        org_ops.get_membership = AsyncMock(return_value=membership)
        org_ops.stage_member = AsyncMock()
        with patch.object(records, "OrganizationOperations", return_value=org_ops):
            user_id = await records.upsert_user(
                session,
                source,
                _record(email="new@example.com"),
                report=report,
                staged_memberships=[],
            )

        assert user_id == user.id
        assert user.email == "old@example.com"
        assert report.users_updated == 1
        assert report.skipped_global_changes == 1
        org_ops.stage_member.assert_not_awaited()

    async def test_email_match_on_inactive_account_skips(self) -> None:
        source = _source()
        report = ReconcileReport()
        inactive = User(email="jane@example.com", username="jane", is_active=False)
        session = _session([_result(scalar=None), _result(scalar=inactive)])
        user_id = await records.upsert_user(
            session,
            source,
            _record(),
            report=report,
            staged_memberships=[],
        )
        assert user_id is None
        assert report.users_skipped == 1

    async def test_record_without_email_cannot_create(self) -> None:
        source = _source()
        report = ReconcileReport()
        session = _session([_result(scalar=None)])
        user_id = await records.upsert_user(
            session,
            source,
            _record(email=None),
            report=report,
            staged_memberships=[],
        )
        assert user_id is None
        assert report.users_skipped == 1

    async def test_inactive_unknown_record_skips(self) -> None:
        source = _source()
        report = ReconcileReport()
        session = _session([_result(scalar=None), _result(scalar=None)])
        user_id = await records.upsert_user(
            session,
            source,
            _record(active=False),
            report=report,
            staged_memberships=[],
        )
        assert user_id is None
        assert report.users_skipped == 1


class TestUsernameDedupe:
    async def test_suffixes_on_collision(self) -> None:
        session = _session([_result(scalar=generate_id()), _result(scalar=None)])
        assert await records.dedupe_username(session, "bob") == "bob2"


class TestDeprovision:
    async def test_refuses_last_owner(self) -> None:
        source = _source()
        user_id = generate_id()
        membership = MagicMock()
        membership.is_active = True
        membership.role = OrganizationRole.OWNER
        org_ops = MagicMock()
        org_ops.get_membership = AsyncMock(return_value=membership)
        session = _session([])
        search_indexer = MagicMock()
        with patch.object(reconcile, "OrganizationOperations", return_value=org_ops):
            done = await reconcile.deprovision_user(
                session,
                source,
                user_id,
                search_indexer,
                AsyncMock(),
                active_owner_ids={user_id},
            )
        assert done is False
        assert membership.is_active is True

    async def test_flips_membership_and_removes_search_document(self) -> None:
        source = _source()
        user_id = generate_id()
        membership = MagicMock()
        membership.is_active = True
        membership.role = OrganizationRole.MEMBER
        org_ops = MagicMock()
        org_ops.get_membership = AsyncMock(return_value=membership)
        session = _session([_result()])
        indexer = MagicMock()
        indexer.remove_from_organization = AsyncMock()
        search_indexer = MagicMock()
        with (
            patch.object(reconcile, "OrganizationOperations", return_value=org_ops),
            patch.object(reconcile, "invalidate_person", AsyncMock()),
            patch.object(reconcile, "UserDirectoryProjection", return_value=indexer),
            patch.object(reconcile, "publish_mention_state", AsyncMock()) as publish,
        ):
            done = await reconcile.deprovision_user(
                session,
                source,
                user_id,
                search_indexer,
                AsyncMock(),
                active_owner_ids=set(),
            )

        assert done is True
        assert membership.is_active is False
        indexer.remove_from_organization.assert_awaited_once_with(user_id, source.organization_id)
        publish.assert_awaited_once()
        assert publish.await_args.args[2] == {"urn_status": "DELETED"}

    async def test_ratio_abort_deactivates_nobody(self) -> None:
        source = _source()
        report = ReconcileReport()
        links = [(f"ext-{i}", generate_id()) for i in range(10)]
        session = _session([_result(rows=links), _result(scalar=20)])
        with patch.object(reconcile, "deprovision_user", AsyncMock()) as deprovision:
            await reconcile._deprovision_pass(
                session, source, MagicMock(), AsyncMock(), set(), report
            )
        assert report.aborted is True
        assert report.users_deprovisioned == 0
        deprovision.assert_not_awaited()

    async def test_within_ratio_deprovisions_only_unseen(self) -> None:
        source = _source()
        report = ReconcileReport()
        keep_id, drop_id = generate_id(), generate_id()
        links = [("ext-keep", keep_id), ("ext-drop", drop_id)]
        session = _session([_result(rows=links), _result(scalar=20), _result(rows=[])])
        with patch.object(
            reconcile, "deprovision_user", AsyncMock(return_value=True)
        ) as deprovision:
            await reconcile._deprovision_pass(
                session,
                source,
                MagicMock(),
                AsyncMock(),
                {"ext-keep"},
                report,
            )
        assert report.aborted is False
        assert report.users_deprovisioned == 1
        assert deprovision.await_args.args[2] == drop_id


class TestDeprovisionUser:
    async def test_deprovision_commits_then_evicts_from_the_orgs_calls(self) -> None:
        source = _source()
        user_id = generate_id()
        membership = MagicMock(is_active=True, role=OrganizationRole.MEMBER)
        session = _session([_result()])
        lifecycle = AsyncMock()
        commits_before_evict: list[int] = []
        lifecycle.evict_user.side_effect = lambda *_a, **_k: commits_before_evict.append(
            session.commit.await_count
        )
        projection = MagicMock()
        projection.return_value.remove_from_organization = AsyncMock()
        with (
            patch.object(
                reconcile.OrganizationOperations,
                "get_membership",
                AsyncMock(return_value=membership),
            ),
            patch.object(reconcile, "invalidate_person", AsyncMock()),
            patch.object(reconcile, "UserDirectoryProjection", projection),
            patch.object(reconcile, "publish_mention_state", AsyncMock()),
        ):
            assert await reconcile.deprovision_user(
                session, source, user_id, MagicMock(), lifecycle, active_owner_ids=set()
            )

        assert membership.is_active is False
        assert commits_before_evict == [1]
        lifecycle.evict_user.assert_awaited_once_with(
            session,
            user_id,
            reason=CallEvictionReason.MEMBERSHIP_REVOKED,
            organization_id=source.organization_id,
        )

    async def test_expires_the_members_open_uploads_inside_the_deprovision_commit(self) -> None:
        source = _source()
        user_id = generate_id()
        membership = MagicMock(is_active=True, role=OrganizationRole.MEMBER)
        session = _session([])
        commits_at_expiry: list[int] = []
        expire = AsyncMock(
            side_effect=lambda *_a, **_k: commits_at_expiry.append(session.commit.await_count)
        )
        projection = MagicMock()
        projection.return_value.remove_from_organization = AsyncMock()
        with (
            patch.object(
                reconcile.OrganizationOperations,
                "get_membership",
                AsyncMock(return_value=membership),
            ),
            patch.object(reconcile, "stage_member_upload_expiry", expire),
            patch.object(reconcile, "invalidate_person", AsyncMock()),
            patch.object(reconcile, "UserDirectoryProjection", projection),
            patch.object(reconcile, "publish_mention_state", AsyncMock()),
        ):
            assert await reconcile.deprovision_user(
                session, source, user_id, MagicMock(), AsyncMock(), active_owner_ids=set()
            )

        expire.assert_awaited_once_with(
            session,
            organization_id=source.organization_id,
            user_id=user_id,
            expired_at=membership.removed_at,
        )
        assert commits_at_expiry == [0]
        session.commit.assert_awaited_once()

    async def test_refused_deprovision_leaves_uploads_alone(self) -> None:
        source = _source()
        user_id = generate_id()
        membership = MagicMock(is_active=True, role=OrganizationRole.OWNER)
        expire = AsyncMock()
        with (
            patch.object(
                reconcile.OrganizationOperations,
                "get_membership",
                AsyncMock(return_value=membership),
            ),
            patch.object(reconcile, "stage_member_upload_expiry", expire),
        ):
            assert not await reconcile.deprovision_user(
                _session([]),
                source,
                user_id,
                MagicMock(),
                AsyncMock(),
                active_owner_ids={user_id},
            )

        expire.assert_not_awaited()


class TestRunFullSync:
    async def test_local_provider_runs_empty_and_succeeds(self) -> None:
        source = _source(IdentitySourceKind.LOCAL)
        provider = LocalDirectoryProvider(LocalSourceConfig(), None)
        session = _session([])
        search_indexer = MagicMock()
        with (
            patch.object(reconcile, "write_audit_event", AsyncMock()) as audit,
            patch.object(reconcile, "invalidate_directory", AsyncMock()) as invalidate,
            patch.object(reconcile, "sync_people_search", AsyncMock()) as search,
        ):
            report = await reconcile.run_full_sync(
                session, source, provider, search_indexer, AsyncMock()
            )

        assert source.last_sync_status == "succeeded"
        assert source.last_sync_at is not None
        assert report.users_created == 0
        assert report.aborted is False
        audit.assert_awaited_once()
        assert audit.await_args.kwargs["details"] == report.as_dict()
        invalidate.assert_awaited_once_with(source.organization_id)
        search.assert_not_awaited()

    async def test_a_capped_org_still_deprovisions_a_departed_member(self) -> None:
        source = _source(IdentitySourceKind.LDAP)
        kept_id, departed_id = generate_id(), generate_id()
        provider = _PullProvider([
            _record(external_id="ext-new", email="new@example.com"),
            _record(external_id="ext-kept", email="kept@example.com"),
        ])
        session = _session([
            _result(rows=[("ext-kept", kept_id), ("ext-departed", departed_id)]),
            _result(scalar=20),  # active members, well inside the deprovision ratio
            _result(rows=[]),  # active owners
        ])
        savepoints: list[str] = []

        @asynccontextmanager
        async def begin_nested() -> AsyncIterator[None]:
            try:
                yield
            except MemberLimitReachedError:
                savepoints.append("rolled back")
                raise
            savepoints.append("released")

        session.begin_nested = begin_nested
        upsert = AsyncMock(side_effect=[MemberLimitReachedError(10), kept_id])
        deprovision = AsyncMock(return_value=True)
        with (
            patch.object(reconcile, "upsert_user", upsert),
            patch.object(reconcile, "deprovision_user", deprovision),
            patch.object(reconcile, "write_audit_event", AsyncMock()) as audit,
            patch.object(reconcile, "invalidate_directory", AsyncMock()),
            patch.object(reconcile, "sync_people_search", AsyncMock()),
        ):
            report = await reconcile.run_full_sync(
                session, source, provider, MagicMock(), AsyncMock()
            )

        assert savepoints == ["rolled back", "released"]
        assert report.users_at_member_limit == 1
        assert report.users_deprovisioned == 1
        assert deprovision.await_args.args[2] == departed_id
        assert source.last_sync_status == "succeeded"
        assert audit.await_args.kwargs["details"]["users_at_member_limit"] == 1


class _PullProvider(DirectorySyncProvider):
    kind: ClassVar[IdentitySourceKind] = IdentitySourceKind.LDAP
    capabilities: ClassVar[SourceCapabilities] = SourceCapabilities(supports_pull_users=True)

    def __init__(self, users: list[DirectoryUser]) -> None:
        super().__init__(LdapSourceConfig(), None)
        self._users = users

    async def fetch_users(self) -> AsyncIterator[DirectoryUser]:
        for user in self._users:
            yield user

    async def fetch_groups(self) -> AsyncIterator[DirectoryGroup]:
        return
        yield

    async def validate(self) -> None:
        return None
