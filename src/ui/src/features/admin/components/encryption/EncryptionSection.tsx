import { useState } from "react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { rotateEncryptionKey } from "@/features/admin/store/adminThunks";
import type { EncryptionRotationResult } from "@/features/admin/store/adminThunks";
import { Notice } from "@/components/ui/notice";
import { SettingGroup, SettingRow } from "@/components/ui/settings";
import { PageHeader, PageContainer } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { formatRelativeTime } from "@/shared/utils/dateFormatting";
import { toast } from "sonner";

export function EncryptionSection() {
  const dispatch = useAppDispatch();
  const role = useAppSelector((state) => state.auth.currentOrganizationRole);
  const isOwner = role === "OWNER";

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [lastResult, setLastResult] = useState<EncryptionRotationResult | null>(null);

  const handleConfirm = async () => {
    setRotating(true);
    try {
      const result = await dispatch(rotateEncryptionKey()).unwrap();
      setLastResult(result);
      setConfirmOpen(false);
      toast.success(`Encryption key rotated to v${result.newVersion}`);
    } catch {
      // errorToastMiddleware surfaces the message to the user
    } finally {
      setRotating(false);
    }
  };

  return (
    <PageContainer>
      <PageHeader title="Encryption" />

      {lastResult && (
        <Notice tone="success" title={`Rotated to v${lastResult.newVersion}`}>
          Version {lastResult.previousVersion} retired{" "}
          {formatRelativeTime(new Date(lastResult.rotatedAtSeconds * 1000).toISOString())}.
        </Notice>
      )}

      <SettingGroup>
        <SettingRow
          stackOnMobile
          title="Encryption key"
          description={
            isOwner
              ? "Rotate it when a credential may have leaked. Requests keep working while it runs."
              : "Only the organization owner can rotate the key."
          }
        >
          <Button size="md" onClick={() => setConfirmOpen(true)} disabled={!isOwner || rotating}>
            Rotate key
          </Button>
        </SettingRow>
      </SettingGroup>

      <Notice tone="warning" title="Losing the master key is unrecoverable">
        Self-hosted: keep the master key apart from the database. Uniffy Cloud: we keep it for you.
      </Notice>

      <ConfirmDialog
        isOpen={confirmOpen}
        onClose={() => (rotating ? undefined : setConfirmOpen(false))}
        onConfirm={handleConfirm}
        title="Rotate encryption key?"
        variant="warning"
        confirmLabel={rotating ? "Rotating..." : "Rotate now"}
        loading={rotating}
        message={
          <div className="flex flex-col gap-2">
            <p>
              Uniffy will generate a new Data Encryption Key for this organization, re-encrypt every
              protected secret under it, and retire the current key.
            </p>
            <p>Existing requests continue to work during the sweep. This action is audit-logged.</p>
          </div>
        }
      />
    </PageContainer>
  );
}
