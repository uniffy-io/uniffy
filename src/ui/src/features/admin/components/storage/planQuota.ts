import { formatFileSize } from "@/shared/utils/dateFormatting";

/**
 * Where the edit form starts. While a plan caps storage the stored quota may predate the plan and
 * sit above it or be unlimited, so the form starts at the plan's cap instead.
 */
export function initialOrgQuota(stored: number | null, planQuota: number | null): number | null {
  if (planQuota === null) return stored;
  if (stored === null || stored > planQuota) return planQuota;
  return stored;
}

/** Why the server would refuse this organization limit under the plan; null when it accepts it. */
export function planQuotaRefusal(orgQuota: number | null, planQuota: number | null): string | null {
  if (planQuota === null) return null;
  if (orgQuota === null || orgQuota > planQuota) {
    return `Your plan allows up to ${formatFileSize(planQuota)}.`;
  }
  return null;
}

/** Billing writes its cap into the quota, except for an organization older than billing until an operator backfills it. */
export function planCapApplied(
  quota: { orgQuotaBytes: number | null; enforce: boolean },
  planQuota: number,
): boolean {
  return quota.enforce && quota.orgQuotaBytes !== null && quota.orgQuotaBytes <= planQuota;
}
