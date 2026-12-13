"""With billing on, an operator sets the plan and member cap only through a comp."""

from collections.abc import AsyncGenerator, Callable, Iterator
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from connectrpc.code import Code
from connectrpc.errors import ConnectError
from uniffy_proto.superadmin.v1.system_directory_pb import (
    CreateOrganizationRequest,
    UpdateOrganizationRequest,
)

from uniffy.core.auth.principal import (
    AuthenticatedPrincipal,
    reset_current_principal,
    set_current_principal,
)
from uniffy.core.models.login.organization import Organization
from uniffy.core.types import generate_id
from uniffy.domains.billing.errors import BillingCapsManagedError, BillingReason
from uniffy.domains.platform.directory.handlers import SystemOrganizationsHandlers
from uniffy.domains.platform.directory.operations import PlatformDirectoryOperations
from uniffy.transport.rpc import LoggingInterceptor, error_info_detail

_MODULE = "uniffy.domains.platform.directory.operations"
_HANDLERS = "uniffy.domains.platform.directory.handlers"
_SERVICE = "superadmin.v1.SystemOrganizationsService"


def _org() -> Organization:
    return Organization(id=generate_id(), name="Acme", slug="acme", plan="free", max_members=10)


class _Directory:
    def __init__(self, org: Organization) -> None:
        self.org = org
        self.session = MagicMock()
        self.session.commit = AsyncMock()
        self.audit = AsyncMock()
        self.ops = PlatformDirectoryOperations(self.session, AsyncMock())
        self.ops._user_ops.require_system_admin = AsyncMock()
        self.ops._require_org = AsyncMock(return_value=org)
        self.ops.get_organization = AsyncMock(return_value="detail")

    async def update(self, **fields: Any) -> Any:
        return await self.ops.update_organization(
            user_id=generate_id(), organization_id=self.org.id, reason="support ticket", **fields
        )


@pytest.fixture
def directory() -> Iterator[_Directory]:
    target = _Directory(_org())
    with (
        patch(f"{_MODULE}.check_rate_limit", AsyncMock()),
        patch(f"{_MODULE}.write_audit_event", target.audit),
    ):
        yield target


class _Creator:
    """A platform create whose owner exists and whose workspace bootstrap is stubbed out."""

    def __init__(self) -> None:
        owner_lookup = MagicMock()
        owner_lookup.scalar_one_or_none.return_value = SimpleNamespace(
            id=generate_id(), is_active=True
        )
        self.session = MagicMock()
        self.session.execute = AsyncMock(return_value=owner_lookup)
        self.session.commit = AsyncMock()
        self.bootstrap = AsyncMock(return_value=SimpleNamespace(id=generate_id()))
        self.ops = PlatformDirectoryOperations(self.session, AsyncMock())
        self.ops._user_ops.require_system_admin = AsyncMock()
        self.ops.get_organization = AsyncMock(return_value="detail")

    async def create(self, plan: str) -> Any:
        return await self.ops.create_organization(
            user_id=generate_id(),
            name="Acme",
            slug="acme",
            owner_email="owner@acme.test",
            plan=plan,
            search_indexer=MagicMock(),
        )

    @property
    def created_plan(self) -> str:
        return self.bootstrap.await_args.kwargs["plan"]


@pytest.fixture
def creator() -> Iterator[_Creator]:
    target = _Creator()
    with (
        patch(f"{_MODULE}.check_rate_limit", AsyncMock()),
        patch(f"{_MODULE}.ensure_slug_available", AsyncMock()),
        patch(f"{_MODULE}.OrganizationOperations", return_value=MagicMock(create=target.bootstrap)),
    ):
        yield target


class TestBillingOff:
    async def test_the_operator_sets_plan_and_cap(self, directory: _Directory) -> None:
        assert await directory.update(plan="enterprise", max_members=250) == "detail"

        assert (directory.org.plan, directory.org.max_members) == ("enterprise", 250)
        assert directory.audit.await_args.kwargs["details"]["changed_keys"] == [
            "plan",
            "max_members",
        ]
        directory.session.commit.assert_awaited_once()

    @pytest.mark.parametrize(("requested", "stored"), [("Enterprise", "enterprise"), ("", "free")])
    async def test_a_new_organization_keeps_the_plan_the_operator_picked(
        self, creator: _Creator, requested: str, stored: str
    ) -> None:
        assert await creator.create(requested) == "detail"

        assert creator.created_plan == stored


class TestBillingOn:
    @pytest.fixture(autouse=True)
    def billing(self, enable_billing: Callable[..., None]) -> None:
        enable_billing()

    @pytest.mark.parametrize(
        "fields",
        [{"plan": "enterprise"}, {"max_members": 250}, {"max_members": 0}],
        ids=["plan", "cap", "uncap"],
    )
    async def test_a_cap_change_is_refused_before_anything_is_written(
        self, directory: _Directory, fields: dict[str, Any]
    ) -> None:
        with pytest.raises(BillingCapsManagedError):
            await directory.update(name="Acme Renamed", **fields)

        assert (directory.org.plan, directory.org.max_members) == ("free", 10)
        directory.audit.assert_not_awaited()
        directory.session.commit.assert_not_awaited()

    async def test_unchanged_caps_beside_other_edits_pass(self, directory: _Directory) -> None:
        await directory.update(name="Acme Renamed", plan="free", max_members=10)

        assert directory.org.name == "Acme Renamed"
        assert directory.audit.await_args.kwargs["details"]["changed_keys"] == ["name"]
        directory.session.commit.assert_awaited_once()

    @pytest.mark.parametrize("plan", ["team", "business", "enterprise"])
    async def test_a_new_organization_on_another_plan_is_refused_before_anything_is_written(
        self, creator: _Creator, plan: str
    ) -> None:
        with pytest.raises(BillingCapsManagedError):
            await creator.create(plan)

        creator.session.execute.assert_not_awaited()
        creator.bootstrap.assert_not_awaited()

    @pytest.mark.parametrize("plan", ["", "free", " Free "])
    async def test_a_new_organization_on_free_is_created(self, creator: _Creator, plan: str) -> None:
        assert await creator.create(plan) == "detail"

        assert creator.created_plan == "free"


@pytest.fixture
def operator() -> Iterator[None]:
    token = set_current_principal(
        AuthenticatedPrincipal(
            user_id=generate_id(),
            organization_id=None,
            session_id=None,
            token_version=None,
            full_name="",
            avatar_key="",
        )
    )
    yield
    reset_current_principal(token)


@pytest.fixture
def handlers(operator: None) -> Iterator[SystemOrganizationsHandlers]:
    """The real handlers over a stub session; the operator passes the system admin gate."""
    session = MagicMock()
    session.execute = AsyncMock()
    session.commit = AsyncMock()

    @asynccontextmanager
    async def open_session() -> AsyncGenerator[MagicMock]:
        yield session

    users = MagicMock(require_system_admin=AsyncMock())
    with (
        patch(f"{_HANDLERS}.open_session", open_session),
        patch(f"{_MODULE}.UserOperations", return_value=users),
        patch(f"{_MODULE}.check_rate_limit", AsyncMock()),
        patch(f"{_MODULE}.OrganizationOperations") as bootstrap,
    ):
        yield SystemOrganizationsHandlers(search_indexer=MagicMock(), call_lifecycle=AsyncMock())
    bootstrap.assert_not_called()
    session.commit.assert_not_awaited()


def _context(method: str) -> SimpleNamespace:
    return SimpleNamespace(method=SimpleNamespace(name=f"{_SERVICE}/{method}"))


def _assert_caps_managed(refused: ConnectError) -> None:
    assert refused.code is Code.FAILED_PRECONDITION
    sent = [(detail.type_name, detail.message_bytes) for detail in refused.details]
    expected = error_info_detail(BillingReason.CAPS_MANAGED.value)
    assert sent == [(expected.type_name, expected.message_bytes)]


class TestHandlersWithBillingOn:
    @pytest.fixture(autouse=True)
    def billing(self, enable_billing: Callable[..., None]) -> None:
        enable_billing()

    async def test_create_on_a_paid_plan_answers_billing_caps_managed(
        self, handlers: SystemOrganizationsHandlers
    ) -> None:
        request = CreateOrganizationRequest(
            name="Acme", slug="acme", owner_email="owner@acme.test", plan="team"
        )

        with pytest.raises(ConnectError) as refused:
            await LoggingInterceptor().intercept_unary(
                handlers.create_organization, request, _context("CreateOrganization")
            )

        _assert_caps_managed(refused.value)

    async def test_an_edit_of_the_member_cap_answers_billing_caps_managed(
        self, handlers: SystemOrganizationsHandlers
    ) -> None:
        org = _org()
        request = UpdateOrganizationRequest(
            organization_id=str(org.id), reason="support ticket", max_members=250
        )

        with (
            patch.object(PlatformDirectoryOperations, "_require_org", AsyncMock(return_value=org)),
            pytest.raises(ConnectError) as refused,
        ):
            await LoggingInterceptor().intercept_unary(
                handlers.update_organization, request, _context("UpdateOrganization")
            )

        _assert_caps_managed(refused.value)
        assert org.max_members == 10
