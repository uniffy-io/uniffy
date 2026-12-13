import type { BillingInvoiceInfo } from "@/features/billing/types/billing";

/**
 * Only the owner receives the hosted page and PDF links, since they carry the billing details, so
 * a list without any link drops the links column instead of leaving it empty.
 */
export function showsInvoiceLinks(invoices: readonly BillingInvoiceInfo[]): boolean {
  return invoices.some(
    (invoice) => invoice.hostedInvoiceUrl !== null || invoice.invoicePdfUrl !== null,
  );
}
