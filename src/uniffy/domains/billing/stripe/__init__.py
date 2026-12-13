"""Stripe over the fixed-host outbound client; no SDK, every call on the egress fleet."""

from uniffy.domains.billing.stripe.client import (
    STRIPE_API_VERSION,
    StripeClient,
    StripeError,
    idempotency_key,
)
from uniffy.domains.billing.stripe.form import flatten_form, form_digest
from uniffy.domains.billing.stripe.signature import verify_signature

__all__ = [
    "STRIPE_API_VERSION",
    "StripeClient",
    "StripeError",
    "flatten_form",
    "form_digest",
    "idempotency_key",
    "verify_signature",
]
