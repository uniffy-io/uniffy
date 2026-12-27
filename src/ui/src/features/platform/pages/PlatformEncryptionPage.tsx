import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { StatGrid, StatTile } from "@/components/ui/stat-tile";
import { SettingGroup, SettingRow, SettingGroupSkeleton } from "@/components/ui/settings";
import { PageHeader, PageContainer } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { friendlyErrorMessage } from "@/config";
import { formatProtoDateTime } from "@/shared/utils/dateFormatting";
import { systemEncryptionApi } from "@/features/platform/api/systemEncryptionApi";
import type { DeploymentEncryptionStatus } from "@uniffy/proto/superadmin/v1/system_encryption_pb";

export function PlatformEncryptionPage() {
  useDocumentTitle("Platform Encryption");
  const [status, setStatus] = useState<DeploymentEncryptionStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [rotateOpen, setRotateOpen] = useState(false);
  const [rotateReason, setRotateReason] = useState("");
  const [rotateBusy, setRotateBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await systemEncryptionApi.getDeploymentEncryptionStatus({});
      setStatus(response.status ?? null);
    } catch (err) {
      const friendly = friendlyErrorMessage((err as Error).message);
      if (friendly) toast.error(friendly);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- fetch on mount; load raises the loading flag before awaiting the API
    void load();
  }, [load]);

  const handleRotate = async () => {
    if (!rotateReason.trim()) {
      toast.error("Reason is required");
      return;
    }
    setRotateBusy(true);
    try {
      const response = await systemEncryptionApi.rotateDeploymentDek({
        reason: rotateReason.trim(),
      });
      toast.success(`Rotated to version v${response.newActiveVersion}`);
      setRotateOpen(false);
      setRotateReason("");
      await load();
    } catch (err) {
      const friendly = friendlyErrorMessage((err as Error).message);
      if (friendly) toast.error(friendly);
    } finally {
      setRotateBusy(false);
    }
  };

  const activeVersion = status?.activeVersion ?? 0;
  const provisioned = activeVersion > 0;
  const retiredCount = Math.max(0, (status?.totalVersions ?? 0) - (provisioned ? 1 : 0));

  return (
    <PageContainer>
      <PageHeader title="Encryption" />

      {loading ? (
        <SettingGroupSkeleton rows={2} />
      ) : (
        <>
          <StatGrid>
            <StatTile
              label="Active version"
              value={provisioned ? `v${activeVersion}` : "Not provisioned"}
            />
            <StatTile label="Retired versions" value={retiredCount} />
            <StatTile
              label="Active since"
              value={status?.activeCreatedAt ? formatProtoDateTime(status.activeCreatedAt) : "-"}
            />
          </StatGrid>

          <SettingGroup>
            <SettingRow
              stackOnMobile
              title="Deployment encryption key"
              description={
                provisioned
                  ? undefined
                  : "The key is created with the first secret. Save the system mail config to create it."
              }
            >
              <div className="flex items-center gap-2">
                <Button size="md" variant="outline" onClick={() => void load()}>
                  Refresh
                </Button>
                <Button size="md" onClick={() => setRotateOpen(true)} disabled={!provisioned}>
                  Rotate key
                </Button>
              </div>
            </SettingRow>
          </SettingGroup>
        </>
      )}

      <ConfirmDialog
        isOpen={rotateOpen}
        onClose={() => {
          if (!rotateBusy) setRotateOpen(false);
        }}
        onConfirm={() => void handleRotate()}
        title={`Rotate deployment DEK from v${activeVersion} to v${activeVersion + 1}?`}
        message={
          <div className="space-y-3">
            <p>
              Re-encrypts every <code className="font-mono">deployment_settings</code> secret under
              the new DEK. Action is audit-logged.
            </p>
            <div>
              <label className="block text-xs font-medium text-foreground mb-1">Reason</label>
              <Input
                type="text"
                value={rotateReason}
                onChange={(e) => setRotateReason(e.target.value)}
                placeholder="e.g. scheduled quarterly rotation"
                className="h-8 rounded px-2"
              />
            </div>
          </div>
        }
        confirmLabel={rotateBusy ? "Rotating..." : "Rotate"}
        cancelLabel="Cancel"
        variant="warning"
      />
    </PageContainer>
  );
}
