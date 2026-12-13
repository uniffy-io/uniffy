"""`billing.v1.BillingService`; domain errors reach the interceptor, which adds code and reason."""

from connectrpc.request import RequestContext
from uniffy_proto.billing.v1.billing_pb import (
    CancelSubscriptionRequest,
    CancelSubscriptionResponse,
    ConfirmCheckoutRequest,
    ConfirmCheckoutResponse,
    CreatePortalSessionRequest,
    CreatePortalSessionResponse,
    DiscardPendingChangeRequest,
    DiscardPendingChangeResponse,
    GetBillingRequest,
    GetBillingResponse,
    ListInvoicesRequest,
    ListInvoicesResponse,
    PreviewSubscriptionChangeRequest,
    PreviewSubscriptionChangeResponse,
    ResumeSubscriptionRequest,
    ResumeSubscriptionResponse,
    StartCheckoutRequest,
    StartCheckoutResponse,
    UpdateSubscriptionRequest,
    UpdateSubscriptionResponse,
)

from uniffy.core.auth.principal import current_user_id, resolve_organization_id
from uniffy.domains.billing.converters import (
    account_to_proto,
    checkout_return_from_proto,
    invoice_to_proto,
    offer_to_proto,
    payment_issue_to_proto,
    plan_from_proto,
    preview_to_proto,
    usage_to_proto,
)
from uniffy.domains.billing.operations import BillingOperations
from uniffy.infrastructure.database import open_session


class BillingHandlers:
    async def get_billing(
        self, request: GetBillingRequest, ctx: RequestContext
    ) -> GetBillingResponse:
        user_id = current_user_id()
        organization_id = resolve_organization_id(request.organization_id)
        async with open_session() as session:
            overview = await BillingOperations(session).get_billing(user_id, organization_id)
        return GetBillingResponse(
            account=account_to_proto(overview.account),
            plans=[offer_to_proto(offer) for offer in overview.offers],
            usage=usage_to_proto(overview.usage),
            can_manage=overview.can_manage,
        )

    async def start_checkout(
        self, request: StartCheckoutRequest, ctx: RequestContext
    ) -> StartCheckoutResponse:
        user_id = current_user_id()
        organization_id = resolve_organization_id(request.organization_id)
        async with open_session() as session:
            url = await BillingOperations(session).start_checkout(
                user_id,
                organization_id,
                plan_from_proto(request.plan),
                request.seats,
                checkout_return_from_proto(request.return_to),
            )
        return StartCheckoutResponse(checkout_url=url)

    async def confirm_checkout(
        self, request: ConfirmCheckoutRequest, ctx: RequestContext
    ) -> ConfirmCheckoutResponse:
        user_id = current_user_id()
        organization_id = resolve_organization_id(request.organization_id)
        async with open_session() as session:
            applied, account = await BillingOperations(session).confirm_checkout(
                user_id, organization_id, request.session_id
            )
        return ConfirmCheckoutResponse(applied=applied, account=account_to_proto(account))

    async def preview_subscription_change(
        self, request: PreviewSubscriptionChangeRequest, ctx: RequestContext
    ) -> PreviewSubscriptionChangeResponse:
        user_id = current_user_id()
        organization_id = resolve_organization_id(request.organization_id)
        async with open_session() as session:
            preview = await BillingOperations(session).preview_change(
                user_id,
                organization_id,
                plan_from_proto(request.plan),
                request.seats if request.has_field("seats") else None,
            )
        return preview_to_proto(preview)

    async def update_subscription(
        self, request: UpdateSubscriptionRequest, ctx: RequestContext
    ) -> UpdateSubscriptionResponse:
        user_id = current_user_id()
        organization_id = resolve_organization_id(request.organization_id)
        async with open_session() as session:
            account, hold = await BillingOperations(session).update_subscription(
                user_id,
                organization_id,
                plan_from_proto(request.plan),
                request.seats if request.has_field("seats") else None,
            )
        if hold is None:
            return UpdateSubscriptionResponse(account=account_to_proto(account))
        return UpdateSubscriptionResponse(
            account=account_to_proto(account),
            payment_pending=True,
            payment_issue=payment_issue_to_proto(hold.issue),
            payment_url=hold.url,
        )

    async def discard_pending_change(
        self, request: DiscardPendingChangeRequest, ctx: RequestContext
    ) -> DiscardPendingChangeResponse:
        user_id = current_user_id()
        organization_id = resolve_organization_id(request.organization_id)
        async with open_session() as session:
            discarded, account = await BillingOperations(session).discard_pending_change(
                user_id, organization_id
            )
        return DiscardPendingChangeResponse(discarded=discarded, account=account_to_proto(account))

    async def cancel_subscription(
        self, request: CancelSubscriptionRequest, ctx: RequestContext
    ) -> CancelSubscriptionResponse:
        user_id = current_user_id()
        organization_id = resolve_organization_id(request.organization_id)
        async with open_session() as session:
            account = await BillingOperations(session).cancel_subscription(user_id, organization_id)
        return CancelSubscriptionResponse(account=account_to_proto(account))

    async def resume_subscription(
        self, request: ResumeSubscriptionRequest, ctx: RequestContext
    ) -> ResumeSubscriptionResponse:
        user_id = current_user_id()
        organization_id = resolve_organization_id(request.organization_id)
        async with open_session() as session:
            account = await BillingOperations(session).resume_subscription(user_id, organization_id)
        return ResumeSubscriptionResponse(account=account_to_proto(account))

    async def create_portal_session(
        self, request: CreatePortalSessionRequest, ctx: RequestContext
    ) -> CreatePortalSessionResponse:
        user_id = current_user_id()
        organization_id = resolve_organization_id(request.organization_id)
        async with open_session() as session:
            url = await BillingOperations(session).create_portal_session(user_id, organization_id)
        return CreatePortalSessionResponse(url=url)

    async def list_invoices(
        self, request: ListInvoicesRequest, ctx: RequestContext
    ) -> ListInvoicesResponse:
        user_id = current_user_id()
        organization_id = resolve_organization_id(request.organization_id)
        async with open_session() as session:
            invoices = await BillingOperations(session).list_invoices(
                user_id, organization_id, request.limit
            )
        return ListInvoicesResponse(invoices=[invoice_to_proto(invoice) for invoice in invoices])
