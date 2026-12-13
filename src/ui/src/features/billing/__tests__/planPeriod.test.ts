import { describe, expect, it } from "vitest";
import type { BillingAccountInfo, BillingPlanOfferInfo } from "@/features/billing/types/billing";
import { periodLine } from "@/features/billing/utils/planPeriod";
import { formatDateFull } from "@/shared/utils/dateFormatting";

const PERIOD_END = "2027-01-11T00:00:00Z";

const offer = (overrides: Partial<BillingPlanOfferInfo>): BillingPlanOfferInfo => ({
  plan: "team",
  name: "Team",
  selfServe: true,
  minSeats: 5,
  maxSeats: 50,
  memberCap: null,
  storageBytes: 0,
  storagePerSeat: true,
  unitAmount: 700,
  currency: "eur",
  available: true,
  customPrice: false,
  ...overrides,
});

const PLANS = [
  offer({ plan: "free", name: "Free", memberCap: 5, unitAmount: null, selfServe: false }),
  offer({}),
];

const account = (overrides: Partial<BillingAccountInfo> = {}): BillingAccountInfo => ({
  effectivePlan: "team",
  effectiveSeats: 5,
  plan: "team",
  status: "active",
  seats: 5,
  currentPeriodEnd: PERIOD_END,
  cancelAtPeriodEnd: false,
  compPlan: null,
  compUntil: null,
  hasCustomer: true,
  unitAmount: 700,
  extraMembers: null,
  extraStorageGib: null,
  specialUntil: null,
  pendingPlan: null,
  pendingSeats: null,
  pendingExpiresAt: null,
  pendingInvoiceId: null,
  ...overrides,
});

describe("periodLine", () => {
  it("says when a paid plan renews", () => {
    expect(periodLine(account(), PLANS)).toBe(`Renews on ${formatDateFull(PERIOD_END)}.`);
  });

  it("says a past due payment failed and how to fix it, never that it renews", () => {
    const line = periodLine(account({ status: "past_due" }), PLANS);
    expect(line).toBe(
      "Payment failed. Pay the open invoice or update the payment method to keep Team.",
    );
    expect(line).not.toMatch(/Renews/);
  });

  it("says an unpaid subscription can be restored the same way", () => {
    const unpaid = account({ status: "unpaid", effectivePlan: "free", effectiveSeats: null });
    expect(periodLine(unpaid, PLANS)).toBe(
      "Payment failed. Pay the open invoice or update the payment method to restore Team.",
    );
  });

  it("says when a canceling plan ends", () => {
    expect(periodLine(account({ cancelAtPeriodEnd: true }), PLANS)).toBe(
      `Cancels on ${formatDateFull(PERIOD_END)}. The organization moves to Free after that.`,
    );
  });

  it("leaves a paid plan without a reported period blank", () => {
    expect(periodLine(account({ currentPeriodEnd: null }), PLANS)).toBeNull();
  });

  it("names the Free member cap without a subscription", () => {
    const free = account({
      effectivePlan: "free",
      effectiveSeats: null,
      plan: "free",
      status: "none",
      seats: null,
      currentPeriodEnd: null,
      unitAmount: null,
    });
    expect(periodLine(free, PLANS)).toBe("Free for up to 5 members.");
  });

  it("puts a complimentary plan first", () => {
    expect(periodLine(account({ compPlan: "business", compUntil: null }), PLANS)).toBe(
      "Complimentary plan with no end date.",
    );
  });
});
