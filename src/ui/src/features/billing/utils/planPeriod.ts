import {
  FREE_PLAN_ID,
  type BillingAccountInfo,
  type BillingPlanOfferInfo,
} from "@/features/billing/types/billing";
import { countLabel } from "@/features/billing/utils/seats";
import {
  compActive,
  findOffer,
  holdsPlan,
  needsPaymentAttention,
  planName,
} from "@/features/billing/utils/subscription";
import { formatDateFull } from "@/shared/utils/dateFormatting";

/**
 * The line under the plan name: when the plan renews or ends, or that a payment failed. A failed
 * payment says what fixes it in the words of the app's payment banner.
 */
export function periodLine(
  account: BillingAccountInfo,
  plans: readonly BillingPlanOfferInfo[],
): string | null {
  if (compActive(account)) {
    return account.compUntil
      ? `Complimentary plan until ${formatDateFull(account.compUntil)}.`
      : "Complimentary plan with no end date.";
  }
  if (needsPaymentAttention(account)) {
    const plan = planName(account.plan, plans);
    const goal = account.status === "unpaid" ? `restore ${plan}` : `keep ${plan}`;
    return `Payment failed. Pay the open invoice or update the payment method to ${goal}.`;
  }
  if (holdsPlan(account)) {
    // Stripe has not reported the period yet; the Free line would contradict the paid plan.
    if (!account.currentPeriodEnd) return null;
    const date = formatDateFull(account.currentPeriodEnd);
    return account.cancelAtPeriodEnd
      ? `Cancels on ${date}. The organization moves to Free after that.`
      : `Renews on ${date}.`;
  }
  const freeOffer = findOffer(plans, FREE_PLAN_ID);
  if (freeOffer?.memberCap) return `Free for up to ${countLabel(freeOffer.memberCap, "member")}.`;
  return "No paid subscription.";
}
