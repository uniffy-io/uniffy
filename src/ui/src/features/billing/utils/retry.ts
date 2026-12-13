import type { BillingState } from "@/features/billing/store/billingSlice";

const FIRST_RETRY_MS = 2_000;
const LAST_RETRY_MS = 60_000;

/** Wait before the next attempt after this many failures in a row: 2 s, doubling up to a minute. */
export function retryDelayMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(LAST_RETRY_MS, FIRST_RETRY_MS * 2 ** (failures - 1));
}

/**
 * Whether a surface that only needs the overview may load it now: nothing is stored or loading,
 * and a failed load is not backing off. Explicit refreshes and polling skip this check.
 */
export function automaticLoadDue(
  billing: Pick<BillingState, "overview" | "loading" | "overviewRequestId" | "backgroundRetryAt">,
  now: number,
): boolean {
  if (billing.overview || billing.loading || billing.overviewRequestId !== null) return false;
  return billing.backgroundRetryAt === null || now >= billing.backgroundRetryAt;
}
