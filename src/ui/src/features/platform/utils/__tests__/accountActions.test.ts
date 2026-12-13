import { describe, expect, it } from "vitest";
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { BillingPlan, BillingStatus } from "@uniffy/proto/billing/v1/billing_pb";
import {
  PlatformBillingAccountSchema,
  type PlatformBillingAccount,
} from "@uniffy/proto/superadmin/v1/platform_billing_pb";
import type { BillingPlanOfferInfo } from "@/features/billing/types/billing";
import { reasonActionCopy } from "@/features/platform/utils/accountActions";

const TEAM: BillingPlanOfferInfo = {
  plan: "team",
  name: "Team",
  selfServe: true,
  minSeats: 5,
  maxSeats: 50,
  memberCap: null,
  storageBytes: 0,
  storagePerSeat: true,
  unitAmount: 800,
  currency: "eur",
  available: true,
  customPrice: false,
};

function account(
  fields: MessageInitShape<typeof PlatformBillingAccountSchema> = {},
): PlatformBillingAccount {
  return create(PlatformBillingAccountSchema, {
    organizationId: "org-1",
    organizationName: "Acme",
    organizationSlug: "acme",
    effectivePlan: BillingPlan.TEAM,
    status: BillingStatus.ACTIVE,
    activeMembers: 4,
    ...fields,
  });
}

describe("reasonActionCopy", () => {
  it("names the old and new price and the renewal date for a move", () => {
    const copy = reasonActionCopy(
      {
        kind: "move_price",
        account: account({
          unitAmount: 700n,
          priceBehind: true,
          subscriptionPlan: BillingPlan.TEAM,
          currentPeriodEnd: timestampFromDate(new Date("2027-01-11T12:00:00Z")),
        }),
      },
      [TEAM],
      "eur",
    );
    expect(copy.title).toBe("Move Acme to its current price?");
    expect(copy.description).toBe(
      "The subscription pays €7 per seat. It moves to €8 per seat at the next renewal on Jan 11, 2027. Nothing is charged now. Tell the customer before the renewal.",
    );
    expect(copy.success).toBe("Acme moves to its current price at the next renewal");
  });

  it("names the price a move takes the subscription to while a comp is in force", () => {
    const copy = reasonActionCopy(
      {
        kind: "move_price",
        account: account({
          unitAmount: 700n,
          effectivePlan: BillingPlan.BUSINESS,
          compPlan: BillingPlan.BUSINESS,
          subscriptionPlan: BillingPlan.TEAM,
        }),
      },
      [TEAM],
      "eur",
    );
    expect(copy.description).toContain("It moves to €8 per seat at the next renewal.");
  });

  it("explains the target in words when the row names no subscription plan", () => {
    const copy = reasonActionCopy(
      { kind: "move_price", account: account({ unitAmount: 700n }) },
      [TEAM],
      "eur",
    );
    expect(copy.description).toContain(
      "It moves to its organization's price at the next renewal: the custom price when one is set, else the current list price.",
    );
  });

  it("says the current limits apply now when the operator applies them", () => {
    const copy = reasonActionCopy(
      { kind: "move_price", account: account({ subscriptionPlan: BillingPlan.TEAM }) },
      [TEAM],
      "eur",
      true,
    );
    expect(copy.success).toBe(
      "Acme moves to its current price at the next renewal. The current limits apply now",
    );
  });

  it("names the plan of a custom price being removed", () => {
    const copy = reasonActionCopy(
      { kind: "clear_custom_price", account: account(), plan: "team" },
      [TEAM],
      "eur",
    );
    expect(copy.title).toBe("Remove the custom Team price for Acme?");
    expect(copy.confirmLabel).toBe("Remove custom price");
    expect(copy.description).toContain("moves to the list price at the next renewal");
  });

  it("ends comps and special terms with their own wording", () => {
    expect(reasonActionCopy({ kind: "clear_comp", account: account() }, [], "eur")).toMatchObject({
      title: "End the complimentary plan for Acme?",
      success: "Complimentary plan ended for Acme",
    });
    expect(
      reasonActionCopy({ kind: "clear_special", account: account() }, [], "eur"),
    ).toMatchObject({
      title: "End the special terms for Acme?",
      confirmLabel: "End special terms",
    });
  });
});
