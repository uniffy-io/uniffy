import { describe, expect, it } from "vitest";
import type { BillingInvoiceInfo } from "@/features/billing/types/billing";
import { showsInvoiceLinks } from "@/features/billing/utils/invoices";

const invoice = (overrides: Partial<BillingInvoiceInfo> = {}): BillingInvoiceInfo => ({
  id: "in_1",
  number: "A-0001",
  status: "paid",
  amountDue: 1_400,
  currency: "eur",
  createdAt: null,
  periodStart: null,
  periodEnd: null,
  hostedInvoiceUrl: null,
  invoicePdfUrl: null,
  ...overrides,
});

describe("showsInvoiceLinks", () => {
  it("drops the links column when no row carries a link, as for an org admin", () => {
    expect(showsInvoiceLinks([invoice(), invoice({ id: "in_2" })])).toBe(false);
    expect(showsInvoiceLinks([])).toBe(false);
  });

  it("keeps it when any row links to Stripe", () => {
    expect(
      showsInvoiceLinks([
        invoice(),
        invoice({ id: "in_2", invoicePdfUrl: "https://pay.test/pdf" }),
      ]),
    ).toBe(true);
  });
});
