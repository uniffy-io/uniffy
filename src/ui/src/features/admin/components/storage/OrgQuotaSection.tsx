import { useState } from "react";
import { Link } from "react-router-dom";
import { useAppSelector } from "@/app/hooks";
import { Card } from "@/components/ui/card";
import { SettingGroupSkeleton } from "@/components/ui/settings";
import { PageSection } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { StorageProgressBar } from "@/features/admin/components/storage/StorageProgressBar";
import { OrgQuotaEditDialog } from "@/features/admin/components/storage/OrgQuotaEditDialog";
import { planCapApplied } from "@/features/admin/components/storage/planQuota";
import { BILLING_PATH } from "@/features/billing/utils/paths";
import { formatFileSize } from "@/shared/utils/dateFormatting";
import { cn } from "@/shared/utils/cn";

export function OrgQuotaSection() {
  const [editOpen, setEditOpen] = useState(false);
  const orgQuota = useAppSelector((state) => state.admin.orgQuota);
  const totalUsedBytes = useAppSelector((state) => state.admin.orgTotalUsedBytes);
  const loading = useAppSelector((state) => state.admin.orgQuotaLoading);
  const planQuota = useAppSelector((state) => state.admin.orgPlanQuotaBytes);
  const isOwner = useAppSelector((state) => state.auth.currentOrganizationRole === "OWNER");

  if (loading && !orgQuota) {
    return (
      <PageSection title="Organization storage">
        <SettingGroupSkeleton rows={1} />
      </PageSection>
    );
  }

  if (!orgQuota) return null;

  return (
    <>
      <PageSection
        title="Organization storage"
        actions={
          <Button variant="outline" size="md" onClick={() => setEditOpen(true)}>
            Edit limits
          </Button>
        }
      >
        <Card tone="surface" className="space-y-4 p-4 md:p-5">
          {planQuota !== null && (
            <p className="text-sm text-muted-foreground" data-testid="storage-plan-limit">
              {planCapApplied(orgQuota, planQuota)
                ? `Your plan sets the storage limit at ${formatFileSize(planQuota)}. You can lower it here but not raise it.`
                : `Your plan includes ${formatFileSize(planQuota)}, but uploads are not limited to it yet. A limit you set here cannot go above it.`}
              {isOwner && (
                <>
                  {" "}
                  <Link to={BILLING_PATH} className="text-primary hover:underline">
                    Change plan
                  </Link>
                </>
              )}
            </p>
          )}

          <StorageProgressBar
            usedBytes={totalUsedBytes}
            quotaBytes={orgQuota.orgQuotaBytes}
            warnAtPercent={orgQuota.warnAtPercent}
            size="lg"
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <InfoCard
              label="Organization limit"
              value={
                orgQuota.orgQuotaBytes !== null
                  ? formatFileSize(orgQuota.orgQuotaBytes)
                  : "Unlimited"
              }
            />
            <InfoCard
              label="Default user limit"
              value={
                orgQuota.defaultUserQuotaBytes !== null
                  ? formatFileSize(orgQuota.defaultUserQuotaBytes)
                  : "Unlimited"
              }
            />
            <InfoCard label="Warning threshold" value={`${orgQuota.warnAtPercent}%`} />
            <InfoCard
              label="Enforcement"
              value={orgQuota.enforce ? "Active" : "Warn only"}
              valueClass={
                orgQuota.enforce
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-yellow-600 dark:text-yellow-400"
              }
            />
          </div>
        </Card>
      </PageSection>

      <OrgQuotaEditDialog open={editOpen} onClose={() => setEditOpen(false)} />
    </>
  );
}

function InfoCard({
  label,
  value,
  valueClass,
}: {
  label: string;
  value: string;
  valueClass?: string;
}) {
  return (
    <div className="rounded-md bg-muted/50 p-3">
      <p className="text-xs text-muted-foreground mb-1">{label}</p>
      <p className={cn("text-sm font-medium text-foreground", valueClass)}>{value}</p>
    </div>
  );
}
