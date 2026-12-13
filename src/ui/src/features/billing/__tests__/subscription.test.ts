import { describe, expect, it } from "vitest";
import { BillingStatus } from "@uniffy/proto/billing/v1/billing_pb";
import { statusFromProto } from "@/features/billing/store/billingConverters";
import type { BillingAccountInfo, BillingPlanOfferInfo } from "@/features/billing/types/billing";
import {
  catalogCurrency,
  changeUnitAmount,
  extrasNotice,
  isOverLimit,
  isOverMemberLimit,
  isOverStorageLimit,
  monthlyTotal,
  paymentNotice,
  planName,
  STATUS_LABEL,
  STATUS_TONE,
  subscribedPriceBehind,
} from "@/features/billing/utils/subscription";

const team: BillingPlanOfferInfo = {
  plan: "team",
  name: "Team Plus",
  selfServe: true,
  minSeats: 1,
  maxSeats: 50,
  memberCap: null,
  storageBytes: 250 * 1024 ** 3,
  storagePerSeat: true,
  unitAmount: 700,
  currency: "eur",
  available: true,
  customPrice: false,
};

const account = (overrides: Partial<BillingAccountInfo> = {}): BillingAccountInfo => ({
  effectivePlan: "team",
  effectiveSeats: 5,
  plan: "team",
  status: "active",
  seats: 5,
  currentPeriodEnd: null,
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

describe("planName", () => {
  it("takes the name from the catalog the server sent", () => {
    expect(planName("team", [team])).toBe("Team Plus");
  });

  it("has no name of its own for a plan the catalog lacks", () => {
    expect(planName("business", [team])).toBe("Unknown plan");
  });
});

describe("over the limits", () => {
  it("counts members above a cap, never at it or without one", () => {
    expect(isOverMemberLimit(11, 10)).toBe(true);
    expect(isOverMemberLimit(10, 10)).toBe(false);
    expect(isOverMemberLimit(900, null)).toBe(false);
    expect(isOverMemberLimit(900, undefined)).toBe(false);
  });

  it("counts storage above a quota, never at it or without one", () => {
    expect(isOverStorageLimit(2, 1)).toBe(true);
    expect(isOverStorageLimit(1, 1)).toBe(false);
    expect(isOverStorageLimit(5, null)).toBe(false);
  });

  it("flags usage over either limit", () => {
    const usage = {
      activeMembers: 3,
      pendingInvitations: 4,
      maxMembers: 5,
      storageUsedBytes: 10,
      storageQuotaBytes: 20,
    };
    expect(isOverLimit(usage)).toBe(false);
    expect(isOverLimit({ ...usage, activeMembers: 6 })).toBe(true);
    expect(isOverLimit({ ...usage, storageUsedBytes: 21 })).toBe(true);
  });
});

describe("paymentNotice", () => {
  it("is silent while payments go through", () => {
    expect(paymentNotice(account(), [team])).toBeNull();
  });

  it("titles a failed renewal and a subscription that stopped paying apart", () => {
    expect(paymentNotice(account({ status: "past_due" }), [team])).toEqual({
      unpaid: false,
      title: "Payment failed",
      detail:
        "The last payment could not be collected. Update the payment method to keep Team Plus.",
    });
    expect(paymentNotice(account({ status: "unpaid" }), [team])).toMatchObject({
      unpaid: true,
      title: "Subscription unpaid",
    });
  });
});

describe("monthlyTotal", () => {
  it("charges what the subscription pays, not the plan's current price", () => {
    const raised = { ...team, unitAmount: 900 };
    expect(monthlyTotal(account({ seats: 6, unitAmount: 700 }), [raised])).toEqual({
      amount: 4_200,
      currency: "eur",
      seats: 6,
      unitAmount: 700,
    });
  });

  it("has no total before Stripe reported the price or without a live plan", () => {
    expect(monthlyTotal(account({ unitAmount: null }), [team])).toBeNull();
    expect(monthlyTotal(account({ status: "canceled" }), [team])).toBeNull();
  });

  it("reads the currency of the catalog when the plan is missing from it", () => {
    const free = { ...team, plan: "free" as const, currency: "usd" };
    expect(monthlyTotal(account(), [free])?.currency).toBe("usd");
    expect(catalogCurrency([{ ...team, currency: "" }, free])).toBe("usd");
    expect(catalogCurrency([])).toBeNull();
  });
});

describe("prices on a change", () => {
  const business: BillingPlanOfferInfo = {
    ...team,
    plan: "business",
    name: "Business",
    unitAmount: 1_500,
  };

  it("keeps the subscribed price on a seat change and takes the plan's price on a switch", () => {
    const paying = account({ unitAmount: 600 });
    expect(changeUnitAmount(paying, team)).toBe(600);
    expect(changeUnitAmount(paying, business)).toBe(1_500);
  });

  it("points out a subscribed price that differs from the plan's price here", () => {
    expect(subscribedPriceBehind(account({ unitAmount: 600 }), team)).toBe(600);
    expect(subscribedPriceBehind(account({ unitAmount: 700 }), team)).toBeNull();
    expect(subscribedPriceBehind(account({ unitAmount: 600 }), business)).toBeNull();
    expect(subscribedPriceBehind(account({ unitAmount: 600, status: "none" }), team)).toBeNull();
  });
});

describe("extrasNotice", () => {
  const extras = (overrides: Partial<BillingAccountInfo>) => extrasNotice(account(overrides));

  it("names both extras and the end date", () => {
    expect(
      extras({ extraMembers: 20, extraStorageGib: 500, specialUntil: "2027-03-01T12:00:00.000Z" }),
    ).toBe("Includes 20 extra members and 500 GB extra storage until Mar 1, 2027.");
  });

  it("leaves out a part that is zero and a missing end date", () => {
    expect(extras({ extraMembers: 1, extraStorageGib: 0 })).toBe("Includes 1 extra member.");
    expect(extras({ extraStorageGib: 1024 })).toBe("Includes 1 TB extra storage.");
  });

  it("says nothing without extras, even with an end date", () => {
    expect(extras({ specialUntil: "2027-03-01T12:00:00.000Z" })).toBeNull();
    expect(extras({ extraMembers: 0, extraStorageGib: 0 })).toBeNull();
  });
});

describe("subscription status", () => {
  it("labels and tones every status the server can send", () => {
    const statuses = Object.values(BillingStatus).filter(
      (value): value is BillingStatus => typeof value === "number",
    );
    for (const status of statuses) {
      const id = statusFromProto(status);
      expect(STATUS_LABEL[id]).toMatch(/^[A-Z][a-z ]+$/);
      expect(STATUS_TONE[id]).toBeDefined();
    }
    expect(statusFromProto(BillingStatus.UNSPECIFIED)).toBe("none");
    expect(STATUS_LABEL[statusFromProto(BillingStatus.PAST_DUE)]).toBe("Past due");
  });
});
