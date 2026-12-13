import type {
  BillingAccountInfo,
  BillingPlanId,
  BillingPlanOfferInfo,
  BillingStatusId,
  BillingUsageInfo,
} from "@/features/billing/types/billing";
import { countLabel } from "@/features/billing/utils/seats";
import { formatDateFull, formatFileSize } from "@/shared/utils/dateFormatting";

/** Statuses whose subscription the owner may change, cancel or resume; past due holds during retries. */
const PLAN_HOLDING_STATUSES: ReadonlySet<BillingStatusId> = new Set([
  "active",
  "trialing",
  "past_due",
]);

/** Statuses with no subscription Stripe still holds, so a new checkout cannot double bill. */
const ENDED_STATUSES: ReadonlySet<BillingStatusId> = new Set([
  "none",
  "canceled",
  "incomplete_expired",
]);

/** Any subscription Stripe still holds, paid up or not; the server refuses a second checkout. */
export function hasLiveSubscription(account: BillingAccountInfo): boolean {
  return !ENDED_STATUSES.has(account.status);
}

/** A subscription the owner can change, cancel or resume from the billing page. */
export function holdsPlan(account: BillingAccountInfo): boolean {
  return PLAN_HOLDING_STATUSES.has(account.status);
}

/** Stripe failed to collect a payment; the owner fixes the card in the customer portal. */
export function needsPaymentAttention(account: BillingAccountInfo): boolean {
  return account.status === "past_due" || account.status === "unpaid";
}

export function compActive(account: BillingAccountInfo): boolean {
  return account.compPlan !== null;
}

/** Active members above the member cap; nobody is removed, new invitations stop. */
export function isOverMemberLimit(activeMembers: number, maxMembers?: number | null): boolean {
  return maxMembers !== null && maxMembers !== undefined && activeMembers > maxMembers;
}

/** Storage above the quota; nothing is deleted, new uploads stop. */
export function isOverStorageLimit(usedBytes: number, quotaBytes?: number | null): boolean {
  return quotaBytes !== null && quotaBytes !== undefined && usedBytes > quotaBytes;
}

export function isOverLimit(usage: BillingUsageInfo): boolean {
  return (
    isOverMemberLimit(usage.activeMembers, usage.maxMembers) ||
    isOverStorageLimit(usage.storageUsedBytes, usage.storageQuotaBytes)
  );
}

export function findOffer(
  plans: readonly BillingPlanOfferInfo[],
  plan: BillingPlanId,
): BillingPlanOfferInfo | null {
  return plans.find((offer) => offer.plan === plan) ?? null;
}

/** Plan names come from the server catalog, so a renamed plan reads the same on every page. */
const PLAN_ORDER: Record<BillingPlanId, number> = { free: 0, team: 1, business: 2 };

/** Free first, then the paid plans from the smallest up. */
export function orderedOffers(plans: readonly BillingPlanOfferInfo[]): BillingPlanOfferInfo[] {
  return [...plans].sort((a, b) => PLAN_ORDER[a.plan] - PLAN_ORDER[b.plan]);
}

export function planName(plan: BillingPlanId, plans: readonly BillingPlanOfferInfo[]): string {
  return findOffer(plans, plan)?.name || "Unknown plan";
}

export interface PaymentNotice {
  unpaid: boolean;
  title: string;
  detail: string;
}

/** The billing page and the app banner word a payment Stripe could not collect the same way. */
export function paymentNotice(
  account: BillingAccountInfo,
  plans: readonly BillingPlanOfferInfo[],
): PaymentNotice | null {
  if (!needsPaymentAttention(account)) return null;
  const plan = planName(account.plan, plans);
  if (account.status === "unpaid") {
    return {
      unpaid: true,
      title: "Subscription unpaid",
      detail: `The last payments failed, so the organization is on Free for now. Update the payment method to restore ${plan}.`,
    };
  }
  return {
    unpaid: false,
    title: "Payment failed",
    detail: `The last payment could not be collected. Update the payment method to keep ${plan}.`,
  };
}

/** Plan terms count storage in whole GiB; the offers and usage carry bytes. */
export const BYTES_PER_GIB = 1024 ** 3;

/** Currency is catalog wide, so Free and plans without a price read in the same money. */
export function catalogCurrency(plans: readonly BillingPlanOfferInfo[]): string | null {
  return plans.find((offer) => offer.currency)?.currency ?? null;
}

export interface MonthlyTotal {
  amount: number;
  currency: string;
  seats: number;
  unitAmount: number;
}

/**
 * Seats times the price the subscription pays, which may be an older price than the plan's
 * current one; null without a priced subscription.
 */
export function monthlyTotal(
  account: BillingAccountInfo,
  plans: readonly BillingPlanOfferInfo[],
): MonthlyTotal | null {
  if (!holdsPlan(account) || account.seats === null || account.unitAmount === null) return null;
  return {
    amount: account.seats * account.unitAmount,
    currency: findOffer(plans, account.plan)?.currency || catalogCurrency(plans) || "",
    seats: account.seats,
    unitAmount: account.unitAmount,
  };
}

/** A seat change keeps the price the subscription pays; a plan switch takes the new plan's price. */
export function changeUnitAmount(
  account: BillingAccountInfo,
  offer: BillingPlanOfferInfo,
): number | null {
  return offer.plan === account.plan ? account.unitAmount : offer.unitAmount;
}

/** What the live subscription on this plan pays per seat, when that is not the plan's price here. */
export function subscribedPriceBehind(
  account: BillingAccountInfo,
  offer: BillingPlanOfferInfo,
): number | null {
  if (!holdsPlan(account) || account.plan !== offer.plan || account.unitAmount === null) {
    return null;
  }
  return account.unitAmount === offer.unitAmount ? null : account.unitAmount;
}

export type AccountExtras = Pick<
  BillingAccountInfo,
  "extraMembers" | "extraStorageGib" | "specialUntil"
>;

/** ["20 extra members", "500 GB extra storage"], skipping an extra that is unset or zero. */
export function extrasParts(
  extraMembers: number | null | undefined,
  extraStorageGib: number | null | undefined,
): string[] {
  const parts: string[] = [];
  if (extraMembers) parts.push(countLabel(extraMembers, "extra member"));
  if (extraStorageGib) {
    parts.push(`${formatFileSize(extraStorageGib * BYTES_PER_GIB)} extra storage`);
  }
  return parts;
}

/** "Includes 20 extra members and 500 GB extra storage until Mar 1, 2027."; null without extras. */
export function extrasNotice(account: AccountExtras): string | null {
  const parts = extrasParts(account.extraMembers, account.extraStorageGib);
  if (parts.length === 0) return null;
  const until = account.specialUntil ? ` until ${formatDateFull(account.specialUntil)}` : "";
  return `Includes ${parts.join(" and ")}${until}.`;
}

export type StatusTone = "default" | "info" | "success" | "warning" | "danger";

export const STATUS_LABEL: Record<BillingStatusId, string> = {
  none: "No subscription",
  active: "Active",
  trialing: "Trial",
  past_due: "Past due",
  unpaid: "Unpaid",
  canceled: "Canceled",
  incomplete: "Incomplete",
  incomplete_expired: "Expired",
  paused: "Paused",
};

export const STATUS_TONE: Record<BillingStatusId, StatusTone> = {
  none: "default",
  active: "success",
  trialing: "info",
  past_due: "warning",
  unpaid: "danger",
  canceled: "default",
  incomplete: "warning",
  incomplete_expired: "default",
  paused: "default",
};
