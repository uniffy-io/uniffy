"""`superadmin.v1.PlatformBillingService`; the system admin gate lives in the operations."""

from uuid import UUID

from connectrpc.request import RequestContext
from uniffy_proto.superadmin.v1.platform_billing_pb import (
    ClearCompPlanRequest,
    ClearCompPlanResponse,
    ClearCustomPriceRequest,
    ClearCustomPriceResponse,
    ClearSpecialTermsRequest,
    ClearSpecialTermsResponse,
    ListBillingAccountsRequest,
    ListBillingAccountsResponse,
    ListPlanTermsRequest,
    ListPlanTermsResponse,
    MoveAllToCurrentPriceRequest,
    MoveAllToCurrentPriceResponse,
    MoveToCurrentPriceRequest,
    MoveToCurrentPriceResponse,
    PublishPlanTermsRequest,
    PublishPlanTermsResponse,
    SetCompPlanRequest,
    SetCompPlanResponse,
    SetCustomPriceRequest,
    SetCustomPriceResponse,
    SetSpecialTermsRequest,
    SetSpecialTermsResponse,
)

from uniffy.core.auth.principal import current_user_id
from uniffy.core.converters.proto import timestamp_to_datetime
from uniffy.core.errors import ValidationError
from uniffy.domains.billing.catalog import BILLING_CATALOG
from uniffy.domains.billing.converters import offer_to_proto, plan_from_proto
from uniffy.domains.billing.platform.converters import (
    row_to_proto,
    summary_to_proto,
    terms_from_proto,
)
from uniffy.domains.billing.platform.egress import EGRESS_PRICE_CALLS, create_terms_price
from uniffy.domains.billing.platform.operations import PlatformBillingOperations
from uniffy.domains.billing.platform.prices import PlatformPriceOperations
from uniffy.domains.billing.platform.terms import PlatformTermsOperations
from uniffy.infrastructure.database import open_session


def _organization_id(value: str) -> UUID:
    try:
        return UUID(value)
    except ValueError:
        raise ValidationError("organization_id", "Not a valid organization id") from None


def _optional(request: SetSpecialTermsRequest, field: str) -> int | None:
    return getattr(request, field) if request.has_field(field) else None


class PlatformBillingHandlers:
    async def list_billing_accounts(
        self, request: ListBillingAccountsRequest, ctx: RequestContext
    ) -> ListBillingAccountsResponse:
        user_id = current_user_id()
        async with open_session() as session:
            page = await PlatformBillingOperations(session).list_accounts(
                actor_user_id=user_id,
                search=request.search,
                over_limit=request.over_limit,
                page_size=request.page_size,
                cursor=request.cursor if request.has_field("cursor") else None,
            )
        return ListBillingAccountsResponse(
            accounts=[row_to_proto(row) for row in page.rows],
            next_cursor=page.next_cursor,
            plans=[offer_to_proto(offer) for offer in page.plans],
        )

    async def set_comp_plan(
        self, request: SetCompPlanRequest, ctx: RequestContext
    ) -> SetCompPlanResponse:
        user_id = current_user_id()
        organization_id = _organization_id(request.organization_id)
        until = timestamp_to_datetime(request.until) if request.has_field("until") else None
        async with open_session() as session:
            row = await PlatformBillingOperations(session).set_comp(
                actor_user_id=user_id,
                organization_id=organization_id,
                plan=plan_from_proto(request.plan),
                seats=request.seats,
                until=until,
                reason=request.reason,
            )
        return SetCompPlanResponse(account=row_to_proto(row))

    async def clear_comp_plan(
        self, request: ClearCompPlanRequest, ctx: RequestContext
    ) -> ClearCompPlanResponse:
        user_id = current_user_id()
        organization_id = _organization_id(request.organization_id)
        async with open_session() as session:
            row = await PlatformBillingOperations(session).clear_comp(
                actor_user_id=user_id,
                organization_id=organization_id,
                reason=request.reason,
            )
        return ClearCompPlanResponse(account=row_to_proto(row))

    async def list_plan_terms(
        self, request: ListPlanTermsRequest, ctx: RequestContext
    ) -> ListPlanTermsResponse:
        user_id = current_user_id()
        async with open_session() as session:
            summaries = await PlatformTermsOperations(session, create_terms_price).list_plan_terms(
                actor_user_id=user_id
            )
        return ListPlanTermsResponse(
            plans=[summary_to_proto(summary) for summary in summaries],
            currency=BILLING_CATALOG.currency,
        )

    async def publish_plan_terms(
        self, request: PublishPlanTermsRequest, ctx: RequestContext
    ) -> PublishPlanTermsResponse:
        user_id = current_user_id()
        async with open_session() as session:
            summary = await PlatformTermsOperations(session, create_terms_price).publish(
                actor_user_id=user_id,
                plan=plan_from_proto(request.plan),
                terms=terms_from_proto(request.terms) if request.has_field("terms") else None,
                note=request.note,
            )
        return PublishPlanTermsResponse(plan=summary_to_proto(summary))

    async def set_special_terms(
        self, request: SetSpecialTermsRequest, ctx: RequestContext
    ) -> SetSpecialTermsResponse:
        user_id = current_user_id()
        organization_id = _organization_id(request.organization_id)
        until = timestamp_to_datetime(request.until) if request.has_field("until") else None
        async with open_session() as session:
            row = await PlatformBillingOperations(session).set_special_terms(
                actor_user_id=user_id,
                organization_id=organization_id,
                extra_members=_optional(request, "extra_members"),
                extra_storage_gib=_optional(request, "extra_storage_gib"),
                min_seats=_optional(request, "min_seats"),
                max_seats=_optional(request, "max_seats"),
                until=until,
                reason=request.reason,
            )
        return SetSpecialTermsResponse(account=row_to_proto(row))

    async def clear_special_terms(
        self, request: ClearSpecialTermsRequest, ctx: RequestContext
    ) -> ClearSpecialTermsResponse:
        user_id = current_user_id()
        organization_id = _organization_id(request.organization_id)
        async with open_session() as session:
            row = await PlatformBillingOperations(session).clear_special_terms(
                actor_user_id=user_id,
                organization_id=organization_id,
                reason=request.reason,
            )
        return ClearSpecialTermsResponse(account=row_to_proto(row))

    async def set_custom_price(
        self, request: SetCustomPriceRequest, ctx: RequestContext
    ) -> SetCustomPriceResponse:
        user_id = current_user_id()
        organization_id = _organization_id(request.organization_id)
        async with open_session() as session:
            row = await PlatformPriceOperations(session, EGRESS_PRICE_CALLS).set_custom_price(
                actor_user_id=user_id,
                organization_id=organization_id,
                plan=plan_from_proto(request.plan),
                unit_amount=request.unit_amount,
                reason=request.reason,
            )
        return SetCustomPriceResponse(account=row_to_proto(row))

    async def clear_custom_price(
        self, request: ClearCustomPriceRequest, ctx: RequestContext
    ) -> ClearCustomPriceResponse:
        user_id = current_user_id()
        organization_id = _organization_id(request.organization_id)
        async with open_session() as session:
            row = await PlatformPriceOperations(session, EGRESS_PRICE_CALLS).clear_custom_price(
                actor_user_id=user_id,
                organization_id=organization_id,
                plan=plan_from_proto(request.plan),
                reason=request.reason,
            )
        return ClearCustomPriceResponse(account=row_to_proto(row))

    async def move_to_current_price(
        self, request: MoveToCurrentPriceRequest, ctx: RequestContext
    ) -> MoveToCurrentPriceResponse:
        user_id = current_user_id()
        organization_id = _organization_id(request.organization_id)
        async with open_session() as session:
            row = await PlatformPriceOperations(session, EGRESS_PRICE_CALLS).move_to_current_price(
                actor_user_id=user_id,
                organization_id=organization_id,
                reason=request.reason,
                apply_current_terms=request.apply_current_terms,
            )
        return MoveToCurrentPriceResponse(account=row_to_proto(row))

    async def move_all_to_current_price(
        self, request: MoveAllToCurrentPriceRequest, ctx: RequestContext
    ) -> MoveAllToCurrentPriceResponse:
        user_id = current_user_id()
        async with open_session() as session:
            queued = await PlatformPriceOperations(
                session, EGRESS_PRICE_CALLS
            ).move_all_to_current_price(
                actor_user_id=user_id,
                plan=plan_from_proto(request.plan),
                reason=request.reason,
                apply_current_terms=request.apply_current_terms,
            )
        return MoveAllToCurrentPriceResponse(queued=queued)
