"""Billing is all or nothing: dormant without Stripe settings, a boot failure when half set."""

from collections.abc import Callable

import pytest

from uniffy.core.types import generate_id
from uniffy.domains.billing.config import (
    API_KEY_ENV,
    DEFAULT_FREE_ORGS_PER_USER,
    FREE_ORGS_PER_USER_ENV,
    PORTAL_CONFIGURATION_ENV,
    TAX_MODE_ENV,
    WEBHOOK_SECRET_ENV,
    BillingConfigError,
    BillingTaxMode,
    CheckoutReturn,
    billing_enabled,
    checkout_cancel_url,
    checkout_success_url,
    load_billing_config,
    portal_return_url,
    require_billing_config,
)
from uniffy.domains.billing.errors import BillingDisabledError
from uniffy.tests.billing_settings import TEST_API_KEY, TEST_WEBHOOK_SECRET


class TestDormantByDefault:
    def test_nothing_set_keeps_billing_off(self) -> None:
        assert load_billing_config() is None
        assert billing_enabled() is False

    def test_optional_settings_alone_do_not_turn_it_on(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setenv(TAX_MODE_ENV, "automatic")

        assert billing_enabled() is False

    def test_a_billing_action_refuses_with_the_typed_reason(self) -> None:
        with pytest.raises(BillingDisabledError):
            require_billing_config()


class TestEnabled:
    def test_both_required_settings_turn_it_on(self, enable_billing: Callable[..., None]) -> None:
        enable_billing()

        config = require_billing_config()

        assert billing_enabled() is True
        assert config.tax_mode is BillingTaxMode.NONE
        assert config.portal_configuration_id is None

    def test_secrets_stay_out_of_the_repr(self, enable_billing: Callable[..., None]) -> None:
        enable_billing()

        rendered = repr(require_billing_config())

        assert TEST_API_KEY not in rendered
        assert TEST_WEBHOOK_SECRET not in rendered

    def test_tax_mode_and_portal_configuration_are_read(
        self, enable_billing: Callable[..., None]
    ) -> None:
        enable_billing(**{TAX_MODE_ENV: "Automatic", PORTAL_CONFIGURATION_ENV: "bpc_123"})

        config = require_billing_config()

        assert config.tax_mode is BillingTaxMode.AUTOMATIC
        assert config.portal_configuration_id == "bpc_123"


class TestMisconfigurationFailsTheBoot:
    @pytest.mark.parametrize(
        ("present", "value", "missing"),
        [
            (API_KEY_ENV, TEST_API_KEY, WEBHOOK_SECRET_ENV),
            (WEBHOOK_SECRET_ENV, TEST_WEBHOOK_SECRET, API_KEY_ENV),
        ],
    )
    def test_half_set_names_the_missing_variable(
        self, monkeypatch: pytest.MonkeyPatch, present: str, value: str, missing: str
    ) -> None:
        monkeypatch.setenv(present, value)

        with pytest.raises(BillingConfigError) as failure:
            load_billing_config()

        assert str(failure.value).startswith(missing)
        assert value not in str(failure.value)

    @pytest.mark.parametrize(
        ("name", "value"),
        [
            (TAX_MODE_ENV, "sometimes"),
            (PORTAL_CONFIGURATION_ENV, "cfg_123"),
            (API_KEY_ENV, "pk_test_publishable"),
            (WEBHOOK_SECRET_ENV, "not_a_signing_secret"),
        ],
    )
    def test_invalid_values_are_refused_without_echoing_them(
        self, enable_billing: Callable[..., None], name: str, value: str
    ) -> None:
        enable_billing(**{name: value})

        with pytest.raises(BillingConfigError) as failure:
            load_billing_config()

        assert name in str(failure.value)
        assert value not in str(failure.value)


class TestFreeOrganizationLimit:
    @pytest.mark.parametrize("raw", [None, "", "  "])
    def test_unset_is_two(
        self, enable_billing: Callable[..., None], monkeypatch: pytest.MonkeyPatch, raw: str | None
    ) -> None:
        enable_billing()
        if raw is not None:
            monkeypatch.setenv(FREE_ORGS_PER_USER_ENV, raw)

        assert require_billing_config().free_orgs_per_user == DEFAULT_FREE_ORGS_PER_USER == 2

    @pytest.mark.parametrize(("raw", "limit"), [("1", 1), (" 7 ", 7), ("030", 30)])
    def test_a_positive_whole_number_is_read(
        self, enable_billing: Callable[..., None], raw: str, limit: int
    ) -> None:
        enable_billing(**{FREE_ORGS_PER_USER_ENV: raw})

        assert require_billing_config().free_orgs_per_user == limit

    # A fullwidth digit passes str.isdecimal and int() but is not a plain number.
    @pytest.mark.parametrize(
        "raw", ["0", "-1", "+3", "2.5", "1e3", "two", "\uff12", "9999999", "0x10"]
    )
    def test_anything_else_fails_the_boot(
        self, enable_billing: Callable[..., None], raw: str
    ) -> None:
        enable_billing(**{FREE_ORGS_PER_USER_ENV: raw})

        with pytest.raises(BillingConfigError) as failure:
            load_billing_config()

        assert FREE_ORGS_PER_USER_ENV in str(failure.value)
        assert raw not in str(failure.value)

    def test_billing_off_never_reads_it(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv(FREE_ORGS_PER_USER_ENV, "not a number")

        assert load_billing_config() is None


class TestReturnUrls:
    def test_urls_derive_from_the_base_url_and_name_the_organization(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setenv("UNIFFY_BASE_URL", "https://cloud.example.test/")
        organization_id = generate_id()

        assert checkout_success_url(organization_id, CheckoutReturn.BILLING) == (
            "https://cloud.example.test/admin/billing"
            f"?checkout=success&org={organization_id}&session_id={{CHECKOUT_SESSION_ID}}"
        )
        assert checkout_cancel_url(organization_id, CheckoutReturn.BILLING) == (
            f"https://cloud.example.test/admin/billing?checkout=cancel&org={organization_id}"
        )
        assert portal_return_url() == "https://cloud.example.test/admin/billing"

    def test_an_onboarding_checkout_returns_to_the_entry_flow(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setenv("UNIFFY_BASE_URL", "https://cloud.example.test")
        organization_id = generate_id()

        assert checkout_success_url(organization_id, CheckoutReturn.ONBOARDING) == (
            "https://cloud.example.test/onboarding"
            f"?checkout=success&org={organization_id}&session_id={{CHECKOUT_SESSION_ID}}"
        )
        assert checkout_cancel_url(organization_id, CheckoutReturn.ONBOARDING) == (
            f"https://cloud.example.test/onboarding?checkout=cancel&org={organization_id}"
        )
