from uniffy_proto.superadmin.v1.platform_billing_pb import (
    PlanTerms as PlanTermsProto,
)
from uniffy_proto.superadmin.v1.platform_billing_pb import (
    PlanTermsSummary as PlanTermsSummaryProto,
)
from uniffy_proto.superadmin.v1.platform_billing_pb import (
    PlanTermsVersion,
    PlatformBillingAccount,
    PlatformCustomPrice,
    PlatformSpecialTerms,
)

from uniffy.core.converters.proto import datetime_to_timestamp, optional_timestamp
from uniffy.domains.billing.catalog import PlanTerms
from uniffy.domains.billing.converters import PLAN_TO_PROTO, STATUS_TO_PROTO
from uniffy.domains.billing.platform.rows import PlatformBillingRow
from uniffy.domains.billing.platform.terms import PlanTermsSummary, TermsEntry
from uniffy.domains.billing.special import SpecialTermsRecord


def row_to_proto(row: PlatformBillingRow) -> PlatformBillingAccount:
    account = row.account
    return PlatformBillingAccount(
        organization_id=str(row.organization_id),
        organization_name=row.name,
        organization_slug=row.slug,
        effective_plan=PLAN_TO_PROTO[account.entitlement.plan],
        status=STATUS_TO_PROTO[account.status],
        effective_seats=account.entitlement.seats,
        current_period_end=optional_timestamp(account.current_period_end),
        cancel_at_period_end=account.cancel_at_period_end,
        comp_plan=PLAN_TO_PROTO[account.comp_plan] if account.comp_plan is not None else None,
        comp_seats=account.comp_seats,
        comp_until=optional_timestamp(account.comp_until),
        comp_reason=account.comp_reason,
        active_members=row.active_members,
        max_members=row.max_members,
        storage_used_bytes=row.storage_used_bytes,
        storage_quota_bytes=row.storage_quota_bytes,
        over_limit=row.over_limit,
        special_terms=_special_to_proto(account.special) if account.special else None,
        custom_prices=[
            PlatformCustomPrice(
                plan=PLAN_TO_PROTO[price.plan],
                unit_amount=price.unit_amount,
                created_at=datetime_to_timestamp(price.created_at),
            )
            for price in row.custom_prices
        ],
        terms_version=account.terms_version,
        comp_terms_version=account.comp_terms_version,
        unit_amount=account.unit_amount,
        price_behind=row.price_behind,
        subscription_plan=(
            PLAN_TO_PROTO[account.subscription_plan]
            if account.subscription_plan is not None
            else None
        ),
    )


def terms_to_proto(terms: PlanTerms) -> PlanTermsProto:
    return PlanTermsProto(
        unit_amount=terms.unit_amount,
        min_seats=terms.min_seats,
        max_seats=terms.max_seats,
        member_cap=terms.member_cap,
        storage_gib=terms.storage_gib,
        storage_per_seat=terms.storage_per_seat,
    )


def terms_from_proto(terms: PlanTermsProto) -> PlanTerms:
    return PlanTerms(
        unit_amount=terms.unit_amount if terms.has_field("unit_amount") else None,
        min_seats=terms.min_seats if terms.has_field("min_seats") else None,
        max_seats=terms.max_seats if terms.has_field("max_seats") else None,
        member_cap=terms.member_cap if terms.has_field("member_cap") else None,
        storage_gib=terms.storage_gib,
        storage_per_seat=terms.storage_per_seat,
    )


def summary_to_proto(summary: PlanTermsSummary) -> PlanTermsSummaryProto:
    spec = summary.spec
    return PlanTermsSummaryProto(
        plan=PLAN_TO_PROTO[spec.plan],
        name=spec.name,
        self_serve=spec.self_serve,
        sold_per_seat=spec.sold_per_seat,
        current=_entry_to_proto(summary.current),
        history=[_entry_to_proto(entry) for entry in summary.history],
        pinned_older_count=summary.pinned_older_count,
        price_behind_count=summary.price_behind_count,
    )


def _entry_to_proto(entry: TermsEntry) -> PlanTermsVersion:
    version = entry.version
    return PlanTermsVersion(
        plan=PLAN_TO_PROTO[version.plan],
        version=version.version,
        terms=terms_to_proto(version.terms),
        stripe_price_id=version.stripe_price_id,
        note=entry.note,
        created_by=entry.created_by,
        created_at=optional_timestamp(entry.created_at),
    )


def _special_to_proto(record: SpecialTermsRecord) -> PlatformSpecialTerms:
    terms = record.terms
    return PlatformSpecialTerms(
        extra_members=terms.extra_members,
        extra_storage_gib=terms.extra_storage_gib,
        min_seats=terms.seat_range.min_seats if terms.seat_range else None,
        max_seats=terms.seat_range.max_seats if terms.seat_range else None,
        until=optional_timestamp(terms.until),
        reason=record.reason,
        set_at=optional_timestamp(record.set_at),
    )
