import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BillingStatusPill } from "@/features/billing/components/BillingPill";
import { PlanTiles } from "@/features/billing/components/PlanTiles";
import type {
  BillingAccountInfo,
  BillingPlanOfferInfo,
  BillingStatusId,
  BillingUsageInfo,
} from "@/features/billing/types/billing";

const GIB = 1024 ** 3;
const OWNER_ONLY = "Only the organization owner can change the plan.";
const CANCEL_TO_FREE = "Cancel your subscription to return to Free";

const offer = (
  fields: Partial<BillingPlanOfferInfo> & Pick<BillingPlanOfferInfo, "plan" | "name">,
): BillingPlanOfferInfo => ({
  selfServe: true,
  minSeats: 5,
  maxSeats: 50,
  memberCap: null,
  storageBytes: 250 * GIB,
  storagePerSeat: true,
  unitAmount: 700,
  currency: "eur",
  available: true,
  customPrice: false,
  ...fields,
});

const PLANS: BillingPlanOfferInfo[] = [
  offer({
    plan: "free",
    name: "Free",
    selfServe: false,
    minSeats: 0,
    maxSeats: 0,
    memberCap: 5,
    storageBytes: 10 * GIB,
    storagePerSeat: false,
    unitAmount: null,
    available: false,
  }),
  offer({ plan: "team", name: "Team" }),
  offer({ plan: "business", name: "Business", unitAmount: 1500, storageBytes: 1024 * GIB }),
];

const USAGE: BillingUsageInfo = {
  activeMembers: 2,
  pendingInvitations: 0,
  maxMembers: 5,
  storageUsedBytes: GIB,
  storageQuotaBytes: 1250 * GIB,
};

const teamAccount = (overrides: Partial<BillingAccountInfo> = {}): BillingAccountInfo => ({
  effectivePlan: "team",
  effectiveSeats: 5,
  plan: "team",
  status: "active",
  seats: 5,
  currentPeriodEnd: "2027-01-11T00:00:00Z",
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

const freeAfter = (status: BillingStatusId): BillingAccountInfo =>
  teamAccount({
    effectivePlan: "free",
    effectiveSeats: null,
    plan: "free",
    status,
    seats: null,
    currentPeriodEnd: null,
    unitAmount: null,
  });

const tiles = (account: BillingAccountInfo, canManage: boolean) =>
  renderToStaticMarkup(
    createElement(PlanTiles, {
      account,
      plans: PLANS,
      usage: USAGE,
      canManage,
      pendingAction: null,
      onCheckout: vi.fn(),
      onSwitch: vi.fn(),
    }),
  );

const pill = (account: BillingAccountInfo) =>
  renderToStaticMarkup(createElement(BillingStatusPill, { account }));

describe("Free plan tile", () => {
  it("shows the owner how to return to Free", () => {
    const markup = tiles(teamAccount(), true);

    expect(markup).toContain(CANCEL_TO_FREE);
    expect(markup).not.toContain(OWNER_ONLY);
  });

  it("tells an admin who cannot manage billing that the owner changes the plan", () => {
    const markup = tiles(teamAccount(), false);

    expect(markup).toContain(OWNER_ONLY);
    expect(markup).not.toContain(CANCEL_TO_FREE);
    expect(markup).not.toContain("Switch to");
    expect(markup).not.toContain("Continue to payment");
  });

  it("asks for nothing once the subscription is set to end", () => {
    for (const canManage of [true, false]) {
      const markup = tiles(teamAccount({ cancelAtPeriodEnd: true }), canManage);

      expect(markup).not.toContain('data-testid="billing-free-note"');
    }
  });

  it("says nothing on Free itself", () => {
    expect(tiles(freeAfter("canceled"), false)).not.toContain('data-testid="billing-free-note"');
    expect(tiles(freeAfter("none"), true)).not.toContain('data-testid="billing-free-note"');
  });
});

describe("BillingStatusPill", () => {
  it.each<BillingStatusId>(["none", "canceled", "incomplete_expired"])(
    "shows no status on Free once the subscription is %s",
    (status) => {
      expect(pill(freeAfter(status))).toBe("");
    },
  );

  it("keeps the status of a subscription Stripe still holds", () => {
    expect(pill(teamAccount())).toContain("Active");
    expect(pill(teamAccount({ status: "past_due" }))).toContain("Past due");
    // Unpaid drops the caps to Free while Stripe still retries; the pill says why.
    expect(pill(freeAfter("unpaid"))).toContain("Unpaid");
  });

  it("names a complimentary plan even after the subscription ended", () => {
    const markup = pill({
      ...freeAfter("canceled"),
      effectivePlan: "business",
      compPlan: "business",
    });

    expect(markup).toContain("Complimentary");
    expect(markup).not.toContain("Canceled");
  });
});
