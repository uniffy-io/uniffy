import { timestampDate, type Timestamp } from "@bufbuild/protobuf/wkt";
import {
  BillingInvoiceStatus as ProtoInvoiceStatus,
  BillingPaymentIssue as ProtoPaymentIssue,
  BillingPlan as ProtoPlan,
  BillingStatus as ProtoStatus,
  CheckoutReturn as ProtoCheckoutReturn,
} from "@uniffy/proto/billing/v1/billing_pb";
import type {
  BillingAccount as ProtoAccount,
  BillingInvoice as ProtoInvoice,
  BillingPlanOffer as ProtoOffer,
  BillingUsage as ProtoUsage,
  GetBillingResponse,
  PreviewSubscriptionChangeResponse,
  UpdateSubscriptionResponse,
} from "@uniffy/proto/billing/v1/billing_pb";
import {
  FREE_PLAN_ID,
  type BillingAccountInfo,
  type BillingInvoiceInfo,
  type BillingInvoiceStatusId,
  type BillingOverview,
  type BillingPlanId,
  type BillingPlanOfferInfo,
  type BillingStatusId,
  type BillingUsageInfo,
  type CheckoutReturnId,
  type PaymentIssueId,
  type SubscriptionPreviewInfo,
  type SubscriptionUpdateResult,
} from "@/features/billing/types/billing";

const PLAN_FROM_PROTO: Record<ProtoPlan, BillingPlanId | null> = {
  [ProtoPlan.UNSPECIFIED]: null,
  [ProtoPlan.FREE]: FREE_PLAN_ID,
  [ProtoPlan.TEAM]: "team",
  [ProtoPlan.BUSINESS]: "business",
};

export const PLAN_TO_PROTO: Record<BillingPlanId, ProtoPlan> = {
  free: ProtoPlan.FREE,
  team: ProtoPlan.TEAM,
  business: ProtoPlan.BUSINESS,
};

export const CHECKOUT_RETURN_TO_PROTO: Record<CheckoutReturnId, ProtoCheckoutReturn> = {
  billing: ProtoCheckoutReturn.BILLING,
  onboarding: ProtoCheckoutReturn.ONBOARDING,
};

const STATUS_FROM_PROTO: Record<ProtoStatus, BillingStatusId> = {
  [ProtoStatus.UNSPECIFIED]: "none",
  [ProtoStatus.NONE]: "none",
  [ProtoStatus.ACTIVE]: "active",
  [ProtoStatus.TRIALING]: "trialing",
  [ProtoStatus.PAST_DUE]: "past_due",
  [ProtoStatus.UNPAID]: "unpaid",
  [ProtoStatus.CANCELED]: "canceled",
  [ProtoStatus.INCOMPLETE]: "incomplete",
  [ProtoStatus.INCOMPLETE_EXPIRED]: "incomplete_expired",
  [ProtoStatus.PAUSED]: "paused",
};

const INVOICE_STATUS_FROM_PROTO: Record<ProtoInvoiceStatus, BillingInvoiceStatusId> = {
  [ProtoInvoiceStatus.UNSPECIFIED]: "unknown",
  [ProtoInvoiceStatus.DRAFT]: "draft",
  [ProtoInvoiceStatus.OPEN]: "open",
  [ProtoInvoiceStatus.PAID]: "paid",
  [ProtoInvoiceStatus.UNCOLLECTIBLE]: "uncollectible",
  [ProtoInvoiceStatus.VOID]: "void",
};

/** A plan the server left unset reads as Free, the plan an organization holds without billing. */
export function planFromProto(plan: ProtoPlan): BillingPlanId {
  return PLAN_FROM_PROTO[plan] ?? FREE_PLAN_ID;
}

export function optionalPlanFromProto(plan: ProtoPlan | undefined): BillingPlanId | null {
  return plan === undefined ? null : PLAN_FROM_PROTO[plan];
}

export function statusFromProto(status: ProtoStatus): BillingStatusId {
  return STATUS_FROM_PROTO[status] ?? "none";
}

function isoFromProto(timestamp: Timestamp | undefined): string | null {
  return timestamp ? timestampDate(timestamp).toISOString() : null;
}

function numberOrNull(value: number | bigint | undefined): number | null {
  return value === undefined ? null : Number(value);
}

export function accountFromProto(account: ProtoAccount | undefined): BillingAccountInfo {
  return {
    effectivePlan: planFromProto(account?.effectivePlan ?? ProtoPlan.FREE),
    effectiveSeats: numberOrNull(account?.effectiveSeats),
    plan: planFromProto(account?.plan ?? ProtoPlan.FREE),
    status: statusFromProto(account?.status ?? ProtoStatus.NONE),
    seats: numberOrNull(account?.seats),
    currentPeriodEnd: isoFromProto(account?.currentPeriodEnd),
    cancelAtPeriodEnd: account?.cancelAtPeriodEnd ?? false,
    compPlan: optionalPlanFromProto(account?.compPlan),
    compUntil: isoFromProto(account?.compUntil),
    hasCustomer: account?.hasCustomer ?? false,
    unitAmount: numberOrNull(account?.unitAmount),
    extraMembers: numberOrNull(account?.extraMembers),
    extraStorageGib: numberOrNull(account?.extraStorageGib),
    specialUntil: isoFromProto(account?.specialUntil),
    pendingPlan: optionalPlanFromProto(account?.pendingPlan),
    pendingSeats: numberOrNull(account?.pendingSeats),
    pendingExpiresAt: isoFromProto(account?.pendingExpiresAt),
    pendingInvoiceId: account?.pendingInvoiceId || null,
  };
}

const PAYMENT_ISSUE_FROM_PROTO: Record<ProtoPaymentIssue, PaymentIssueId> = {
  [ProtoPaymentIssue.UNSPECIFIED]: "unknown",
  [ProtoPaymentIssue.AUTHENTICATION_REQUIRED]: "authentication_required",
  [ProtoPaymentIssue.DECLINED]: "declined",
};

export function subscriptionUpdateFromProto(
  response: UpdateSubscriptionResponse,
): SubscriptionUpdateResult {
  return {
    account: accountFromProto(response.account),
    payment: response.paymentPending
      ? {
          issue: PAYMENT_ISSUE_FROM_PROTO[response.paymentIssue] ?? "unknown",
          url: response.paymentUrl || null,
        }
      : null,
  };
}

/** Null for a plan this client does not know, so a newer server catalog never renders a blank tile. */
export function offerFromProto(offer: ProtoOffer): BillingPlanOfferInfo | null {
  const plan = PLAN_FROM_PROTO[offer.plan];
  if (!plan) return null;
  return {
    plan,
    name: offer.name,
    selfServe: offer.selfServe,
    minSeats: offer.minSeats,
    maxSeats: offer.maxSeats,
    memberCap: numberOrNull(offer.memberCap),
    storageBytes: Number(offer.storageBytes),
    storagePerSeat: offer.storagePerSeat,
    unitAmount: numberOrNull(offer.unitAmount),
    currency: offer.currency,
    available: offer.available,
    customPrice: offer.customPrice,
  };
}

/** The plan catalog as GetBilling and the platform list send it, minus plans this client does not know. */
export function offersFromProto(offers: readonly ProtoOffer[]): BillingPlanOfferInfo[] {
  return offers
    .map(offerFromProto)
    .filter((offer): offer is BillingPlanOfferInfo => offer !== null);
}

export function usageFromProto(usage: ProtoUsage | undefined): BillingUsageInfo {
  return {
    activeMembers: usage?.activeMembers ?? 0,
    pendingInvitations: usage?.pendingInvitations ?? 0,
    maxMembers: numberOrNull(usage?.maxMembers),
    storageUsedBytes: Number(usage?.storageUsedBytes ?? 0),
    storageQuotaBytes: numberOrNull(usage?.storageQuotaBytes),
  };
}

export function overviewFromProto(response: GetBillingResponse): BillingOverview {
  return {
    account: accountFromProto(response.account),
    plans: offersFromProto(response.plans),
    usage: usageFromProto(response.usage),
    canManage: response.canManage,
  };
}

export function invoiceFromProto(invoice: ProtoInvoice): BillingInvoiceInfo {
  return {
    id: invoice.id,
    number: invoice.number,
    status: INVOICE_STATUS_FROM_PROTO[invoice.status] ?? "unknown",
    amountDue: Number(invoice.amountDue),
    currency: invoice.currency,
    createdAt: isoFromProto(invoice.createdAt),
    periodStart: isoFromProto(invoice.periodStart),
    periodEnd: isoFromProto(invoice.periodEnd),
    hostedInvoiceUrl: invoice.hostedInvoiceUrl || null,
    invoicePdfUrl: invoice.invoicePdfUrl || null,
  };
}

export function previewFromProto(
  response: PreviewSubscriptionChangeResponse,
): SubscriptionPreviewInfo {
  return {
    plan: planFromProto(response.plan),
    seats: response.seats,
    increase: response.increase,
    chargedNow: Number(response.chargedNow),
    nextInvoiceCredit: Number(response.nextInvoiceCredit),
    nextAmount: Number(response.nextAmount),
    currency: response.currency,
    nextAt: isoFromProto(response.nextAt),
  };
}
