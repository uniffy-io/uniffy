"""The customer portal configuration the provisioning script creates, found by its marker."""

from uniffy.domains.billing.stripe.client import StripeClient
from uniffy.domains.billing.stripe.objects import metadata, text

PORTAL_MARKER_KEY = "uniffy_config"
PORTAL_MARKER = "billing_portal"


async def find_marked_portal(stripe: StripeClient) -> str | None:
    """The account default may allow seat or plan changes that skip the seat floor, so only
    the configuration the script marks is ever handed to an owner.
    """
    for configuration in await stripe.list_portal_configurations():
        if metadata(configuration).get(PORTAL_MARKER_KEY) == PORTAL_MARKER:
            return text(configuration.get("id"))
    return None
