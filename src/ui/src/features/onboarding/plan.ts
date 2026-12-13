import {
  FREE_PLAN_ID,
  type BillingAccountInfo,
  type BillingPlanOfferInfo,
  type BillingUsageInfo,
} from "@/features/billing/types/billing";
import { seatUsage } from "@/features/billing/utils/memberLimit";
import { countLabel } from "@/features/billing/utils/seats";
import { hasLiveSubscription, planName } from "@/features/billing/utils/subscription";

/** Room left under the member cap, as the team step words it. */
export interface TeamSeats {
  plan: string;
  /** A paid plan counts seats; Free counts members against its cap. */
  paidSeats: boolean;
  open: number;
  cap: number;
  /** No plan is held yet, so the plan step one back can still buy seats. */
  canPickPlan: boolean;
}

/** Null without billing or without a member cap, so the step says nothing about room. */
export function teamSeats(
  account: BillingAccountInfo | null,
  plans: readonly BillingPlanOfferInfo[],
  usage: BillingUsageInfo | null,
): TeamSeats | null {
  if (!account || !usage) return null;
  const seats = seatUsage(usage);
  if (!seats) return null;
  const free = account.effectivePlan === FREE_PLAN_ID;
  return {
    plan: planName(account.effectivePlan, plans),
    paidSeats: !free,
    open: Math.max(0, seats.cap - seats.used),
    cap: seats.cap,
    canPickPlan: free && !hasLiveSubscription(account),
  };
}

export function teamSeatsNote(seats: TeamSeats): string {
  if (seats.open === 0) {
    const full = seats.paidSeats
      ? `All ${countLabel(seats.cap, "seat")} on ${seats.plan} are taken.`
      : `${seats.plan} is full at ${countLabel(seats.cap, "member")}.`;
    const next = seats.canPickPlan
      ? "Go back one step to pick a plan with more seats."
      : "Add seats in Billing once setup is done.";
    return `${full} ${next}`;
  }
  const room = seats.paidSeats
    ? `${seats.plan} has ${countLabel(seats.open, "open seat")}.`
    : `${seats.plan} has room for ${seats.open} more ${seats.open === 1 ? "person" : "people"}.`;
  return `${room} An invitation holds its place until it is accepted.`;
}

/** The launch summary line for the plan the organization holds now. */
export function launchPlanLabel(
  account: BillingAccountInfo | null,
  plans: readonly BillingPlanOfferInfo[],
  usage: BillingUsageInfo | null,
): string | null {
  if (!account) return null;
  const name = planName(account.effectivePlan, plans);
  if (account.effectivePlan !== FREE_PLAN_ID && account.effectiveSeats) {
    return `${name} plan with ${countLabel(account.effectiveSeats, "seat")}`;
  }
  const cap = usage?.maxMembers;
  return cap ? `${name} plan for up to ${countLabel(cap, "member")}` : `${name} plan`;
}
