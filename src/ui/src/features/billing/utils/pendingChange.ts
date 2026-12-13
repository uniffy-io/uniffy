import type {
  BillingAccountInfo,
  BillingInvoiceInfo,
  BillingPlanId,
  BillingPlanOfferInfo,
  PaymentIssueId,
  SubscriptionUpdateResult,
} from "@/features/billing/types/billing";
import { countLabel } from "@/features/billing/utils/seats";
import { planName } from "@/features/billing/utils/subscription";
import { formatDateTimeFull } from "@/shared/utils/dateFormatting";

/** How long the page keeps asking after the owner opened the hosted page to pay. */
export const PAYMENT_WAIT_MS = 10 * 60_000;

export interface PendingChangeInfo {
  plan: BillingPlanId;
  seats: number;
  expiresAt: string;
  invoiceId: string | null;
}

/** The change waiting for payment; null when none waits or Stripe dropped it at its expiry. */
export function pendingChange(account: BillingAccountInfo, now: number): PendingChangeInfo | null {
  const { pendingPlan, pendingSeats, pendingExpiresAt } = account;
  if (!pendingPlan || pendingSeats === null || !pendingExpiresAt) return null;
  if (Date.parse(pendingExpiresAt) <= now) return null;
  return {
    plan: pendingPlan,
    seats: pendingSeats,
    expiresAt: pendingExpiresAt,
    invoiceId: account.pendingInvoiceId,
  };
}

/** "Change to 6 seats on Team waits for payment until Dec 14, 2026, 9:30 AM." */
export function pendingChangeNotice(
  account: BillingAccountInfo,
  plans: readonly BillingPlanOfferInfo[],
  change: PendingChangeInfo,
): string {
  const seats = countLabel(change.seats, "seat");
  const plan = planName(change.plan, plans);
  const what =
    change.plan === account.plan
      ? `Change to ${seats} on ${plan}`
      : `Switch to ${plan} with ${seats}`;
  return `${what} waits for payment until ${formatDateTimeFull(change.expiresAt)}.`;
}

/** Why the charge stopped, worded the same in the change dialog and on the plan card. */
export function paymentIssueMessage(issue: PaymentIssueId): string {
  switch (issue) {
    case "authentication_required":
      return "Your bank needs you to confirm this payment.";
    case "declined":
      return "Your card was declined. You can pay with another card on the payment page.";
    case "unknown":
      return "The payment did not go through.";
  }
}

/** The payment page button names what the owner does there. */
export function paymentActionLabel(issue: PaymentIssueId): string {
  return issue === "authentication_required" ? "Confirm payment" : "Pay invoice";
}

export type ChangeOutcome =
  | { kind: "applied" }
  | { kind: "waiting"; issue: PaymentIssueId; url: string | null };

export function changeOutcome(result: SubscriptionUpdateResult): ChangeOutcome {
  return result.payment
    ? { kind: "waiting", issue: result.payment.issue, url: result.payment.url }
    : { kind: "applied" };
}

/** The hosted page of the waiting change's invoice, from the invoice list only the owner gets. */
export function pendingInvoiceUrl(
  change: PendingChangeInfo | null,
  invoices: readonly BillingInvoiceInfo[],
): string | null {
  if (!change?.invoiceId) return null;
  const invoice = invoices.find((row) => row.id === change.invoiceId);
  return invoice?.status === "open" ? invoice.hostedInvoiceUrl : null;
}

/** The subscription now holds the plan and seats the change asked for. */
export function pendingChangeApplied(
  change: PendingChangeInfo,
  account: BillingAccountInfo,
): boolean {
  return account.plan === change.plan && account.seats === change.seats;
}
