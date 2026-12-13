import { describe, expect, it } from "vitest";
import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import {
  BillingPlan,
  PreviewSubscriptionChangeResponseSchema,
} from "@uniffy/proto/billing/v1/billing_pb";
import { friendlyErrorMessage } from "@/config/errorMessages";
import { previewFromProto } from "@/features/billing/store/billingConverters";
import { BILLING_ERROR_REASONS } from "@/features/billing/utils/billingErrors";

const NEXT_AT = new Date("2027-01-10T08:00:00Z");

describe("subscription change preview", () => {
  it("reads an increase as charged now", () => {
    const preview = previewFromProto(
      create(PreviewSubscriptionChangeResponseSchema, {
        plan: BillingPlan.TEAM,
        seats: 3,
        increase: true,
        chargedNow: 699n,
        nextInvoiceCredit: 0n,
        nextAmount: 2100n,
        currency: "eur",
        nextAt: timestampFromDate(NEXT_AT),
      }),
    );

    expect(preview).toEqual({
      plan: "team",
      seats: 3,
      increase: true,
      chargedNow: 699,
      nextInvoiceCredit: 0,
      nextAmount: 2100,
      currency: "eur",
      nextAt: NEXT_AT.toISOString(),
    });
  });

  it("reads a decrease as a credit on the next invoice", () => {
    const preview = previewFromProto(
      create(PreviewSubscriptionChangeResponseSchema, {
        plan: BillingPlan.TEAM,
        seats: 2,
        increase: false,
        chargedNow: 0n,
        nextInvoiceCredit: 699n,
        nextAmount: 701n,
        currency: "eur",
      }),
    );

    expect(preview.increase).toBe(false);
    expect(preview.chargedNow).toBe(0);
    expect(preview.nextInvoiceCredit).toBe(699);
    expect(preview.nextAt).toBeNull();
  });

  it("points a refused payment to Manage billing", () => {
    expect(BILLING_ERROR_REASONS.has("billing_payment_failed")).toBe(true);
    expect(friendlyErrorMessage("billing_payment_failed")).toContain("Manage billing");
  });
});
