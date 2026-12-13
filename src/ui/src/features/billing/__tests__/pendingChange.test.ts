import { describe, expect, it } from "vitest";
import type {
  BillingAccountInfo,
  BillingInvoiceInfo,
  BillingPlanOfferInfo,
} from "@/features/billing/types/billing";
import {
  changeOutcome,
  paymentActionLabel,
  paymentIssueMessage,
  pendingChange,
  pendingChangeApplied,
  pendingChangeNotice,
  pendingInvoiceUrl,
} from "@/features/billing/utils/pendingChange";
import { formatDateTimeFull } from "@/shared/utils/dateFormatting";

const EXPIRES_AT = "2026-12-14T10:00:00.000Z";
const BEFORE_EXPIRY = Date.parse(EXPIRES_AT) - 60_000;
const HOSTED = "https://invoice.stripe.com/i/acct_1/test_1";

const offer = (plan: BillingPlanOfferInfo["plan"], name: string): BillingPlanOfferInfo => ({
  plan,
  name,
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
});

const PLANS = [offer("team", "Team"), offer("business", "Business")];

const account = (overrides: Partial<BillingAccountInfo> = {}): BillingAccountInfo => ({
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
  pendingPlan: "team",
  pendingSeats: 6,
  pendingExpiresAt: EXPIRES_AT,
  pendingInvoiceId: "in_wait",
  ...overrides,
});

const invoice = (overrides: Partial<BillingInvoiceInfo> = {}): BillingInvoiceInfo => ({
  id: "in_wait",
  number: "A-0007",
  status: "open",
  amountDue: 700,
  currency: "eur",
  createdAt: "2026-12-13T10:00:00Z",
  periodStart: null,
  periodEnd: null,
  hostedInvoiceUrl: HOSTED,
  invoicePdfUrl: null,
  ...overrides,
});

describe("pendingChange", () => {
  it("reads the waiting change until it expires", () => {
    expect(pendingChange(account(), BEFORE_EXPIRY)).toEqual({
      plan: "team",
      seats: 6,
      expiresAt: EXPIRES_AT,
      invoiceId: "in_wait",
    });
    expect(pendingChange(account(), Date.parse(EXPIRES_AT))).toBeNull();
  });

  it("reads no change when none waits", () => {
    const none = account({
      pendingPlan: null,
      pendingSeats: null,
      pendingExpiresAt: null,
      pendingInvoiceId: null,
    });
    expect(pendingChange(none, BEFORE_EXPIRY)).toBeNull();
  });
});

describe("pendingChangeNotice", () => {
  const until = formatDateTimeFull(EXPIRES_AT);

  it("words a seat change on the same plan", () => {
    const change = pendingChange(account(), BEFORE_EXPIRY)!;
    expect(pendingChangeNotice(account(), PLANS, change)).toBe(
      `Change to 6 seats on Team waits for payment until ${until}.`,
    );
  });

  it("words a plan switch", () => {
    const switching = account({ pendingPlan: "business", pendingSeats: 1 });
    const change = pendingChange(switching, BEFORE_EXPIRY)!;
    expect(pendingChangeNotice(switching, PLANS, change)).toBe(
      `Switch to Business with 1 seat waits for payment until ${until}.`,
    );
  });
});

describe("changeOutcome", () => {
  it("reads a change paid at once as applied", () => {
    expect(changeOutcome({ account: account(), payment: null })).toEqual({ kind: "applied" });
  });

  it("reads a change whose charge stopped as waiting, with the page and the reason", () => {
    expect(
      changeOutcome({
        account: account(),
        payment: { issue: "authentication_required", url: HOSTED },
      }),
    ).toEqual({ kind: "waiting", issue: "authentication_required", url: HOSTED });
    expect(
      changeOutcome({ account: account(), payment: { issue: "declined", url: null } }),
    ).toEqual({ kind: "waiting", issue: "declined", url: null });
  });
});

describe("payment issue copy", () => {
  it("says the bank must confirm, or the card was declined", () => {
    expect(paymentIssueMessage("authentication_required")).toBe(
      "Your bank needs you to confirm this payment.",
    );
    expect(paymentIssueMessage("declined")).toBe(
      "Your card was declined. You can pay with another card on the payment page.",
    );
    expect(paymentIssueMessage("unknown")).toBe("The payment did not go through.");
  });

  it("names the button after what the owner does on the page", () => {
    expect(paymentActionLabel("authentication_required")).toBe("Confirm payment");
    expect(paymentActionLabel("declined")).toBe("Pay invoice");
    expect(paymentActionLabel("unknown")).toBe("Pay invoice");
  });

  it("keeps dashes out of the copy", () => {
    const copy = [
      paymentIssueMessage("authentication_required"),
      paymentIssueMessage("declined"),
      paymentIssueMessage("unknown"),
    ].join(" ");
    expect(copy).not.toMatch(/--|—|–/);
  });
});

describe("pendingInvoiceUrl", () => {
  const change = pendingChange(account(), BEFORE_EXPIRY);

  it("finds the open invoice of the waiting change in the owner's list", () => {
    expect(pendingInvoiceUrl(change, [invoice({ id: "in_other" }), invoice()])).toBe(HOSTED);
  });

  it("offers nothing for a voided or paid invoice, or one the list lacks", () => {
    expect(pendingInvoiceUrl(change, [invoice({ status: "void" })])).toBeNull();
    expect(pendingInvoiceUrl(change, [invoice({ status: "paid" })])).toBeNull();
    expect(pendingInvoiceUrl(change, [])).toBeNull();
    expect(pendingInvoiceUrl(null, [invoice()])).toBeNull();
  });

  it("offers nothing to an admin, whose list carries no hosted links", () => {
    expect(pendingInvoiceUrl(change, [invoice({ hostedInvoiceUrl: null })])).toBeNull();
  });
});

describe("pendingChangeApplied", () => {
  it("holds once the subscription has the plan and seats the change asked for", () => {
    const change = pendingChange(account(), BEFORE_EXPIRY)!;
    expect(pendingChangeApplied(change, account({ seats: 6 }))).toBe(true);
    expect(pendingChangeApplied(change, account({ seats: 5 }))).toBe(false);
  });
});
